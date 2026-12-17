// JNI bridge to PDFium.
//
// PDFium is not thread-safe: every call into it holds `gLock`. Rendering
// therefore runs one page at a time per process; the Kotlin side decides the
// order (visible tiles first) and can drop stale requests before they start.
//
// Documents opened with `openSource` read their bytes through a Kotlin
// `RangeSource` (local file or HTTP ranges): PDFium asks for [offset, size)
// and the bytes are written straight into its buffer through a direct
// ByteBuffer, without a copy on the Java heap.
#include <android/bitmap.h>
#include <android/log.h>
#include <jni.h>

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "fpdf_annot.h"
#include "fpdf_doc.h"
#include "fpdf_edit.h"
#include "fpdf_formfill.h"
#include "fpdf_ppo.h"
#include "fpdf_progressive.h"
#include "fpdf_save.h"
#include "fpdf_signature.h"
#include "fpdf_text.h"
#include "fpdfview.h"

#define LOG_TAG "ExpoPdfReader"
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace {

std::recursive_mutex gLock;
JavaVM* gVm = nullptr;
jmethodID gReadAt = nullptr;  // int RangeSource.readAt(long position, ByteBuffer dst)

struct Document {
  FPDF_DOCUMENT doc = nullptr;
  FPDF_FILEACCESS access{};
  jobject source = nullptr;  // global ref to the RangeSource, or null for a path
  // Form fields and signature fields are widgets: PDFium draws them only
  // through a form environment (FPDF_FFLDraw), not with the page.
  FPDF_FORMFILLINFO formInfo{};
  FPDF_FORMHANDLE form = nullptr;
};

void initForm(Document* d) {
  d->formInfo.version = 1;
  d->form = FPDFDOC_InitFormFillEnvironment(d->doc, &d->formInfo);
  // Fields as the document draws them, without the blue "fill me" tint.
  if (d->form) FPDF_SetFormFieldHighlightAlpha(d->form, 0);
}

JNIEnv* env() {
  JNIEnv* e = nullptr;
  if (gVm->GetEnv(reinterpret_cast<void**>(&e), JNI_VERSION_1_6) != JNI_OK) {
    gVm->AttachCurrentThread(&e, nullptr);
  }
  return e;
}

int getBlock(void* param, unsigned long position, unsigned char* buf, unsigned long size) {
  auto* d = static_cast<Document*>(param);
  JNIEnv* e = env();
  jobject dst = e->NewDirectByteBuffer(buf, static_cast<jlong>(size));
  jint read = e->CallIntMethod(d->source, gReadAt, static_cast<jlong>(position), dst);
  e->DeleteLocalRef(dst);
  if (e->ExceptionCheck()) {
    e->ExceptionDescribe();
    e->ExceptionClear();
    return 0;
  }
  return read == static_cast<jint>(size) ? 1 : 0;
}

unsigned long gLastError = 0;

// The handle is the pointer; 0 means failure (see lastError). A pointer may
// be "negative" as a jlong: on arm64, Android tags the top byte of heap
// pointers, so a sign check would reject valid documents.
jlong finishOpen(JNIEnv* e, Document* d) {
  if (!d->doc) {
    gLastError = FPDF_GetLastError();
    if (d->source) e->DeleteGlobalRef(d->source);
    delete d;
    return 0;
  }
  gLastError = 0;
  initForm(d);
  return reinterpret_cast<jlong>(d);
}

// --- AcroForm field helpers ----------------------------------------------------------
// Form field names and values are arbitrary Unicode (and values may hold tabs
// and line breaks), so each is base64 of its UTF-16LE bytes; the numbers around
// them stay plain ASCII. Fields are serialized one per line (see formFields).

const char* kB64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
std::string base64(const unsigned char* data, size_t len) {
  std::string out;
  out.reserve((len + 2) / 3 * 4);
  for (size_t i = 0; i < len; i += 3) {
    size_t rem = len - i;
    unsigned v = static_cast<unsigned>(data[i]) << 16;
    if (rem > 1) v |= static_cast<unsigned>(data[i + 1]) << 8;
    if (rem > 2) v |= static_cast<unsigned>(data[i + 2]);
    out += kB64[(v >> 18) & 63];
    out += kB64[(v >> 12) & 63];
    out += rem > 1 ? kB64[(v >> 6) & 63] : '=';
    out += rem > 2 ? kB64[v & 63] : '=';
  }
  return out;
}

// base64 of UTF-16 units written little-endian (what Kotlin decodes as UTF_16LE).
std::string b64utf16(const std::vector<unsigned short>& u) {
  std::vector<unsigned char> bytes;
  bytes.reserve(u.size() * 2);
  for (unsigned short c : u) {
    bytes.push_back(c & 0xFF);
    bytes.push_back((c >> 8) & 0xFF);
  }
  return base64(bytes.data(), bytes.size());
}

// A widget string read through PDFium's two-call buffer convention, without the
// trailing NUL. fn(buffer, buflen) returns the length in bytes.
template <typename Fn>
std::vector<unsigned short> widgetStr(Fn fn) {
  unsigned long n = fn(nullptr, 0);
  if (n <= 2) return {};
  std::vector<unsigned short> buf(n / 2);
  fn(buf.data(), n);
  buf.resize(n / 2 - 1);
  return buf;
}

bool isButtonField(int type) {
  return type == FPDF_FORMFIELD_CHECKBOX || type == FPDF_FORMFIELD_RADIOBUTTON || type == FPDF_FORMFIELD_PUSHBUTTON;
}

// A widget's box on its page as page,left,top,right,bottom (0..1, y from top).
std::string widgetBox(FPDF_PAGE page, FPDF_ANNOTATION annot, int index) {
  FS_RECTF r{0, 0, 0, 0};
  if (!FPDFAnnot_GetRect(annot, &r)) return "";
  float w = FPDF_GetPageWidthF(page), h = FPDF_GetPageHeightF(page);
  if (w <= 0 || h <= 0) return "";
  float left = std::min(r.left, r.right) / w, right = std::max(r.left, r.right) / w;
  float top = 1 - std::max(r.top, r.bottom) / h, bottom = 1 - std::min(r.top, r.bottom) / h;
  char buf[160];
  snprintf(buf, sizeof buf, "%d,%.6f,%.6f,%.6f,%.6f", index, left, top, right, bottom);
  return buf;
}

// Collected form field: widgets of the same name are one field.
struct FormField {
  int type = 0;
  int flags = 0;
  std::vector<unsigned short> name;
  std::vector<unsigned short> value;
  std::vector<std::vector<unsigned short>> options;
  std::vector<std::string> boxes;
};

std::vector<unsigned short> fieldName(FPDF_FORMHANDLE form, FPDF_ANNOTATION a) {
  return widgetStr([&](unsigned short* b, unsigned long n) { return FPDFAnnot_GetFormFieldName(form, a, b, n); });
}
std::vector<unsigned short> fieldValue(FPDF_FORMHANDLE form, FPDF_ANNOTATION a) {
  return widgetStr([&](unsigned short* b, unsigned long n) { return FPDFAnnot_GetFormFieldValue(form, a, b, n); });
}

// Serialize one field to a line (no trailing newline):
//   type \t flags \t b64(name) \t b64(value) \t nOpts \t b64(opt)... \t nBoxes \t box...
std::string fieldLine(const FormField& f) {
  std::string line = std::to_string(f.type) + "\t" + std::to_string(f.flags) + "\t" + b64utf16(f.name) + "\t" + b64utf16(f.value);
  line += "\t" + std::to_string(f.options.size());
  for (const auto& o : f.options) line += "\t" + b64utf16(o);
  line += "\t" + std::to_string(f.boxes.size());
  for (const auto& b : f.boxes) line += "\t" + b;
  return line;
}

}  // namespace

