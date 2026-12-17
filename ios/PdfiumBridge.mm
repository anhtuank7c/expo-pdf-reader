// See PdfiumBridge.h; the PDFium side follows android/src/main/cpp/pdfreader.cpp.
#import "PdfiumBridge.h"

#include <algorithm>
#include <cstdio>
#include <mutex>
#include <string>
#include <unordered_set>
#include <vector>

#include <pdfium/fpdf_annot.h>
#include <pdfium/fpdf_doc.h>
#include <pdfium/fpdf_edit.h>
#include <pdfium/fpdf_formfill.h>
#include <pdfium/fpdf_ppo.h>
#include <pdfium/fpdf_save.h>
#include <pdfium/fpdf_signature.h>
#include <pdfium/fpdf_text.h>
#include <pdfium/fpdfview.h>

namespace {
std::recursive_mutex gLock;
unsigned long gLastError = 0;
using Guard = std::lock_guard<std::recursive_mutex>;

void initLibrary() {
  static std::once_flag once;
  std::call_once(once, [] {
    FPDF_LIBRARY_CONFIG config{};
    config.version = 2;
    FPDF_InitLibraryWithConfig(&config);
  });
}

int getBlock(void *param, unsigned long position, unsigned char *buf, unsigned long size) {
  PdfReadBlock read = (__bridge PdfReadBlock)param;
  return read(position, buf, size) ? 1 : 0;
}

// Page coordinates are normalized to the page as displayed (0..1 from the top left).
constexpr int kNorm = 100000;

void pageDeviceSize(FPDF_PAGE page, int *w, int *h) {
  float pw = FPDF_GetPageWidthF(page);
  float ph = FPDF_GetPageHeightF(page);
  *w = kNorm;
  *h = pw > 0 ? std::max(1, static_cast<int>(kNorm * ph / pw)) : kNorm;
}

NSString *utf16(const std::vector<unichar> &v) {
  return v.empty() ? @"" : [NSString stringWithCharacters:v.data() length:v.size()];
}

struct FileWriter : FPDF_FILEWRITE {
  FILE *f;
};

int writeBlock(FPDF_FILEWRITE *self, const void *data, unsigned long size) {
  return fwrite(data, 1, size, static_cast<FileWriter *>(self)->f) == size ? 1 : 0;
}

struct Page {
  FPDF_PAGE p;
  Page(FPDF_DOCUMENT d, NSInteger i) : p(d ? FPDF_LoadPage(d, (int)i) : nullptr) {}
  ~Page() { if (p) FPDF_ClosePage(p); }
  Page(const Page &) = delete;
};

// Looping bookmarks in a crafted file are visited once: 5000 entries, 16 levels at most.
void outlineWalk(FPDF_DOCUMENT doc, FPDF_BOOKMARK first, int level, std::vector<unichar>& out,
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
    for (char c : head) out.push_back(static_cast<unichar>(c));
    unsigned long n = FPDFBookmark_GetTitle(b, nullptr, 0);  // bytes, UTF-16LE with a terminating NUL
    if (n > 2) {
      std::vector<unsigned short> title(n / 2);
      FPDFBookmark_GetTitle(b, title.data(), n);
      for (size_t i = 0; i + 1 < title.size(); i++) {
        unichar c = title[i];
        out.push_back(c == '\t' || c == '\n' || c == '\r' ? ' ' : c);
      }
    }
    out.push_back('\n');
    outlineWalk(doc, FPDFBookmark_GetFirstChild(doc, b), level + 1, out, seen);
  }
}

// A widget string (name, value, option label), read through the two-call buffer
// convention PDFium uses: an empty string comes back as 2 bytes ("\0\0").
template <typename Fn>
NSString *widgetString(Fn fn) {
  unsigned long n = fn(nullptr, 0);
  if (n <= 2) return @"";
  std::vector<unsigned short> buf(n / 2);
  fn(buf.data(), n);
  return [NSString stringWithCharacters:buf.data() length:(n / 2) - 1];
}

