package expo.modules.pdfreader

import android.content.ContentResolver
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.FileInputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicLong

/**
 * Random access to the bytes of a document. PDFium calls [readAt] (on the
 * thread that called into it) for every block it needs.
 */
abstract class RangeSource {
  abstract val length: Long
  val bytesRead = AtomicLong()
  val requests = AtomicLong()

  /**
   * The last read that failed (network down, server error, quota), cleared by
   * the renderer before each render. PDFium only sees a short read and draws
   * nothing, so this is how a failed page is told apart from an empty one.
   */
  @Volatile var lastError: Throwable? = null

  /**
   * Called by PDFium (pdfreader.cpp, by name): fills `dst` from `position`
   * and returns the number of bytes written, recording any failure.
   */
  fun readAt(position: Long, dst: ByteBuffer): Int = try {
    read(position, dst)
  } catch (t: Throwable) {
    lastError = t
    0
  }

  protected abstract fun read(position: Long, dst: ByteBuffer): Int
  open fun close() {}
}

/** A whole document held in memory (a PDF the app generated, passed as base64). */
class DataRangeSource(private val bytes: ByteArray) : RangeSource() {
  override val length = bytes.size.toLong()

  /**
   * SHA-256 (hex) of the bytes: a stable id for the thumbnail cache and the
   * annotation key, so the same document reopens to the same place.
   */
  val contentKey: String = SecureClient.sha256Hex(bytes)

  override fun read(position: Long, dst: ByteBuffer): Int {
    val start = position.toInt()
    if (start < 0 || start >= bytes.size) return 0
    val n = minOf(dst.remaining(), bytes.size - start)
    dst.put(bytes, start, n)
    requests.incrementAndGet()
    bytesRead.addAndGet(n.toLong())
    return n
  }
}

class FileRangeSource(file: File) : RangeSource() {
  private val raf = RandomAccessFile(file, "r")
  override val length = raf.length()

  override fun read(position: Long, dst: ByteBuffer): Int {
    val channel = raf.channel
    var pos = position
    var total = 0
    while (dst.hasRemaining()) {
      val n = channel.read(dst, pos)
      if (n <= 0) break
      pos += n
      total += n
    }
    requests.incrementAndGet()
    bytesRead.addAndGet(total.toLong())
    return total
  }

  override fun close() = raf.close()
}

/**
 * A `content://` document (from the Storage Access Framework, "Open with…" or a
 * share), read by ranges through its file descriptor. The provider must give a
 * seekable descriptor, as document providers backed by a file do.
 */
class ContentRangeSource(resolver: ContentResolver, uri: Uri) : RangeSource() {
  private val pfd: ParcelFileDescriptor =
    resolver.openFileDescriptor(uri, "r") ?: throw IllegalArgumentException("Cannot open content source: $uri")
  private val input = FileInputStream(pfd.fileDescriptor)
  private val channel = input.channel
  override val length = pfd.statSize.takeIf { it >= 0 } ?: channel.size()

  override fun read(position: Long, dst: ByteBuffer): Int {
    var pos = position
    var total = 0
    while (dst.hasRemaining()) {
      val n = channel.read(dst, pos)
      if (n <= 0) break
      pos += n
      total += n
    }
    requests.incrementAndGet()
    bytesRead.addAndGet(total.toLong())
    return total
  }

  override fun close() {
    try {
      channel.close()
    } finally {
      try {
        input.close()
      } finally {
        pfd.close()
      }
    }
  }
}

/**
 * HTTP ranges, in aligned chunks kept in memory (LRU). Spike version: the
 * real one stores chunks encrypted on disk and signs every request.
 */
class HttpRangeSource(
  private val url: String,
  private val headers: Map<String, String> = emptyMap(),
  private val chunkSize: Int = 256 * 1024,
  maxChunks: Int = 64,
) : RangeSource() {
  override val length: Long
  private val chunks = object : LinkedHashMap<Long, ByteArray>(16, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Long, ByteArray>) = size > maxChunks
  }

  init {
    val c = open()
    c.setRequestProperty("Range", "bytes=0-0")
    c.connect()
    val range = c.getHeaderField("Content-Range") // bytes 0-0/12345
      ?: throw IllegalStateException("Server does not support ranges (HTTP ${c.responseCode})")
    length = range.substringAfter('/').toLong()
    c.inputStream.use { it.readBytes() }
    c.disconnect()
  }

  private fun open(): HttpURLConnection =
    (URL(url).openConnection() as HttpURLConnection).apply {
      connectTimeout = 15_000
      readTimeout = 30_000
      headers.forEach { (k, v) -> setRequestProperty(k, v) }
    }

  private fun chunk(index: Long): ByteArray = synchronized(chunks) { chunks[index] } ?: run {
    val start = index * chunkSize
    val end = minOf(start + chunkSize, length) - 1
    val c = open()
    c.setRequestProperty("Range", "bytes=$start-$end")
    val status = c.responseCode
    val bytes = c.inputStream.use { it.readBytes() }
    c.disconnect()
    // Exactly the range asked for: a short or empty answer would leave read()
    // asking again forever, with PDFium's lock held.
    if (status != 206 || bytes.size.toLong() != end - start + 1) {
      throw java.io.IOException("Bad range answer: HTTP $status, ${bytes.size} bytes for $start-$end")
    }
    requests.incrementAndGet()
    bytesRead.addAndGet(bytes.size.toLong())
    synchronized(chunks) { chunks[index] = bytes }
    bytes
  }

  override fun read(position: Long, dst: ByteBuffer): Int {
    var pos = position
    var total = 0
    while (dst.hasRemaining() && pos < length) {
      val index = pos / chunkSize
      val data = chunk(index)
      val offset = (pos - index * chunkSize).toInt()
      val n = minOf(dst.remaining(), data.size - offset)
      if (n <= 0) throw java.io.IOException("No data at $pos")
      dst.put(data, offset, n)
      pos += n
      total += n
    }
    return total
  }
}