extern "C" {

JNIEXPORT jint JNI_OnLoad(JavaVM* vm, void*) {
  gVm = vm;
  FPDF_LIBRARY_CONFIG config{};
  config.version = 2;
  FPDF_InitLibraryWithConfig(&config);
  return JNI_VERSION_1_6;
}

JNIEXPORT jlong JNICALL Java_expo_modules_pdfreader_Pdfium_openPath(JNIEnv* e, jclass, jstring path,
                                                                    jstring password) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  const char* p = e->GetStringUTFChars(path, nullptr);
  const char* pw = password ? e->GetStringUTFChars(password, nullptr) : nullptr;
  auto* d = new Document();
  d->doc = FPDF_LoadDocument(p, pw);
  e->ReleaseStringUTFChars(path, p);
  if (pw) e->ReleaseStringUTFChars(password, pw);
  return finishOpen(e, d);
}

JNIEXPORT jlong JNICALL Java_expo_modules_pdfreader_Pdfium_openSource(JNIEnv* e, jclass, jobject source,
                                                                      jlong length, jstring password) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  if (!gReadAt) {
    // From the base class, so the ID is valid for every RangeSource subclass.
    jclass cls = e->FindClass("expo/modules/pdfreader/RangeSource");
    gReadAt = e->GetMethodID(cls, "readAt", "(JLjava/nio/ByteBuffer;)I");
    e->DeleteLocalRef(cls);
    if (!gReadAt) return 0;
  }
  auto* d = new Document();
  d->source = e->NewGlobalRef(source);
  d->access.m_FileLen = static_cast<unsigned long>(length);
  d->access.m_GetBlock = getBlock;
  d->access.m_Param = d;
  const char* pw = password ? e->GetStringUTFChars(password, nullptr) : nullptr;
  d->doc = FPDF_LoadCustomDocument(&d->access, pw);
  if (pw) e->ReleaseStringUTFChars(password, pw);
  return finishOpen(e, d);
}

// PDFium error of the last failed open: 3 format, 4 password, 1 unknown…
JNIEXPORT jint JNICALL Java_expo_modules_pdfreader_Pdfium_lastError(JNIEnv*, jclass) {
  return static_cast<jint>(gLastError);
}

JNIEXPORT void JNICALL Java_expo_modules_pdfreader_Pdfium_close(JNIEnv* e, jclass, jlong handle) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  auto* d = reinterpret_cast<Document*>(handle);
  if (!d) return;
  if (d->form) FPDFDOC_ExitFormFillEnvironment(d->form);
  FPDF_CloseDocument(d->doc);
  if (d->source) e->DeleteGlobalRef(d->source);
  delete d;
}

JNIEXPORT jint JNICALL Java_expo_modules_pdfreader_Pdfium_pageCount(JNIEnv*, jclass, jlong handle) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  return FPDF_GetPageCount(reinterpret_cast<Document*>(handle)->doc);
}

// Sizes of all pages in points, [w0, h0, w1, h1, …], without loading a page.
JNIEXPORT jfloatArray JNICALL Java_expo_modules_pdfreader_Pdfium_pageSizes(JNIEnv* e, jclass,
                                                                           jlong handle) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  FPDF_DOCUMENT doc = reinterpret_cast<Document*>(handle)->doc;
  int n = FPDF_GetPageCount(doc);
  jfloatArray out = e->NewFloatArray(n * 2);
  jfloat* v = e->GetFloatArrayElements(out, nullptr);
  for (int i = 0; i < n; i++) {
    FS_SIZEF s{0, 0};
    FPDF_GetPageSizeByIndexF(doc, i, &s);
    v[i * 2] = s.width;
    v[i * 2 + 1] = s.height;
  }
  e->ReleaseFloatArrayElements(out, v, 0);
  return out;
}