// NUL-terminated UTF-16LE for the FPDF_WIDESTRING form setters.
std::vector<unsigned short> utf16z(NSString *s) {
  std::vector<unsigned short> out(s.length + 1, 0);
  [s getCharacters:out.data() range:NSMakeRange(0, s.length)];
  return out;
}

bool isButton(int type) {
  return type == FPDF_FORMFIELD_CHECKBOX || type == FPDF_FORMFIELD_RADIOBUTTON || type == FPDF_FORMFIELD_PUSHBUTTON;
}

// Normalized 0..1 rect (y from the top) of a widget annotation on its page.
NSArray *widgetBox(FPDF_PAGE page, FPDF_ANNOTATION annot, int index) {
  FS_RECTF r{};
  if (!FPDFAnnot_GetRect(annot, &r)) return nil;
  float w = FPDF_GetPageWidthF(page), h = FPDF_GetPageHeightF(page);
  if (w <= 0 || h <= 0) return nil;
  float left = std::min(r.left, r.right) / w, right = std::max(r.left, r.right) / w;
  float top = 1 - std::max(r.top, r.bottom) / h, bottom = 1 - std::min(r.top, r.bottom) / h;
  return @[ @(index), @(left), @(top), @(right), @(bottom) ];
}

}  // namespace

@implementation PdfiumDocument {
  FPDF_DOCUMENT _doc;
  FPDF_FILEACCESS _access;
  FPDF_FORMFILLINFO _formInfo;
  FPDF_FORMHANDLE _form;
  PdfReadBlock _read;
}

- (instancetype)initEmpty {
  return [super init];
}

// Called with the lock held.
- (nullable PdfiumDocument *)finishOpen {
  if (!_doc) {
    gLastError = FPDF_GetLastError();
    return nil;
  }
  gLastError = 0;
  // Form and signature fields are drawn only through a form environment.
  _formInfo.version = 1;
  _form = FPDFDOC_InitFormFillEnvironment(_doc, &_formInfo);
  if (_form) FPDF_SetFormFieldHighlightAlpha(_form, 0);
  return self;
}

+ (PdfiumDocument *)openPath:(NSString *)path password:(NSString *)password {
  initLibrary();
  Guard g(gLock);
  PdfiumDocument *d = [[PdfiumDocument alloc] initEmpty];
  d->_doc = FPDF_LoadDocument(path.fileSystemRepresentation, password.UTF8String);
  return [d finishOpen];
}

+ (PdfiumDocument *)openLength:(uint64_t)length password:(NSString *)password read:(PdfReadBlock)read {
  initLibrary();
  Guard g(gLock);
  PdfiumDocument *d = [[PdfiumDocument alloc] initEmpty];
  d->_read = [read copy];
  d->_access.m_FileLen = (unsigned long)length;
  d->_access.m_GetBlock = getBlock;
  d->_access.m_Param = (__bridge void *)d->_read;
  d->_doc = FPDF_LoadCustomDocument(&d->_access, password.UTF8String);
  return [d finishOpen];
}

+ (int)lastError {
  Guard g(gLock);
  return (int)gLastError;
}

