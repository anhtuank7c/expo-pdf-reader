package expo.modules.pdfreader

import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.util.BitSet
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The bytes of a sealed book for PDFium: plain offsets become chunk indexes,
 * missing chunks are fetched from the server in batches (signed requests),
 * and every sealed chunk is kept on disk exactly as it arrived.
 *
 * The disk cache is therefore encrypted for free: a copy of the cache folder
 * is AES-256-GCM ciphertext, and the content key exists only in memory, after
 * the Keystore unwrapped it from the license.
 */
class SealedRangeSource(
  private val client: SecureClient,
  private val license: JSONObject,
  private val cacheDir: File,
  /** Chunks fetched per request when one is missing (the server allows 8). */
  private val batch: Int = 4,
) : RangeSource() {
  private val bookId = BookId.check(license.getString("bookId"))
  private val licenseId = license.getString("licenseId")
  private val chunkSize = license.getInt("chunkSize")
  private val sealedSize = license.getInt("sealedChunkSize")
  private val chunkCount = license.getInt("chunkCount")
  override val length = license.getLong("fileSize")
  private val noncePrefix = Base64.decode(license.getString("noncePrefix"), Base64.DEFAULT)
  /** In memory only; also encrypts this book's thumbnails (ThumbnailStore). */
  internal val key: javax.crypto.SecretKey =
    if (license.optString("keyDelivery") == "keystore-import") {
      // Into the Keystore: decrypting a chunk is a Keystore operation, the
      // key itself never reaches the app's memory.
      DeviceKeys.importBookKey(bookId, license.getString("secureKey"))
    } else {
      SecretKeySpec(DeviceKeys.unwrap(Base64.decode(license.getString("wrappedKey"), Base64.DEFAULT)), "AES")
    }
  val keyInKeystore = key !is SecretKeySpec

  private val dir = File(cacheDir, "expo-pdf-reader/books").apply { mkdirs() }
  private val sealedFile = RandomAccessFile(File(dir, "$bookId.sealed"), "rw")
  private val presentFile = File(dir, "$bookId.present")
  private val present: BitSet = if (presentFile.exists()) BitSet.valueOf(presentFile.readBytes()) else BitSet(chunkCount)
  private val plain = object : LinkedHashMap<Int, ByteArray>(16, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Int, ByteArray>) = size > 16
  }

  /** The server said this device may no longer read the book: wipe it on close. */
  @Volatile var revoked = false

  val networkChunks = AtomicLong()
  val diskChunks = AtomicLong()
  val cachedChunksAtOpen = present.cardinality()

  private fun lastSealedSize() = (length - (chunkCount - 1).toLong() * chunkSize).toInt() + (sealedSize - chunkSize)
  private fun sealedLength(i: Int) = if (i == chunkCount - 1) lastSealedSize() else sealedSize

  private fun decrypt(i: Int, sealed: ByteArray): ByteArray {
    val nonce = ByteArray(12)
    System.arraycopy(noncePrefix, 0, nonce, 0, 4)
    ByteBuffer.wrap(nonce, 4, 8).putLong(i.toLong())
    return Cipher.getInstance("AES/GCM/NoPadding").run {
      init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, nonce))
      updateAAD("$bookId:$i".toByteArray())
      doFinal(sealed) // throws if the chunk was modified or moved
    }
  }

  /** Fetches `from` and the missing chunks right after it, up to [batch]. */
  private fun fetch(from: Int) {
    var count = 1
    while (count < batch && from + count < chunkCount && !present.get(from + count)) count++
    val sealed = try {
      client.sealedChunks(bookId, licenseId, from, count)
    } catch (e: SecureClient.HttpError) {
      if (e.status == 403) revoked = true
      throw e
    }
    requests.incrementAndGet()
    bytesRead.addAndGet(sealed.size.toLong())
    synchronized(sealedFile) {
      sealedFile.seek(from.toLong() * sealedSize)
      sealedFile.write(sealed)
      for (i in from until from + count) present.set(i)
    }
    networkChunks.addAndGet(count.toLong())
  }

  private fun chunk(i: Int): ByteArray {
    synchronized(plain) { plain[i] }?.let { return it }
    if (!present.get(i)) fetch(i) else diskChunks.incrementAndGet()
    val sealed = ByteArray(sealedLength(i))
    synchronized(sealedFile) {
      sealedFile.seek(i.toLong() * sealedSize)
      sealedFile.readFully(sealed)
    }
    val bytes = decrypt(i, sealed)
    synchronized(plain) { plain[i] = bytes }
    return bytes
  }

  override fun read(position: Long, dst: ByteBuffer): Int {
    var pos = position
    var total = 0
    while (dst.hasRemaining() && pos < length) {
      val index = (pos / chunkSize).toInt()
      val data = chunk(index)
      val offset = (pos - index.toLong() * chunkSize).toInt()
      val n = minOf(dst.remaining(), data.size - offset)
      dst.put(data, offset, n)
      pos += n
      total += n
    }
    return total
  }

  override fun close() {
    synchronized(sealedFile) {
      presentFile.writeBytes(present.toByteArray())
      sealedFile.close()
    }
    // Not if a newer license took its place: the book and its key are in use.
    if (revoked && !client.replaced(bookId, licenseId)) {
      clearBook(cacheDir, bookId)
      client.forgetLicense(bookId)
    }
  }

  companion object {
    /** Removes one book's cached chunks and thumbnails (access ended). */
    fun clearBook(cacheDir: File, bookId: String) {
      // Never a path: "../" here would delete outside the cache.
      if (!BookId.isValid(bookId)) return
      File(cacheDir, "expo-pdf-reader/books/$bookId.sealed").delete()
      File(cacheDir, "expo-pdf-reader/books/$bookId.present").delete()
      File(cacheDir, "expo-pdf-reader/thumbs/$bookId").deleteRecursively()
      DeviceKeys.deleteBookKey(bookId)
    }

    /** Removes the cached chunks of every book. */
    fun clearCache(cacheDir: File) {
      File(cacheDir, "expo-pdf-reader/books").deleteRecursively()
      ThumbnailStore.clear(cacheDir)
    }
  }
}