// Renders the region of page `index` that starts at (x, y) of the page drawn
// `pageWidth` × `pageHeight` pixels, into `bitmap` (ARGB_8888). The bitmap
// size is the tile size: a tile of a page zoomed to 8000 px costs only its own
// pixels. Returns 0 on success.
JNIEXPORT jint JNICALL Java_expo_modules_pdfreader_Pdfium_renderTile(JNIEnv* e, jclass, jlong handle,
                                                                     jint index, jobject bitmap,
                                                                     jint x, jint y, jint pageWidth,
                                                                     jint pageHeight, jint flags) {
  AndroidBitmapInfo info;
  if (AndroidBitmap_getInfo(e, bitmap, &info) != ANDROID_BITMAP_RESULT_SUCCESS ||
      info.format != ANDROID_BITMAP_FORMAT_RGBA_8888) {
    return 1;
  }
  void* pixels = nullptr;
  if (AndroidBitmap_lockPixels(e, bitmap, &pixels) != ANDROID_BITMAP_RESULT_SUCCESS) return 2;

  int result = 0;
  {
    std::lock_guard<std::recursive_mutex> g(gLock);
    Document* d = reinterpret_cast<Document*>(handle);
    FPDF_PAGE page = FPDF_LoadPage(d->doc, index);
    if (!page) {
      result = 3;
    } else {
      if (d->form) FORM_OnAfterLoadPage(page, d->form);
      FPDF_BITMAP bmp = FPDFBitmap_CreateEx(static_cast<int>(info.width), static_cast<int>(info.height),
                                            FPDFBitmap_BGRA, pixels, static_cast<int>(info.stride));
      FPDFBitmap_FillRect(bmp, 0, 0, static_cast<int>(info.width), static_cast<int>(info.height),
                          0xFFFFFFFF);
      // Android's ARGB_8888 is RGBA in memory: ask PDFium for that byte order.
      FPDF_RenderPageBitmap(bmp, page, -x, -y, pageWidth, pageHeight, 0,
                            flags | FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER);
      // Then the widgets: form fields, and the visible stamps of signatures.
      if (d->form) {
        FPDF_FFLDraw(d->form, bmp, page, -x, -y, pageWidth, pageHeight, 0,
                     flags | FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER);
        FORM_OnBeforeClosePage(page, d->form);
      }
      FPDFBitmap_Destroy(bmp);
      FPDF_ClosePage(page);
    }
  }
  AndroidBitmap_unlockPixels(e, bitmap);
  return result;
}

// --- text --------------------------------------------------------------------------
//
// Page coordinates are given normalized to the page as displayed (0..1 from
// the top left, rotation applied), the space the reader and the annotation
// store work in. kNorm is the device size used for the conversion.
constexpr int kNorm = 100000;

static void pageDeviceSize(FPDF_PAGE page, int* w, int* h) {
  float pw = FPDF_GetPageWidthF(page);
  float ph = FPDF_GetPageHeightF(page);
  *w = kNorm;
  *h = pw > 0 ? static_cast<int>(kNorm * ph / pw) : kNorm;
}

// The text of a page, one UTF-16 unit per PDFium character (characters
// outside the BMP become U+FFFD), so string index i is character i.
// The part of the page its largest image covers (0..1): a scan, or text with a picture.
// An image inside a form counts with the box of the form.
JNIEXPORT jfloat JNICALL Java_expo_modules_pdfreader_Pdfium_imageShare(JNIEnv*, jclass, jlong handle, jint index) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  FPDF_PAGE page = FPDF_LoadPage(reinterpret_cast<Document*>(handle)->doc, index);
  if (!page) return 0;
  float area = FPDF_GetPageWidthF(page) * FPDF_GetPageHeightF(page), best = 0;
  int n = std::min(FPDFPage_CountObjects(page), 2000);
  for (int i = 0; i < n; i++) {
    FPDF_PAGEOBJECT o = FPDFPage_GetObject(page, i);
    int type = FPDFPageObj_GetType(o);
    bool image = type == FPDF_PAGEOBJ_IMAGE;
    if (type == FPDF_PAGEOBJ_FORM) {
      int m = std::min(FPDFFormObj_CountObjects(o), 50);
      for (int k = 0; k < m && !image; k++) image = FPDFPageObj_GetType(FPDFFormObj_GetObject(o, k)) == FPDF_PAGEOBJ_IMAGE;
    }
    float l, b, r, t;
    if (image && FPDFPageObj_GetBounds(o, &l, &b, &r, &t)) best = std::max(best, (r - l) * (t - b));
  }
  FPDF_ClosePage(page);
  return area > 0 ? std::min(best / area, 1.0f) : 0;
}

JNIEXPORT jstring JNICALL Java_expo_modules_pdfreader_Pdfium_pageText(JNIEnv* e, jclass, jlong handle,
                                                                     jint index) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  FPDF_PAGE page = FPDF_LoadPage(reinterpret_cast<Document*>(handle)->doc, index);
  if (!page) return nullptr;
  FPDF_TEXTPAGE text = FPDFText_LoadPage(page);
  std::vector<jchar> chars;
  if (text) {
    int n = FPDFText_CountChars(text);
    chars.reserve(n);
    for (int i = 0; i < n; i++) {
      unsigned int c = FPDFText_GetUnicode(text, i);
      chars.push_back(c > 0xFFFF || c == 0 ? 0xFFFD : static_cast<jchar>(c));
    }
    FPDFText_ClosePage(text);
  }
  FPDF_ClosePage(page);
  return e->NewString(chars.data(), static_cast<jsize>(chars.size()));
}

// Per character: left, top, right, bottom (normalized), font size (points),
// flags (1 generated by PDFium: a space or line break it inferred; 2 a hyphen
// at a line end).
JNIEXPORT jfloatArray JNICALL Java_expo_modules_pdfreader_Pdfium_pageChars(JNIEnv* e, jclass, jlong handle,
                                                                           jint index) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  FPDF_PAGE page = FPDF_LoadPage(reinterpret_cast<Document*>(handle)->doc, index);
  if (!page) return nullptr;
  FPDF_TEXTPAGE text = FPDFText_LoadPage(page);
  int n = text ? FPDFText_CountChars(text) : 0;
  int w, h;
  pageDeviceSize(page, &w, &h);
  std::vector<jfloat> out(static_cast<size_t>(n) * 6);
  for (int i = 0; i < n; i++) {
    FS_RECTF r{0, 0, 0, 0};
    double cl = 0, cr = 0, cb = 0, ct = 0;
    if (FPDFText_GetLooseCharBox(text, i, &r)) {
      cl = r.left;
      cr = r.right;
      ct = r.top;
      cb = r.bottom;
    } else {
      FPDFText_GetCharBox(text, i, &cl, &cr, &cb, &ct);
    }
    int x0, y0, x1, y1;
    FPDF_PageToDevice(page, 0, 0, w, h, 0, cl, ct, &x0, &y0);
    FPDF_PageToDevice(page, 0, 0, w, h, 0, cr, cb, &x1, &y1);
    jfloat* o = &out[static_cast<size_t>(i) * 6];
    o[0] = static_cast<float>(std::min(x0, x1)) / w;
    o[1] = static_cast<float>(std::min(y0, y1)) / h;
    o[2] = static_cast<float>(std::max(x0, x1)) / w;
    o[3] = static_cast<float>(std::max(y0, y1)) / h;
    o[4] = static_cast<float>(FPDFText_GetFontSize(text, i));
    o[5] = static_cast<float>((FPDFText_IsGenerated(text, i) == 1 ? 1 : 0) |
                              (FPDFText_IsHyphen(text, i) == 1 ? 2 : 0));
  }
  if (text) FPDFText_ClosePage(text);
  FPDF_ClosePage(page);
  jfloatArray arr = e->NewFloatArray(static_cast<jsize>(out.size()));
  e->SetFloatArrayRegion(arr, 0, static_cast<jsize>(out.size()), out.data());
  return arr;
}