+ (NSInteger)mergeInputs:(NSArray<NSDictionary<NSString *, id> *> *)inputs toPath:(NSString *)output {
  initLibrary();
  Guard g(gLock);
  FPDF_DOCUMENT dest = FPDF_CreateNewDocument();
  if (!dest) return -1;
  int at = 0;  // next insert position in dest
  for (NSDictionary *in in inputs) {
    NSString *path = in[@"path"];
    NSString *pw = in[@"password"];
    FPDF_DOCUMENT src = path ? FPDF_LoadDocument(path.fileSystemRepresentation, pw.UTF8String) : nullptr;
    if (!src) { FPDF_CloseDocument(dest); return -1; }
    int n = FPDF_GetPageCount(src);
    NSArray<NSNumber *> *pages = in[@"pages"];
    BOOL ok;
    if (pages) {
      std::vector<int> idx;
      idx.reserve(pages.count);
      for (NSNumber *p in pages) {
        int v = p.intValue;
        if (v < 0 || v >= n) { FPDF_CloseDocument(src); FPDF_CloseDocument(dest); return -1; }
        idx.push_back(v);
      }
      ok = idx.empty() ? YES : FPDF_ImportPagesByIndex(dest, src, idx.data(), (unsigned long)idx.size(), at);
      at += (int)idx.size();
    } else {
      ok = FPDF_ImportPages(dest, src, nullptr, at);  // null range: all pages
      at += n;
    }
    FPDF_CloseDocument(src);
    if (!ok) { FPDF_CloseDocument(dest); return -1; }
  }
  FILE *f = fopen(output.fileSystemRepresentation, "wb");
  if (!f) { FPDF_CloseDocument(dest); return -1; }
  FileWriter w{};
  w.version = 1;
  w.WriteBlock = writeBlock;
  w.f = f;
  bool saved = FPDF_SaveAsCopy(dest, &w, 0);  // full save, not incremental
  int count = FPDF_GetPageCount(dest);
  FPDF_CloseDocument(dest);
  return (fclose(f) == 0) && saved ? count : -1;
}

- (void)close {
  Guard g(gLock);
  if (_form) FPDFDOC_ExitFormFillEnvironment(_form);
  if (_doc) FPDF_CloseDocument(_doc);
  _form = nullptr;
  _doc = nullptr;
  _read = nil;
}

- (void)dealloc {
  [self close];
}

- (NSInteger)pageCount {
  Guard g(gLock);
  return _doc ? FPDF_GetPageCount(_doc) : 0;
}

- (NSData *)pageSizes {
  Guard g(gLock);
  int n = _doc ? FPDF_GetPageCount(_doc) : 0;
  std::vector<float> v((size_t)n * 2);
  for (int i = 0; i < n; i++) {
    FS_SIZEF s{0, 0};
    FPDF_GetPageSizeByIndexF(_doc, i, &s);
    v[i * 2] = s.width;
    v[i * 2 + 1] = s.height;
  }
  return [NSData dataWithBytes:v.data() length:v.size() * sizeof(float)];
}

- (NSData *)pageSizesFrom:(NSInteger)from count:(NSInteger)count {
  Guard g(gLock);
  int n = _doc ? FPDF_GetPageCount(_doc) : 0;
  NSInteger start = MAX(0, MIN(from, (NSInteger)n));
  NSInteger end = MAX(start, MIN(from + count, (NSInteger)n));
  std::vector<float> v((size_t)(end - start) * 2, 0.f);
  for (NSInteger i = start; i < end; i++) {
    FS_SIZEF s{0, 0};
    if (!FPDF_GetPageSizeByIndexF(_doc, (int)i, &s)) continue;
    v[(i - start) * 2] = s.width;
    v[(i - start) * 2 + 1] = s.height;
  }
  return [NSData dataWithBytes:v.data() length:v.size() * sizeof(float)];
}

- (int)renderPage:(NSInteger)index pixels:(void *)pixels width:(NSInteger)width height:(NSInteger)height stride:(NSInteger)stride x:(NSInteger)x y:(NSInteger)y pageWidth:(NSInteger)pageWidth pageHeight:(NSInteger)pageHeight {
  Guard g(gLock);
  Page page(_doc, index);
  if (!page.p) return 3;
  FPDF_BITMAP bmp = FPDFBitmap_CreateEx((int)width, (int)height, FPDFBitmap_BGRA, pixels, (int)stride);
  if (!bmp) return 1;
  if (_form) FORM_OnAfterLoadPage(page.p, _form);
  FPDFBitmap_FillRect(bmp, 0, 0, (int)width, (int)height, 0xFFFFFFFF);
  FPDF_RenderPageBitmap(bmp, page.p, (int)-x, (int)-y, (int)pageWidth, (int)pageHeight, 0, FPDF_ANNOT);
  if (_form) {
    FPDF_FFLDraw(_form, bmp, page.p, (int)-x, (int)-y, (int)pageWidth, (int)pageHeight, 0, FPDF_ANNOT);
    FORM_OnBeforeClosePage(page.p, _form);
  }
  FPDFBitmap_Destroy(bmp);
  return 0;
}

