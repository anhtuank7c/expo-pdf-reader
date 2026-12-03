package expo.modules.pdfreader

import java.io.File

/**
 * An open document: the PDFium handle, its byte source and the page sizes.
 * Opened and closed on the render thread only (PDFium is single-threaded).
 */
class ReaderDocument private constructor(
  val handle: Long,
  val source: RangeSource?,
  /** [w0, h0, w1, h1, …] in points. */
  val sizes: FloatArray,
  val thumbs: ThumbnailStore,
  /** From a signed license: drawn on every page (empty: none). */
  val watermark: String = "",
  /** From a signed license: kind, rentalEndsAt, canPrint, canCopy. */
  val rights: Map<String, Any?> = emptyMap(),
  /** The license this copy is read under: its invisible mark is drawn over the reader. */
  val licenseId: String? = null,
  /**
   * Who this document is to the annotation store: book:<id> for a book of
   * the server, pdf:<permanent file id> for a file (signed and annotated
   * copies keep it), file:<hash of the uri> when the file has no id.
   */
  val docKey: String = "",
  /** The local file, when the document is one (signing writes from it). */
  val path: String? = null,
) {
  /** Digital signatures in the document (set when it opens). */
  @Volatile var signatureCount = 0

  /** Bytes of the document (to check its signatures). */
  fun read(position: Long, length: Int): ByteArray {
    val buf = java.nio.ByteBuffer.allocate(length)
    val r = source
    if (r != null) {
      while (buf.hasRemaining()) {
        val n = r.readAt(position + buf.position(), buf)
        if (n <= 0) break
      }
    } else {
      java.io.RandomAccessFile(path!!, "r").use { f ->
        f.seek(position)
        f.readFully(buf.array(), 0, length)
        buf.position(length)
      }
    }
    return buf.array().copyOf(buf.position())
  }

  val length: Long get() = source?.length ?: File(path!!).length()
  val mark: ForensicMark? by lazy { licenseId?.takeIf { it.isNotEmpty() }?.let { ForensicMark(it) } }
  val pageCount get() = sizes.size / 2
  fun aspect(index: Int) = sizes[index * 2 + 1] / sizes[index * 2]

  fun close() {
    Pdfium.close(handle)
    source?.close()
  }

  /**
   * The same document opened again on the same source (cached chunks stay).
   * PDFium may keep a part it failed to read as broken; a fresh handle reads
   * it again. Null if that fails too.
   */
  fun reopened(): ReaderDocument? {
    val r = source ?: return null
    r.lastError = null
    val h = Pdfium.openSource(r, r.length, null)
    if (h == 0L) return null
    Pdfium.close(handle)
    return ReaderDocument(h, r, sizes, thumbs, watermark, rights, licenseId, docKey, path).also { it.signatureCount = signatureCount }
  }

  companion object {
    /** The secure client of the last `secureLogin`, shared by every reader view. */
    @Volatile var client: SecureClient? = null

    /**
     * `source`: `{ bookId }` for a sealed book of the secure server (after
     * secureLogin), or `{ uri }` for a file path or an http(s) URL with ranges.
     */
    fun open(source: Map<String, Any?>, cacheDir: File): ReaderDocument {
      val bookId = (source["bookId"] as? String)?.let(BookId::check)
      val uri = source["uri"] as? String
      var license: org.json.JSONObject? = null
      val range: RangeSource? = when {
        bookId != null -> {
          val c = client ?: throw IllegalStateException("Call secureLogin before opening a sealed book")
          license = try {
            c.license(bookId)
          } catch (e: SecureClient.HttpError) {
            // Access ended (revoked, rental over, book removed): nothing of
            // the book stays on the phone.
            if (e.status == 403 || e.status == 404) {
              SealedRangeSource.clearBook(cacheDir, bookId)
              c.forgetLicense(bookId)
            }
            throw e
          }
          SealedRangeSource(c, license, cacheDir)
        }
        uri != null && uri.startsWith("http") -> HttpRangeSource(uri)
        uri != null -> null
        else -> throw IllegalArgumentException("source needs a bookId or a uri")
      }
      val handle = if (range != null) Pdfium.openSource(range, range.length, null)
        else Pdfium.openPath(uri!!.removePrefix("file://"), null)
      if (handle == 0L) {
        range?.close()
        throw IllegalStateException("PDFium could not open the document (error ${Pdfium.lastError()})")
      }
      val thumbs = if (range is SealedRangeSource) ThumbnailStore(cacheDir, bookId!!, range.key)
        else ThumbnailStore(cacheDir, SecureClient.sha256Hex(uri!!.toByteArray()).take(16), null)
      val rights = license?.optJSONObject("rights")?.let { r ->
        mapOf(
          "kind" to r.optString("kind"),
          "rentalEndsAt" to r.optLong("rentalEndsAt"),
          "canPrint" to r.optBoolean("canPrint"),
          "canCopy" to r.optBoolean("canCopy"),
          "allowScreenshots" to r.optBoolean("allowScreenshots", true),
          "allowCover" to r.optBoolean("allowCover", false),
          "allowAI" to r.optBoolean("allowAI", false),
          "licenseExpiresAt" to license.optLong("expiresAt"),
        )
      } ?: emptyMap()
      val fileId = Pdfium.fileId(handle)
      val docKey = when {
        bookId != null -> "book:$bookId"
        fileId.isNotEmpty() -> "pdf:" + fileId.joinToString("") { "%02x".format(it.toInt() and 0xFF) }
        else -> "file:" + SecureClient.sha256Hex(uri!!.toByteArray()).take(32)
      }
      val path = uri?.takeIf { !it.startsWith("http") }?.removePrefix("file://")
      return ReaderDocument(handle, range, Pdfium.pageSizes(handle), thumbs, license?.optString("watermark") ?: "", rights, license?.optString("licenseId"), docKey, path)
    }
  }
}