// The permanent file identifier (first /ID entry): it survives incremental
// updates, so notes made on a document stay with its signed copies.
JNIEXPORT jbyteArray JNICALL Java_expo_modules_pdfreader_Pdfium_fileId(JNIEnv* e, jclass, jlong handle) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  FPDF_DOCUMENT doc = reinterpret_cast<Document*>(handle)->doc;
  unsigned long n = FPDF_GetFileIdentifier(doc, FILEIDTYPE_PERMANENT, nullptr, 0);
  if (n <= 1) return e->NewByteArray(0);
  std::vector<char> buf(n);
  FPDF_GetFileIdentifier(doc, FILEIDTYPE_PERMANENT, buf.data(), n);
  jbyteArray out = e->NewByteArray(static_cast<jsize>(n - 1));  // without the terminating NUL
  e->SetByteArrayRegion(out, 0, static_cast<jsize>(n - 1), reinterpret_cast<jbyte*>(buf.data()));
  return out;
}

// --- outline -------------------------------------------------------------------------

// The document's outline (its bookmarks: the table of contents), depth first,
// one entry per line: level \t page (0-based, -1 when it goes nowhere in this
// document) \t title. A crafted file may loop its bookmarks: entries are
// visited once, at most 5000 of them, at most 16 levels deep.
static void outlineWalk(FPDF_DOCUMENT doc, FPDF_BOOKMARK first, int level, std::vector<jchar>& out,
                        std::unordered_set<FPDF_BOOKMARK>& seen) {
  for (FPDF_BOOKMARK b = first; b && seen.size() < 5000 && level < 16; b = FPDFBookmark_GetNextSibling(doc, b)) {
    // A hash set: a list searched for each entry made 5000 entries 12.5 million comparisons.
    if (!seen.insert(b).second) return;
    FPDF_DEST dest = FPDFBookmark_GetDest(doc, b);
    if (!dest) {
      FPDF_ACTION action = FPDFBookmark_GetAction(b);
      if (action && FPDFAction_GetType(action) == PDFACTION_GOTO) dest = FPDFAction_GetDest(doc, action);
    }
    int page = dest ? FPDFDest_GetDestPageIndex(doc, dest) : -1;
    std::string head = std::to_string(level) + "\t" + std::to_string(page) + "\t";
    for (char c : head) out.push_back(static_cast<jchar>(c));
    unsigned long n = FPDFBookmark_GetTitle(b, nullptr, 0);  // bytes, UTF-16LE with a terminating NUL
    if (n > 2) {
      std::vector<unsigned short> title(n / 2);
      FPDFBookmark_GetTitle(b, title.data(), n);
      for (size_t i = 0; i + 1 < title.size(); i++) {
        jchar c = title[i];
        out.push_back(c == '\t' || c == '\n' || c == '\r' ? ' ' : c);
      }
    }
    out.push_back('\n');
    outlineWalk(doc, FPDFBookmark_GetFirstChild(doc, b), level + 1, out, seen);
  }
}

JNIEXPORT jstring JNICALL Java_expo_modules_pdfreader_Pdfium_outline(JNIEnv* e, jclass, jlong handle) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  FPDF_DOCUMENT doc = reinterpret_cast<Document*>(handle)->doc;
  std::vector<jchar> out;
  std::unordered_set<FPDF_BOOKMARK> seen;
  outlineWalk(doc, FPDFBookmark_GetFirstChild(doc, nullptr), 0, out, seen);
  return e->NewString(out.data(), static_cast<jsize>(out.size()));
}

// --- links ---------------------------------------------------------------------------

// The link annotations of a page, one per line:
//   kind \t left \t top \t right \t bottom \t value
// kind: uri (value: the URI as written), page (value: 0-based page), launch
// (opens a file or runs a program: never followed), remote (another PDF),
// other. The box is normalized like characters.
JNIEXPORT jstring JNICALL Java_expo_modules_pdfreader_Pdfium_pageLinks(JNIEnv* e, jclass, jlong handle,
                                                                      jint index) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  FPDF_DOCUMENT doc = reinterpret_cast<Document*>(handle)->doc;
  FPDF_PAGE page = FPDF_LoadPage(doc, index);
  if (!page) return nullptr;
  int w, h;
  pageDeviceSize(page, &w, &h);
  std::string out;
  int pos = 0;
  FPDF_LINK link = nullptr;
  while (FPDFLink_Enumerate(page, &pos, &link)) {
    FS_RECTF r{0, 0, 0, 0};
    if (!FPDFLink_GetAnnotRect(link, &r)) continue;
    int x0, y0, x1, y1;
    FPDF_PageToDevice(page, 0, 0, w, h, 0, r.left, r.top, &x0, &y0);
    FPDF_PageToDevice(page, 0, 0, w, h, 0, r.right, r.bottom, &x1, &y1);
    std::string kind = "other";
    std::string value;
    FPDF_DEST dest = FPDFLink_GetDest(doc, link);
    FPDF_ACTION action = FPDFLink_GetAction(link);
    if (!dest && action && FPDFAction_GetType(action) == PDFACTION_GOTO) dest = FPDFAction_GetDest(doc, action);
    if (dest) {
      kind = "page";
      value = std::to_string(FPDFDest_GetDestPageIndex(doc, dest));
    } else if (action) {
      unsigned long type = FPDFAction_GetType(action);
      if (type == PDFACTION_URI) {
        kind = "uri";
        unsigned long n = FPDFAction_GetURIPath(doc, action, nullptr, 0);
        if (n > 1) {
          std::vector<char> buf(n);
          FPDFAction_GetURIPath(doc, action, buf.data(), n);
          value.assign(buf.data(), n - 1);
        }
      } else if (type == PDFACTION_LAUNCH) {
        kind = "launch";
      } else if (type == PDFACTION_REMOTEGOTO || type == PDFACTION_EMBEDDEDGOTO) {
        kind = "remote";
      }
    }
    // Tabs and line breaks cannot be part of a value we split on, and bytes
    // above ASCII (a crafted file may hold invalid UTF-8, which would abort
    // NewStringUTF) are percent-escaped.
    std::string safe;
    for (unsigned char c : value) {
      if (c == '\t' || c == '\n' || c == '\r') {
        safe += ' ';
      } else if (c < 0x20 || c >= 0x80) {
        char esc[4];
        snprintf(esc, sizeof esc, "%%%02X", c);
        safe += esc;
      } else {
        safe += static_cast<char>(c);
      }
    }
    value = safe;
    char box[160];
    snprintf(box, sizeof box, "\t%.6f\t%.6f\t%.6f\t%.6f\t", static_cast<float>(std::min(x0, x1)) / w,
             static_cast<float>(std::min(y0, y1)) / h, static_cast<float>(std::max(x0, x1)) / w,
             static_cast<float>(std::max(y0, y1)) / h);
    out += kind + box + value + "\n";
  }
  FPDF_ClosePage(page);
  return e->NewStringUTF(out.c_str());
}