- (float)imageShare:(NSInteger)index {
  Guard g(gLock);
  Page pg(_doc, index);
  FPDF_PAGE page = pg.p;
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

  return area > 0 ? std::min(best / area, 1.0f) : 0;
}

- (NSString *)pageText:(NSInteger)index {
  Guard g(gLock);
  Page pg(_doc, index);
  FPDF_PAGE page = pg.p;
  if (!page) return nil;
  FPDF_TEXTPAGE text = FPDFText_LoadPage(page);
  std::vector<unichar> chars;
  if (text) {
    int n = FPDFText_CountChars(text);
    chars.reserve(n);
    for (int i = 0; i < n; i++) {
      unsigned int c = FPDFText_GetUnicode(text, i);
      chars.push_back(c > 0xFFFF || c == 0 ? 0xFFFD : static_cast<unichar>(c));
    }
    FPDFText_ClosePage(text);
  }

  return utf16(chars);
}

- (NSData *)pageChars:(NSInteger)index {
  Guard g(gLock);
  Page pg(_doc, index);
  FPDF_PAGE page = pg.p;
  if (!page) return nil;
  FPDF_TEXTPAGE text = FPDFText_LoadPage(page);
  int n = text ? FPDFText_CountChars(text) : 0;
  int w, h;
  pageDeviceSize(page, &w, &h);
  std::vector<float> out(static_cast<size_t>(n) * 6);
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
    float* o = &out[static_cast<size_t>(i) * 6];
    o[0] = static_cast<float>(std::min(x0, x1)) / w;
    o[1] = static_cast<float>(std::min(y0, y1)) / h;
    o[2] = static_cast<float>(std::max(x0, x1)) / w;
    o[3] = static_cast<float>(std::max(y0, y1)) / h;
    o[4] = static_cast<float>(FPDFText_GetFontSize(text, i));
    o[5] = static_cast<float>((FPDFText_IsGenerated(text, i) == 1 ? 1 : 0) |
                              (FPDFText_IsHyphen(text, i) == 1 ? 2 : 0));
  }
  if (text) FPDFText_ClosePage(text);

  return [NSData dataWithBytes:out.data() length:out.size() * sizeof(float)];
}

- (NSData *)fileId {
  Guard g(gLock);
  unsigned long n = _doc ? FPDF_GetFileIdentifier(_doc, FILEIDTYPE_PERMANENT, nullptr, 0) : 0;
  if (n <= 1) return [NSData data];
  std::vector<char> buf(n);
  FPDF_GetFileIdentifier(_doc, FILEIDTYPE_PERMANENT, buf.data(), n);
  return [NSData dataWithBytes:buf.data() length:n - 1];
}

- (NSString *)outline {
  Guard g(gLock);
  std::vector<unichar> out;
  std::unordered_set<FPDF_BOOKMARK> seen;
  if (_doc) outlineWalk(_doc, FPDFBookmark_GetFirstChild(_doc, nullptr), 0, out, seen);
  return utf16(out);
}

- (NSString *)pageLinks:(NSInteger)index {
  Guard g(gLock);
  FPDF_DOCUMENT doc = _doc;
  Page pg(_doc, index);
  FPDF_PAGE page = pg.p;
  if (!page) return nil;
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

  return @(out.c_str());
}

