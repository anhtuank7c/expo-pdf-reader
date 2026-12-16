package expo.modules.pdfreader

import java.io.File

/** Thrown when PDFium rejects a document for want of a password (or a wrong one). */
class PdfPasswordException(message: String) : Exception(message)

/**
 * An open document: the PDFium handle, its byte source and the page sizes.
 * Opened and closed on the render thread only (PDFium is single-threaded).
 */
class ReaderDocument private constructor(
  val handle: Long,
  val source: RangeSource?,
  /**
   * [w0, h0, w1, h1, …] in points. For a ranged source only the pages in
   * `known` are real: the others take the size of the first page until
   * [resolveSizes] reads theirs (see [open]).
   */
  val sizes: FloatArray,
  /** The pages whose size in `sizes` was read from the document. */
  private val known: java.util.BitSet,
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
  /** The local file, when the document is one, or a cached remote copy (signing writes from it). */
  val path: String? = null,
  /** True when a cached copy was served because the server could not be reached. */
  val isStale: Boolean = false,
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
  fun aspect(index: Int) = synchronized(sizes) { sizes[index * 2 + 1] / sizes[index * 2] }

  /** Every page's size is real (always for local files). */
  @Volatile var allSizesKnown: Boolean = known.cardinality() == pageCount
    private set

  fun sizeKnown(index: Int) = allSizesKnown || synchronized(sizes) { known[index] }

  /**
   * Reads the real sizes of the pages in [from, to] that only have the
   * estimate (render thread: PDFium). True if a page turned out to have
   * another size than the one laid out. A page whose bytes could not be
   * read keeps its estimate and is asked again next time.
   */
  fun resolveSizes(from: Int, to: Int): Boolean {
    if (allSizesKnown) return false
    val a = maxOf(0, from)
    val b = minOf(pageCount - 1, to)
    var first = -1
    var last = -1
    synchronized(sizes) {
      for (i in a..b) if (!known[i]) {
        if (first < 0) first = i
        last = i
      }
    }
    if (first < 0) return false
    val got = Pdfium.pageSizesRange(handle, first, last - first + 1)
    var changed = false
    synchronized(sizes) {
      for (i in first..last) {
        if (known[i]) continue
        val w = got[(i - first) * 2]
        val h = got[(i - first) * 2 + 1]
        if (w <= 0f || h <= 0f) continue
        if (kotlin.math.abs(w - sizes[i * 2]) > 0.5f || kotlin.math.abs(h - sizes[i * 2 + 1]) > 0.5f) changed = true
        sizes[i * 2] = w
        sizes[i * 2 + 1] = h
        known.set(i)
      }
      allSizesKnown = known.cardinality() == pageCount
    }
    return changed
  }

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
    return ReaderDocument(h, r, sizes, known, thumbs, watermark, rights, licenseId, docKey, path, isStale).also { it.signatureCount = signatureCount }
  }

  companion object {
    /** The secure client of the last `secureLogin`, shared by every reader view. */
    @Volatile var client: SecureClient? = null

    /**
     * `source`: `{ bookId }` for a sealed book of the secure server (after
     * secureLogin), or `{ uri }` for a file path, an http(s) URL with ranges,
     * or a `content://` document (needs `resolver`).
     */
    fun open(source: Map<String, Any?>, cacheDir: File, resolver: android.content.ContentResolver? = null): ReaderDocument {
      val bookId = (source["bookId"] as? String)?.let(BookId::check)
      val uri = source["uri"] as? String
      val base64 = source["base64"] as? String
      @Suppress("UNCHECKED_CAST")
      val headers = (source["headers"] as? Map<String, String>) ?: emptyMap()
      val cache = (source["cache"] as? String)?.takeIf { it == "session" || it == "persistent" }
      var cachedPath: String? = null
      var isStale = false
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
        uri != null && uri.startsWith("http") -> {
          if (cache != null) {
            val maxAge = (source["maxAgeMs"] as? Number)?.toDouble()
            val r = PdfCache.of(cacheDir).ensure(uri, headers, cache, maxAge, source["cacheKey"] as? String)
            cachedPath = r.path
            isStale = r.isStale
            null
          } else {
            HttpRangeSource(uri, headers)
          }
        }
        uri != null && uri.startsWith("content://") -> {
          val r = resolver ?: throw IllegalStateException("No ContentResolver for a content:// source")
          ContentRangeSource(r, android.net.Uri.parse(uri))
        }
        uri != null -> null
        base64 != null -> {
          val bytes = try {
            android.util.Base64.decode(base64, android.util.Base64.DEFAULT)
          } catch (e: IllegalArgumentException) {
            throw IllegalArgumentException("source base64 is not valid base64")
          }
          if (bytes.isEmpty()) throw IllegalArgumentException("source base64 is empty")
          DataRangeSource(bytes)
        }
        else -> throw IllegalArgumentException("source needs a bookId, a uri, or base64")
      }
      val password = source["password"] as? String
      // A ranged source opens from its bytes; a local file or a cached remote
      // copy opens from its path.
      val localPath = cachedPath ?: uri?.removePrefix("file://")
      val handle = if (range != null) Pdfium.openSource(range, range.length, password)
        else Pdfium.openPath(localPath!!, password)
      if (handle == 0L) {
        range?.close()
        val err = Pdfium.lastError()
        // 4 is FPDF_ERR_PASSWORD: the file is encrypted and the password was wrong or missing.
        if (err == 4) throw PdfPasswordException("This PDF needs a password")
        throw IllegalStateException("PDFium could not open the document (error $err)")
      }
      val thumbs = when (range) {
        is SealedRangeSource -> ThumbnailStore(cacheDir, bookId!!, range.key)
        is DataRangeSource -> ThumbnailStore(cacheDir, range.contentKey.take(16), null)
        else -> ThumbnailStore(cacheDir, SecureClient.sha256Hex(uri!!.toByteArray()).take(16), null)
      }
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
        range is DataRangeSource -> "data:" + range.contentKey.take(32)
        else -> "file:" + SecureClient.sha256Hex(uri!!.toByteArray()).take(32)
      }
      val path = cachedPath ?: uri?.takeIf { !it.startsWith("http") && !it.startsWith("content://") }?.removePrefix("file://")
      // A file: every size now (a few ms for 1,000 pages). Over ranges, each
      // page's size is in that page's dictionary, and in many PDFs these sit
      // between the pages' images: reading them all would fetch one range per
      // page (half of a 529 MB scan). So only the first page's now; the
      // others take its size until the reader comes near them.
      val sizes: FloatArray
      val known = java.util.BitSet()
      if (range == null) {
        sizes = Pdfium.pageSizes(handle)
        known.set(0, sizes.size / 2)
      } else {
        val n = Pdfium.pageCount(handle)
        val first = if (n > 0) Pdfium.pageSizesRange(handle, 0, 1) else FloatArray(0)
        val w = first.getOrNull(0)?.takeIf { it > 0f } ?: 612f
        val h = first.getOrNull(1)?.takeIf { it > 0f } ?: 792f
        sizes = FloatArray(n * 2) { if (it % 2 == 0) w else h }
        if (n > 0 && (first.getOrNull(0) ?: 0f) > 0f) known.set(0)
      }
      return ReaderDocument(handle, range, sizes, known, thumbs, license?.optString("watermark") ?: "", rights, license?.optString("licenseId"), docKey, path, isStale)
    }
  }
}