// --- signatures ---------------------------------------------------------------------

// Sizes of pages [from, from + count) as [w, h, …] in points; 0, 0 for a page
// that could not be read (a range that failed: asked again later). Each size
// loads only that page's dictionary, not its content.
JNIEXPORT jfloatArray JNICALL Java_expo_modules_pdfreader_Pdfium_pageSizesRange(JNIEnv* e, jclass, jlong handle,
                                                                                jint from, jint count) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  FPDF_DOCUMENT doc = reinterpret_cast<Document*>(handle)->doc;
  int n = FPDF_GetPageCount(doc);
  if (from < 0 || count < 0 || from + count > n) count = 0;
  jfloatArray out = e->NewFloatArray(count * 2);
  jfloat* v = e->GetFloatArrayElements(out, nullptr);
  for (int i = 0; i < count; i++) {
    FS_SIZEF s{0, 0};
    if (!FPDF_GetPageSizeByIndexF(doc, from + i, &s)) s = FS_SIZEF{0, 0};
    v[i * 2] = s.width;
    v[i * 2 + 1] = s.height;
  }
  e->ReleaseFloatArrayElements(out, v, 0);
  return out;
}

JNIEXPORT jint JNICALL Java_expo_modules_pdfreader_Pdfium_signatureCount(JNIEnv*, jclass, jlong handle) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  return FPDF_GetSignatureCount(reinterpret_cast<Document*>(handle)->doc);
}

// The CMS (PKCS #7) blob of signature i, as stored (with its zero padding).
JNIEXPORT jbyteArray JNICALL Java_expo_modules_pdfreader_Pdfium_signatureContents(JNIEnv* e, jclass,
                                                                                   jlong handle, jint i) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  FPDF_SIGNATURE sig = FPDF_GetSignatureObject(reinterpret_cast<Document*>(handle)->doc, i);
  if (!sig) return nullptr;
  unsigned long n = FPDFSignatureObj_GetContents(sig, nullptr, 0);
  std::vector<char> buf(n);
  if (n) FPDFSignatureObj_GetContents(sig, buf.data(), n);
  jbyteArray out = e->NewByteArray(static_cast<jsize>(n));
  e->SetByteArrayRegion(out, 0, static_cast<jsize>(n), reinterpret_cast<jbyte*>(buf.data()));
  return out;
}

JNIEXPORT jintArray JNICALL Java_expo_modules_pdfreader_Pdfium_signatureByteRange(JNIEnv* e, jclass,
                                                                                   jlong handle, jint i) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  FPDF_SIGNATURE sig = FPDF_GetSignatureObject(reinterpret_cast<Document*>(handle)->doc, i);
  if (!sig) return nullptr;
  unsigned long n = FPDFSignatureObj_GetByteRange(sig, nullptr, 0);
  std::vector<int> buf(n);
  if (n) FPDFSignatureObj_GetByteRange(sig, buf.data(), n);
  jintArray out = e->NewIntArray(static_cast<jsize>(n));
  e->SetIntArrayRegion(out, 0, static_cast<jsize>(n), reinterpret_cast<jint*>(buf.data()));
  return out;
}

// 0 /SubFilter, 1 /Reason, 2 /M (signing time as written), 3 DocMDP permission.
JNIEXPORT jstring JNICALL Java_expo_modules_pdfreader_Pdfium_signatureField(JNIEnv* e, jclass, jlong handle,
                                                                            jint i, jint field) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  FPDF_SIGNATURE sig = FPDF_GetSignatureObject(reinterpret_cast<Document*>(handle)->doc, i);
  if (!sig) return nullptr;
  if (field == 1) {
    unsigned long n = FPDFSignatureObj_GetReason(sig, nullptr, 0);
    if (n < 4) return e->NewStringUTF("");
    std::vector<jchar> buf(n / 2);
    FPDFSignatureObj_GetReason(sig, buf.data(), n);
    return e->NewString(buf.data(), static_cast<jsize>(n / 2 - 1));
  }
  if (field == 3) return e->NewStringUTF(std::to_string(FPDFSignatureObj_GetDocMDPPermission(sig)).c_str());
  unsigned long n = field == 0 ? FPDFSignatureObj_GetSubFilter(sig, nullptr, 0) : FPDFSignatureObj_GetTime(sig, nullptr, 0);
  if (n < 1) return e->NewStringUTF("");
  std::vector<char> buf(n);
  if (field == 0) {
    FPDFSignatureObj_GetSubFilter(sig, buf.data(), n);
  } else {
    FPDFSignatureObj_GetTime(sig, buf.data(), n);
  }
  // Bytes as written in the file: both are ASCII by the spec, but a crafted
  // PDF can put anything there, and NewStringUTF aborts the app on bytes that
  // are not (modified) UTF-8. Printable ASCII only, the rest as '?'.
  std::string text;
  for (unsigned long k = 0; k < n && buf[k] != 0; k++) {
    unsigned char ch = static_cast<unsigned char>(buf[k]);
    text += ch >= 0x20 && ch < 0x7f ? static_cast<char>(ch) : '?';
  }
  return e->NewStringUTF(text.c_str());
}

// --- editing ------------------------------------------------------------------------