- (NSInteger)signatureCount {
  Guard g(gLock);
  return _doc ? FPDF_GetSignatureCount(_doc) : 0;
}

- (NSData *)signatureContents:(NSInteger)index {
  Guard g(gLock);
  FPDF_SIGNATURE sig = _doc ? FPDF_GetSignatureObject(_doc, (int)index) : nullptr;
  if (!sig) return nil;
  unsigned long n = FPDFSignatureObj_GetContents(sig, nullptr, 0);
  NSMutableData *d = [NSMutableData dataWithLength:n];
  if (n) FPDFSignatureObj_GetContents(sig, d.mutableBytes, n);
  return d;
}

- (NSData *)signatureByteRange:(NSInteger)index {
  Guard g(gLock);
  FPDF_SIGNATURE sig = _doc ? FPDF_GetSignatureObject(_doc, (int)index) : nullptr;
  if (!sig) return nil;
  unsigned long n = FPDFSignatureObj_GetByteRange(sig, nullptr, 0);
  NSMutableData *d = [NSMutableData dataWithLength:n * sizeof(int)];
  if (n) FPDFSignatureObj_GetByteRange(sig, (int *)d.mutableBytes, n);
  return d;
}

- (NSString *)signatureField:(NSInteger)index field:(NSInteger)field {
  Guard g(gLock);
  FPDF_SIGNATURE sig = _doc ? FPDF_GetSignatureObject(_doc, (int)index) : nullptr;
  if (!sig) return nil;
  if (field == 3) return [NSString stringWithFormat:@"%u", FPDFSignatureObj_GetDocMDPPermission(sig)];
  if (field == 1) {
    unsigned long n = FPDFSignatureObj_GetReason(sig, nullptr, 0);
    if (n < 4) return @"";
    std::vector<unichar> buf(n / 2);
    FPDFSignatureObj_GetReason(sig, buf.data(), n);
    buf.pop_back();
    return utf16(buf);
  }
  unsigned long n = field == 0 ? FPDFSignatureObj_GetSubFilter(sig, nullptr, 0) : FPDFSignatureObj_GetTime(sig, nullptr, 0);
  if (n < 1) return @"";
  std::vector<char> buf(n + 1);
  if (field == 0) FPDFSignatureObj_GetSubFilter(sig, buf.data(), n);
  else FPDFSignatureObj_GetTime(sig, buf.data(), n);
  return [NSString stringWithCString:buf.data() encoding:NSISOLatin1StringEncoding];
}

