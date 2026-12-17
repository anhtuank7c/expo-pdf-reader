package expo.modules.pdfreader

import android.graphics.Bitmap

/** Thin JNI layer over PDFium (android/src/main/cpp/pdfreader.cpp). */
internal object Pdfium {
  init {
    // Our PDFium, named apart from any other library's libpdfium.so (fetch-pdfium.mjs).
    System.loadLibrary("pdfepr")
    System.loadLibrary("expopdfreader")
  }

  /** Document handle, or 0 on failure ([lastError] tells why). Never test its sign. */
  @JvmStatic external fun openPath(path: String, password: String?): Long
  @JvmStatic external fun openSource(source: RangeSource, length: Long, password: String?): Long
  @JvmStatic external fun lastError(): Int
  @JvmStatic external fun close(handle: Long)
  @JvmStatic external fun pageCount(handle: Long): Int
  /** [w0, h0, w1, h1, …] in points. */
  @JvmStatic external fun pageSizes(handle: Long): FloatArray
  /** Pages [from, from + count): [w, h, …] in points; 0, 0 for a page that could not be read. */
  @JvmStatic external fun pageSizesRange(handle: Long, from: Int, count: Int): FloatArray
  /** 0 on success. */
  @JvmStatic external fun renderTile(
    handle: Long, index: Int, bitmap: Bitmap,
    x: Int, y: Int, pageWidth: Int, pageHeight: Int, flags: Int
  ): Int

  /** The part of the page its largest image covers (0..1). */
  @JvmStatic external fun imageShare(handle: Long, index: Int): Float
  /** Text of a page: string index i is PDFium character i. */
  @JvmStatic external fun pageText(handle: Long, index: Int): String?
  /** Per character: left, top, right, bottom (0..1 of the displayed page), font size, flags (1 generated, 2 hyphen). */
  @JvmStatic external fun pageChars(handle: Long, index: Int): FloatArray?
  /** Permanent file identifier (empty if the file has none). */
  @JvmStatic external fun fileId(handle: Long): ByteArray
  /** The outline (table of contents): lines of level \t page (-1: nowhere) \t title, depth first. */
  @JvmStatic external fun outline(handle: Long): String?
  /** Link annotations: lines of kind \t left \t top \t right \t bottom \t value (see pdfreader.cpp). */
  @JvmStatic external fun pageLinks(handle: Long, index: Int): String?

  @JvmStatic external fun signatureCount(handle: Long): Int
  @JvmStatic external fun signatureContents(handle: Long, index: Int): ByteArray?
  @JvmStatic external fun signatureByteRange(handle: Long, index: Int): IntArray?
  /** field: 0 SubFilter, 1 Reason, 2 M (time), 3 DocMDP permission. */
  @JvmStatic external fun signatureField(handle: Long, index: Int, field: Int): String?

  /** Strokes into the page content (normalized points, points per stroke, width as a fraction of the page width). */
  @JvmStatic external fun addInk(handle: Long, index: Int, points: FloatArray, counts: IntArray, argb: Int, width: Float): Boolean
  /** Incremental save: original bytes kept, changes appended. */
  @JvmStatic external fun saveIncremental(handle: Long, path: String): Boolean

  /**
   * Merge the PDFs at `paths` into one new file at `output`, in order. `passwords[k]`
   * opens a protected input (null for none); `pages[k]` is null to take every page, or
   * the 0-based indices to take in order. Returns the page count written, or -1.
   */
  @JvmStatic external fun mergePdfs(paths: Array<String>, passwords: Array<String?>, pages: Array<IntArray?>, output: String): Int

  // --- AcroForm fields. See android/src/main/cpp/pdfreader.cpp for the line format.
  /** Every fillable field, one per line (empty when there is no form). */
  @JvmStatic external fun formFields(handle: Long): String?
  /** The field whose widget is at (x, y) normalized on the page, or null. */
  @JvmStatic external fun formFieldAt(handle: Long, index: Int, x: Float, y: Float): String?
  /** Toggle a checkbox / select a radio at the point; returns the field afterwards, or null. */
  @JvmStatic external fun clickFormField(handle: Long, index: Int, x: Float, y: Float): String?
  /** Set a field by fully qualified name; true if applied. Does not save. */
  @JvmStatic external fun setFormField(handle: Long, name: String, value: String): Boolean
}