// Draws strokes onto page `index` as vector paths in its content (handwriting,
// a handwritten signature). points: x, y pairs normalized to the displayed
// page; counts: points per stroke; width: a fraction of the page width.
JNIEXPORT jboolean JNICALL Java_expo_modules_pdfreader_Pdfium_addInk(JNIEnv* e, jclass, jlong handle, jint index,
                                                                     jfloatArray points, jintArray counts, jint argb,
                                                                     jfloat width) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  FPDF_PAGE page = FPDF_LoadPage(reinterpret_cast<Document*>(handle)->doc, index);
  if (!page) return JNI_FALSE;
  int w, h;
  pageDeviceSize(page, &w, &h);
  jsize np = e->GetArrayLength(points);
  jsize nc = e->GetArrayLength(counts);
  std::vector<jfloat> pts(np);
  std::vector<jint> cnt(nc);
  e->GetFloatArrayRegion(points, 0, np, pts.data());
  e->GetIntArrayRegion(counts, 0, nc, cnt.data());
  auto toPage = [&](size_t k, float* x, float* y) {
    double px = 0, py = 0;
    FPDF_DeviceToPage(page, 0, 0, w, h, 0, static_cast<int>(pts[k * 2] * w), static_cast<int>(pts[k * 2 + 1] * h),
                      &px, &py);
    *x = static_cast<float>(px);
    *y = static_cast<float>(py);
  };
  size_t k = 0;
  bool ok = true;
  for (jint c : cnt) {
    if (c <= 0 || (k + c) * 2 > static_cast<size_t>(np)) {
      ok = false;
      break;
    }
    float x, y;
    toPage(k, &x, &y);
    FPDF_PAGEOBJECT path = FPDFPageObj_CreateNewPath(x, y);
    for (jint j = 1; j < c; j++) {
      toPage(k + j, &x, &y);
      FPDFPath_LineTo(path, x, y);
    }
    if (c == 1) FPDFPath_LineTo(path, x + 0.01f, y);  // a dot
    FPDFPageObj_SetStrokeColor(path, (argb >> 16) & 0xFF, (argb >> 8) & 0xFF, argb & 0xFF, (argb >> 24) & 0xFF);
    FPDFPageObj_SetStrokeWidth(path, width * FPDF_GetPageWidthF(page));
    FPDFPageObj_SetLineCap(path, 1);   // round
    FPDFPageObj_SetLineJoin(path, 1);  // round
    FPDFPath_SetDrawMode(path, FPDF_FILLMODE_NONE, 1);
    FPDFPage_InsertObject(page, path);
    k += c;
  }
  ok = ok && FPDFPage_GenerateContent(page);
  FPDF_ClosePage(page);
  return ok ? JNI_TRUE : JNI_FALSE;
}

struct FileWriter : FPDF_FILEWRITE {
  FILE* f;
};

static int writeBlock(FPDF_FILEWRITE* self, const void* data, unsigned long size) {
  return fwrite(data, 1, size, static_cast<FileWriter*>(self)->f) == size ? 1 : 0;
}

// Saves the document to `path`. Incremental: the original bytes are kept as
// they are and the changes appended, so earlier digital signatures still
// verify (and show what was added after them).
JNIEXPORT jboolean JNICALL Java_expo_modules_pdfreader_Pdfium_saveIncremental(JNIEnv* e, jclass, jlong handle,
                                                                              jstring path) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  const char* p = e->GetStringUTFChars(path, nullptr);
  FILE* f = fopen(p, "wb");
  e->ReleaseStringUTFChars(path, p);
  if (!f) return JNI_FALSE;
  FileWriter w{};
  w.version = 1;
  w.WriteBlock = writeBlock;
  w.f = f;
  bool ok = FPDF_SaveAsCopy(reinterpret_cast<Document*>(handle)->doc, &w, FPDF_INCREMENTAL);
  ok = (fclose(f) == 0) && ok;
  return ok ? JNI_TRUE : JNI_FALSE;
}

// Merge several PDFs into one new file at `output`, in the order given. For each
// input, `pages[k]` is null to take every page, or the 0-based indices to take in
// order. Returns the page count written, or -1 on failure.
JNIEXPORT jint JNICALL Java_expo_modules_pdfreader_Pdfium_mergePdfs(JNIEnv* e, jclass, jobjectArray paths,
                                                                    jobjectArray passwords, jobjectArray pages,
                                                                    jstring output) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  FPDF_DOCUMENT dest = FPDF_CreateNewDocument();
  if (!dest) return -1;
  jsize n = e->GetArrayLength(paths);
  int at = 0;  // next insert position in dest
  for (jsize k = 0; k < n; k++) {
    auto jp = reinterpret_cast<jstring>(e->GetObjectArrayElement(paths, k));
    auto jpw = reinterpret_cast<jstring>(e->GetObjectArrayElement(passwords, k));
    const char* p = e->GetStringUTFChars(jp, nullptr);
    const char* pw = jpw ? e->GetStringUTFChars(jpw, nullptr) : nullptr;
    FPDF_DOCUMENT src = FPDF_LoadDocument(p, pw);
    e->ReleaseStringUTFChars(jp, p);
    if (jpw) e->ReleaseStringUTFChars(jpw, pw);
    e->DeleteLocalRef(jp);
    if (jpw) e->DeleteLocalRef(jpw);
    if (!src) { FPDF_CloseDocument(dest); return -1; }
    int pc = FPDF_GetPageCount(src);
    auto jpages = reinterpret_cast<jintArray>(e->GetObjectArrayElement(pages, k));
    bool ok;
    if (jpages) {
      jsize m = e->GetArrayLength(jpages);
      jint* arr = e->GetIntArrayElements(jpages, nullptr);
      std::vector<int> idx;
      idx.reserve(m);
      bool bad = false;
      for (jsize j = 0; j < m; j++) {
        int v = arr[j];
        if (v < 0 || v >= pc) { bad = true; break; }
        idx.push_back(v);
      }
      e->ReleaseIntArrayElements(jpages, arr, JNI_ABORT);
      e->DeleteLocalRef(jpages);
      if (bad) { FPDF_CloseDocument(src); FPDF_CloseDocument(dest); return -1; }
      ok = idx.empty() ? true : FPDF_ImportPagesByIndex(dest, src, idx.data(), idx.size(), at);
      at += static_cast<int>(idx.size());
    } else {
      ok = FPDF_ImportPages(dest, src, nullptr, at);  // null range: all pages
      at += pc;
    }
    FPDF_CloseDocument(src);
    if (!ok) { FPDF_CloseDocument(dest); return -1; }
  }
  const char* o = e->GetStringUTFChars(output, nullptr);
  FILE* f = fopen(o, "wb");
  e->ReleaseStringUTFChars(output, o);
  if (!f) { FPDF_CloseDocument(dest); return -1; }
  FileWriter w{};
  w.version = 1;
  w.WriteBlock = writeBlock;
  w.f = f;
  bool saved = FPDF_SaveAsCopy(dest, &w, 0);  // full save, not incremental
  int count = FPDF_GetPageCount(dest);
  FPDF_CloseDocument(dest);
  return ((fclose(f) == 0) && saved) ? count : -1;
}