- (BOOL)addInk:(NSInteger)index points:(NSData *)points counts:(NSData *)counts argb:(uint32_t)argb width:(float)width {
  Guard g(gLock);
  Page pg(_doc, index);
  FPDF_PAGE page = pg.p;
  if (!page) return NO;
  int w, h;
  pageDeviceSize(page, &w, &h);
  size_t np = points.length / sizeof(float);
  const float *pf = (const float *)points.bytes;
  const int32_t *ci = (const int32_t *)counts.bytes;
  std::vector<float> pts(pf, pf + np);
  std::vector<int32_t> cnt(ci, ci + counts.length / sizeof(int32_t));
  auto toPage = [&](size_t k, float* x, float* y) {
    double px = 0, py = 0;
    FPDF_DeviceToPage(page, 0, 0, w, h, 0, static_cast<int>(pts[k * 2] * w), static_cast<int>(pts[k * 2 + 1] * h),
                      &px, &py);
    *x = static_cast<float>(px);
    *y = static_cast<float>(py);
  };
  size_t k = 0;
  bool ok = true;
  for (int32_t c : cnt) {
    if (c <= 0 || (k + c) * 2 > static_cast<size_t>(np)) {
      ok = false;
      break;
    }
    float x, y;
    toPage(k, &x, &y);
    FPDF_PAGEOBJECT path = FPDFPageObj_CreateNewPath(x, y);
    for (int32_t j = 1; j < c; j++) {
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
    return ok;
}

- (BOOL)saveIncremental:(NSString *)path {
  Guard g(gLock);
  if (!_doc) return NO;
  FILE *f = fopen(path.fileSystemRepresentation, "wb");
  if (!f) return NO;
  FileWriter w{};
  w.version = 1;
  w.WriteBlock = writeBlock;
  w.f = f;
  bool ok = FPDF_SaveAsCopy(_doc, &w, FPDF_INCREMENTAL);
  return (fclose(f) == 0) && ok;
}

// --- AcroForm fields

- (BOOL)hasForm {
  return self.formFields.count > 0;
}

- (NSArray<NSDictionary<NSString *, id> *> *)formFields {
  Guard g(gLock);
  NSMutableArray *out = [NSMutableArray array];
  if (!_doc || !_form) return out;
  NSMutableDictionary<NSString *, NSMutableDictionary *> *byName = [NSMutableDictionary dictionary];
  int pages = FPDF_GetPageCount(_doc);
  for (int i = 0; i < pages; i++) {
    Page pg(_doc, i);
    if (!pg.p) continue;
    FORM_OnAfterLoadPage(pg.p, _form);
    int m = FPDFPage_GetAnnotCount(pg.p);
    for (int j = 0; j < m; j++) {
      FPDF_ANNOTATION a = FPDFPage_GetAnnot(pg.p, j);
      if (!a) continue;
      int type = FPDFAnnot_GetSubtype(a) == FPDF_ANNOT_WIDGET ? FPDFAnnot_GetFormFieldType(_form, a) : -1;
      NSString *name = type < 0 ? @"" : widgetString([&](unsigned short *b, unsigned long n) { return FPDFAnnot_GetFormFieldName(_form, a, b, n); });
      if (type < 0 || type == FPDF_FORMFIELD_PUSHBUTTON || type == FPDF_FORMFIELD_SIGNATURE || name.length == 0) {
        FPDFPage_CloseAnnot(a);
        continue;
      }
      NSMutableDictionary *f = byName[name];
      if (!f) {
        NSString *value = widgetString([&](unsigned short *b, unsigned long n) { return FPDFAnnot_GetFormFieldValue(_form, a, b, n); });
        NSMutableArray *opts = [NSMutableArray array];
        int oc = FPDFAnnot_GetOptionCount(_form, a);
        for (int k = 0; k < oc; k++) [opts addObject:widgetString([&](unsigned short *b, unsigned long n) { return FPDFAnnot_GetOptionLabel(_form, a, k, b, n); })];
        f = [@{@"name": name, @"type": @(type), @"value": value, @"flags": @(FPDFAnnot_GetFormFieldFlags(_form, a)), @"options": opts, @"widgets": [NSMutableArray array]} mutableCopy];
        byName[name] = f;
        [out addObject:f];
      }
      // A radio group's options are its controls' export values.
      if (type == FPDF_FORMFIELD_RADIOBUTTON) {
        NSString *ev = widgetString([&](unsigned short *b, unsigned long n) { return FPDFAnnot_GetFormFieldExportValue(_form, a, b, n); });
        if (ev.length && ![f[@"options"] containsObject:ev]) [f[@"options"] addObject:ev];
      }
      NSArray *box = widgetBox(pg.p, a, i);
      if (box) [f[@"widgets"] addObject:box];
      FPDFPage_CloseAnnot(a);
    }
    FORM_OnBeforeClosePage(pg.p, _form);
  }
  return out;
}

- (NSDictionary<NSString *, id> *)describe:(FPDF_ANNOTATION)a onPage:(FPDF_PAGE)page index:(int)index type:(int)type {
  NSString *name = widgetString([&](unsigned short *b, unsigned long n) { return FPDFAnnot_GetFormFieldName(_form, a, b, n); });
  NSString *value = widgetString([&](unsigned short *b, unsigned long n) { return FPDFAnnot_GetFormFieldValue(_form, a, b, n); });
  NSMutableArray *opts = [NSMutableArray array];
  int oc = FPDFAnnot_GetOptionCount(_form, a);
  for (int k = 0; k < oc; k++) [opts addObject:widgetString([&](unsigned short *b, unsigned long n) { return FPDFAnnot_GetOptionLabel(_form, a, k, b, n); })];
  BOOL checked = isButton(type) && value.length && ![value isEqualToString:@"Off"];
  NSArray *box = widgetBox(page, a, index);
  return @{@"name": name, @"type": @(type), @"value": value, @"flags": @(FPDFAnnot_GetFormFieldFlags(_form, a)), @"options": opts, @"checked": @(checked), @"widget": box ?: (NSArray *)[NSNull null]};
}

- (NSDictionary<NSString *, id> *)formFieldAtPage:(NSInteger)page x:(double)x y:(double)y {
  Guard g(gLock);
  if (!_doc || !_form) return nil;
  Page pg(_doc, (int)page);
  if (!pg.p) return nil;
  FORM_OnAfterLoadPage(pg.p, _form);
  float w = FPDF_GetPageWidthF(pg.p), h = FPDF_GetPageHeightF(pg.p);
  FS_POINTF pt{static_cast<float>(x * w), static_cast<float>((1 - y) * h)};
  FPDF_ANNOTATION a = FPDFAnnot_GetFormFieldAtPoint(_form, pg.p, &pt);
  NSDictionary *out = nil;
  if (a) {
    int type = FPDFAnnot_GetFormFieldType(_form, a);
    if (type >= 0 && type != FPDF_FORMFIELD_SIGNATURE && type != FPDF_FORMFIELD_PUSHBUTTON)
      out = [self describe:a onPage:pg.p index:(int)page type:type];
    FPDFPage_CloseAnnot(a);
  }
  FORM_OnBeforeClosePage(pg.p, _form);
  return out;
}

// Click (toggle/select) a checkbox or radio widget at the point; returns the
// field afterwards, or nil if the point is not on a checkbox or radio.
- (NSDictionary<NSString *, id> *)clickFormFieldAtPage:(NSInteger)page x:(double)x y:(double)y {
  Guard g(gLock);
  if (!_doc || !_form) return nil;
  Page pg(_doc, (int)page);
  if (!pg.p) return nil;
  FORM_OnAfterLoadPage(pg.p, _form);
  float w = FPDF_GetPageWidthF(pg.p), h = FPDF_GetPageHeightF(pg.p);
  FS_POINTF pt{static_cast<float>(x * w), static_cast<float>((1 - y) * h)};
  FPDF_ANNOTATION a = FPDFAnnot_GetFormFieldAtPoint(_form, pg.p, &pt);
  NSDictionary *out = nil;
  if (a) {
    int type = FPDFAnnot_GetFormFieldType(_form, a);
    if (type == FPDF_FORMFIELD_CHECKBOX || type == FPDF_FORMFIELD_RADIOBUTTON) {
      FORM_OnLButtonDown(_form, pg.p, 0, pt.x, pt.y);
      FORM_OnLButtonUp(_form, pg.p, 0, pt.x, pt.y);
      FORM_ForceToKillFocus(_form);
      out = [self describe:a onPage:pg.p index:(int)page type:type];
    }
    FPDFPage_CloseAnnot(a);
  }
  FORM_OnBeforeClosePage(pg.p, _form);
  return out;
}

- (BOOL)setFormField:(NSString *)name value:(NSString *)value {
  Guard g(gLock);
  if (!_doc || !_form) return NO;
  BOOL done = NO;
  int pages = FPDF_GetPageCount(_doc);
  for (int i = 0; i < pages && !done; i++) {
    Page pg(_doc, i);
    if (!pg.p) continue;
    FORM_OnAfterLoadPage(pg.p, _form);
    int m = FPDFPage_GetAnnotCount(pg.p);
    for (int j = 0; j < m; j++) {
      FPDF_ANNOTATION a = FPDFPage_GetAnnot(pg.p, j);
      if (!a) continue;
      BOOL match = FPDFAnnot_GetSubtype(a) == FPDF_ANNOT_WIDGET &&
                   [name isEqualToString:widgetString([&](unsigned short *b, unsigned long n) { return FPDFAnnot_GetFormFieldName(_form, a, b, n); })];
      if (match) {
        if ([self apply:value toAnnot:a onPage:pg.p]) done = YES;
      }
      FPDFPage_CloseAnnot(a);
      // A radio control matches by name but only one holds the chosen value; keep scanning until applied.
      if (done) break;
    }
    FORM_OnBeforeClosePage(pg.p, _form);
  }
  return done;
}

- (BOOL)apply:(NSString *)value toAnnot:(FPDF_ANNOTATION)a onPage:(FPDF_PAGE)page {
  int type = FPDFAnnot_GetFormFieldType(_form, a);
  int flags = FPDFAnnot_GetFormFieldFlags(_form, a);
  auto clickCenter = [&] {
    FS_RECTF r{};
    if (!FPDFAnnot_GetRect(a, &r)) return;
    double cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
    FORM_OnLButtonDown(_form, page, 0, cx, cy);
    FORM_OnLButtonUp(_form, page, 0, cx, cy);
    FORM_ForceToKillFocus(_form);
  };
  switch (type) {
    case FPDF_FORMFIELD_TEXTFIELD: {
      FORM_SetFocusedAnnot(_form, a);
      FORM_SelectAllText(_form, page);
      auto w = utf16z(value);
      FORM_ReplaceSelection(_form, page, w.data());
      FORM_ForceToKillFocus(_form);
      return YES;
    }
    case FPDF_FORMFIELD_COMBOBOX:
    case FPDF_FORMFIELD_LISTBOX: {
      if (type == FPDF_FORMFIELD_COMBOBOX && (flags & FPDF_FORMFLAG_CHOICE_EDIT)) {
        // An editable combo box takes free text, like a text field.
        FORM_SetFocusedAnnot(_form, a);
        FORM_SelectAllText(_form, page);
        auto w = utf16z(value);
        FORM_ReplaceSelection(_form, page, w.data());
        FORM_ForceToKillFocus(_form);
        return YES;
      }
      int oc = FPDFAnnot_GetOptionCount(_form, a), hit = -1;
      for (int k = 0; k < oc; k++) {
        NSString *label = widgetString([&](unsigned short *b, unsigned long n) { return FPDFAnnot_GetOptionLabel(_form, a, k, b, n); });
        if ([label isEqualToString:value]) { hit = k; break; }
      }
      if (hit < 0) return NO;
      for (int k = 0; k < oc; k++) FORM_SetIndexSelected(_form, page, k, k == hit);
      return YES;
    }
    case FPDF_FORMFIELD_CHECKBOX: {
      NSString *cur = widgetString([&](unsigned short *b, unsigned long n) { return FPDFAnnot_GetFormFieldValue(_form, a, b, n); });
      BOOL isOn = cur.length && ![cur isEqualToString:@"Off"];
      NSString *v = value.lowercaseString;
      BOOL want = !([v isEqualToString:@""] || [v isEqualToString:@"false"] || [v isEqualToString:@"off"] || [v isEqualToString:@"0"] || [v isEqualToString:@"no"]);
      if (want != isOn) clickCenter();
      return YES;
    }
    case FPDF_FORMFIELD_RADIOBUTTON: {
      NSString *ev = widgetString([&](unsigned short *b, unsigned long n) { return FPDFAnnot_GetFormFieldExportValue(_form, a, b, n); });
      if (![ev isEqualToString:value]) return NO;  // not this control; keep scanning
      clickCenter();
      return YES;
    }
    default:
      return NO;
  }
}
@end