// --- AcroForm fields -----------------------------------------------------------------

static bool equalsAscii(const std::vector<unsigned short>& u, const char* s) {
  size_t n = strlen(s);
  if (u.size() != n) return false;
  for (size_t i = 0; i < n; i++)
    if (u[i] != static_cast<unsigned short>(static_cast<unsigned char>(s[i]))) return false;
  return true;
}

// Apply a value to one matching widget; see PdfiumBridge.mm for the field-type rules.
static bool applyField(FPDF_FORMHANDLE form, FPDF_ANNOTATION a, FPDF_PAGE page, const std::vector<unsigned short>& value) {
  int type = FPDFAnnot_GetFormFieldType(form, a);
  int flags = FPDFAnnot_GetFormFieldFlags(form, a);
  std::vector<unsigned short> z = value;
  z.push_back(0);  // NUL terminator for FPDF_WIDESTRING
  auto clickCenter = [&] {
    FS_RECTF r{0, 0, 0, 0};
    if (!FPDFAnnot_GetRect(a, &r)) return;
    FORM_OnLButtonDown(form, page, 0, (r.left + r.right) / 2, (r.top + r.bottom) / 2);
    FORM_OnLButtonUp(form, page, 0, (r.left + r.right) / 2, (r.top + r.bottom) / 2);
    FORM_ForceToKillFocus(form);
  };
  auto replaceText = [&] {
    FORM_SetFocusedAnnot(form, a);
    FORM_SelectAllText(form, page);
    FORM_ReplaceSelection(form, page, z.data());
    FORM_ForceToKillFocus(form);
  };
  switch (type) {
    case FPDF_FORMFIELD_TEXTFIELD:
      replaceText();
      return true;
    case FPDF_FORMFIELD_COMBOBOX:
    case FPDF_FORMFIELD_LISTBOX: {
      if (type == FPDF_FORMFIELD_COMBOBOX && (flags & FPDF_FORMFLAG_CHOICE_EDIT)) {
        replaceText();
        return true;
      }
      int oc = FPDFAnnot_GetOptionCount(form, a), hit = -1;
      for (int k = 0; k < oc; k++) {
        auto label = widgetStr([&](unsigned short* b, unsigned long n) { return FPDFAnnot_GetOptionLabel(form, a, k, b, n); });
        if (label == value) {
          hit = k;
          break;
        }
      }
      if (hit < 0) return false;
      for (int k = 0; k < oc; k++) FORM_SetIndexSelected(form, page, k, k == hit ? 1 : 0);
      return true;
    }
    case FPDF_FORMFIELD_CHECKBOX: {
      auto cur = fieldValue(form, a);
      bool isOn = !cur.empty() && !equalsAscii(cur, "Off");
      std::string v;
      for (unsigned short c : value) v += c >= 'A' && c <= 'Z' ? static_cast<char>(c + 32) : c < 128 ? static_cast<char>(c) : '?';
      bool want = !(v.empty() || v == "false" || v == "off" || v == "0" || v == "no");
      if (want != isOn) clickCenter();
      return true;
    }
    case FPDF_FORMFIELD_RADIOBUTTON: {
      auto ev = widgetStr([&](unsigned short* b, unsigned long n) { return FPDFAnnot_GetFormFieldExportValue(form, a, b, n); });
      if (ev != value) return false;  // a different control of the group
      clickCenter();
      return true;
    }
    default:
      return false;
  }
}

static std::string describeOne(FPDF_FORMHANDLE form, FPDF_ANNOTATION a, int type, int pageIndex, FPDF_PAGE page) {
  FormField f;
  f.type = type;
  f.flags = FPDFAnnot_GetFormFieldFlags(form, a);
  f.name = fieldName(form, a);
  f.value = fieldValue(form, a);
  int oc = FPDFAnnot_GetOptionCount(form, a);
  for (int k = 0; k < oc; k++) f.options.push_back(widgetStr([&](unsigned short* b, unsigned long n) { return FPDFAnnot_GetOptionLabel(form, a, k, b, n); }));
  if (type == FPDF_FORMFIELD_RADIOBUTTON) {
    auto ev = widgetStr([&](unsigned short* b, unsigned long n) { return FPDFAnnot_GetFormFieldExportValue(form, a, b, n); });
    if (!ev.empty()) f.options.push_back(ev);
  }
  std::string box = widgetBox(page, a, pageIndex);
  if (!box.empty()) f.boxes.push_back(box);
  return fieldLine(f);
}

// Every fillable field of the document, grouped by name, one per line.
JNIEXPORT jstring JNICALL Java_expo_modules_pdfreader_Pdfium_formFields(JNIEnv* e, jclass, jlong handle) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  auto* d = reinterpret_cast<Document*>(handle);
  if (!d->doc || !d->form) return e->NewStringUTF("");
  std::vector<FormField> fields;
  std::unordered_map<std::u16string, size_t> byName;
  int pages = FPDF_GetPageCount(d->doc);
  for (int i = 0; i < pages; i++) {
    FPDF_PAGE page = FPDF_LoadPage(d->doc, i);
    if (!page) continue;
    FORM_OnAfterLoadPage(page, d->form);
    int m = FPDFPage_GetAnnotCount(page);
    for (int j = 0; j < m; j++) {
      FPDF_ANNOTATION a = FPDFPage_GetAnnot(page, j);
      if (!a) continue;
      int type = FPDFAnnot_GetSubtype(a) == FPDF_ANNOT_WIDGET ? FPDFAnnot_GetFormFieldType(d->form, a) : -1;
      std::vector<unsigned short> name = type < 0 ? std::vector<unsigned short>() : fieldName(d->form, a);
      if (type < 0 || type == FPDF_FORMFIELD_PUSHBUTTON || type == FPDF_FORMFIELD_SIGNATURE || name.empty()) {
        FPDFPage_CloseAnnot(a);
        continue;
      }
      std::u16string key(name.begin(), name.end());
      auto it = byName.find(key);
      size_t idx;
      if (it == byName.end()) {
        FormField f;
        f.type = type;
        f.flags = FPDFAnnot_GetFormFieldFlags(d->form, a);
        f.name = name;
        f.value = fieldValue(d->form, a);
        int oc = FPDFAnnot_GetOptionCount(d->form, a);
        for (int k = 0; k < oc; k++) f.options.push_back(widgetStr([&](unsigned short* b, unsigned long n) { return FPDFAnnot_GetOptionLabel(d->form, a, k, b, n); }));
        idx = fields.size();
        fields.push_back(std::move(f));
        byName[key] = idx;
      } else {
        idx = it->second;
      }
      FormField& f = fields[idx];
      if (type == FPDF_FORMFIELD_RADIOBUTTON) {
        auto ev = widgetStr([&](unsigned short* b, unsigned long n) { return FPDFAnnot_GetFormFieldExportValue(d->form, a, b, n); });
        if (!ev.empty() && std::find(f.options.begin(), f.options.end(), ev) == f.options.end()) f.options.push_back(ev);
      }
      std::string box = widgetBox(page, a, i);
      if (!box.empty()) f.boxes.push_back(box);
      FPDFPage_CloseAnnot(a);
    }
    FORM_OnBeforeClosePage(page, d->form);
    FPDF_ClosePage(page);
  }
  std::string out;
  for (const auto& f : fields) {
    out += fieldLine(f);
    out += "\n";
  }
  return e->NewStringUTF(out.c_str());
}

// The fillable field whose widget is at (x, y) normalized on the page, or null.
JNIEXPORT jstring JNICALL Java_expo_modules_pdfreader_Pdfium_formFieldAt(JNIEnv* e, jclass, jlong handle, jint index, jfloat x, jfloat y) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  auto* d = reinterpret_cast<Document*>(handle);
  if (!d->doc || !d->form) return nullptr;
  FPDF_PAGE page = FPDF_LoadPage(d->doc, index);
  if (!page) return nullptr;
  FORM_OnAfterLoadPage(page, d->form);
  float w = FPDF_GetPageWidthF(page), h = FPDF_GetPageHeightF(page);
  FS_POINTF pt{x * w, (1 - y) * h};
  FPDF_ANNOTATION a = FPDFAnnot_GetFormFieldAtPoint(d->form, page, &pt);
  jstring out = nullptr;
  if (a) {
    int type = FPDFAnnot_GetFormFieldType(d->form, a);
    if (type >= 0 && type != FPDF_FORMFIELD_SIGNATURE && type != FPDF_FORMFIELD_PUSHBUTTON)
      out = e->NewStringUTF(describeOne(d->form, a, type, index, page).c_str());
    FPDFPage_CloseAnnot(a);
  }
  FORM_OnBeforeClosePage(page, d->form);
  FPDF_ClosePage(page);
  return out;
}

// Toggle a checkbox / select a radio at the point; returns the field afterwards, or null.
JNIEXPORT jstring JNICALL Java_expo_modules_pdfreader_Pdfium_clickFormField(JNIEnv* e, jclass, jlong handle, jint index, jfloat x, jfloat y) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  auto* d = reinterpret_cast<Document*>(handle);
  if (!d->doc || !d->form) return nullptr;
  FPDF_PAGE page = FPDF_LoadPage(d->doc, index);
  if (!page) return nullptr;
  FORM_OnAfterLoadPage(page, d->form);
  float w = FPDF_GetPageWidthF(page), h = FPDF_GetPageHeightF(page);
  FS_POINTF pt{x * w, (1 - y) * h};
  FPDF_ANNOTATION a = FPDFAnnot_GetFormFieldAtPoint(d->form, page, &pt);
  jstring out = nullptr;
  if (a) {
    int type = FPDFAnnot_GetFormFieldType(d->form, a);
    if (type == FPDF_FORMFIELD_CHECKBOX || type == FPDF_FORMFIELD_RADIOBUTTON) {
      FORM_OnLButtonDown(d->form, page, 0, pt.x, pt.y);
      FORM_OnLButtonUp(d->form, page, 0, pt.x, pt.y);
      FORM_ForceToKillFocus(d->form);
      out = e->NewStringUTF(describeOne(d->form, a, type, index, page).c_str());
    }
    FPDFPage_CloseAnnot(a);
  }
  FORM_OnBeforeClosePage(page, d->form);
  FPDF_ClosePage(page);
  return out;
}

// Set a field's value by fully qualified name; true if applied. Does not save.
JNIEXPORT jboolean JNICALL Java_expo_modules_pdfreader_Pdfium_setFormField(JNIEnv* e, jclass, jlong handle, jstring name, jstring value) {
  std::lock_guard<std::recursive_mutex> g(gLock);
  auto* d = reinterpret_cast<Document*>(handle);
  if (!d->doc || !d->form) return JNI_FALSE;
  const jchar* nc = e->GetStringChars(name, nullptr);
  std::vector<unsigned short> wantName(nc, nc + e->GetStringLength(name));
  e->ReleaseStringChars(name, nc);
  const jchar* vc = e->GetStringChars(value, nullptr);
  std::vector<unsigned short> wantValue(vc, vc + e->GetStringLength(value));
  e->ReleaseStringChars(value, vc);
  bool done = false;
  int pages = FPDF_GetPageCount(d->doc);
  for (int i = 0; i < pages && !done; i++) {
    FPDF_PAGE page = FPDF_LoadPage(d->doc, i);
    if (!page) continue;
    FORM_OnAfterLoadPage(page, d->form);
    int m = FPDFPage_GetAnnotCount(page);
    for (int j = 0; j < m; j++) {
      FPDF_ANNOTATION a = FPDFPage_GetAnnot(page, j);
      if (!a) continue;
      if (FPDFAnnot_GetSubtype(a) == FPDF_ANNOT_WIDGET && fieldName(d->form, a) == wantName && applyField(d->form, a, page, wantValue)) done = true;
      FPDFPage_CloseAnnot(a);
      if (done) break;
    }
    FORM_OnBeforeClosePage(page, d->form);
    FPDF_ClosePage(page);
  }
  return done ? JNI_TRUE : JNI_FALSE;
}

}  // extern "C"
