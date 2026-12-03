package expo.modules.pdfreader

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Small JPEG of every page rendered once, kept on disk, so that flinging
 * back over pages already seen shows them at once instead of a blank page.
 *
 * For a sealed book the thumbnails are encrypted with the book's content key
 * (AES-256-GCM, random nonce, page in the additional data): the disk never
 * holds a readable image of the book.
 */
class ThumbnailStore(root: File, private val docId: String, private val key: SecretKey?) {
  // docId: a book id or a hash in hex, never a path.
  private val dir = File(root, "expo-pdf-reader/thumbs/${BookId.check(docId)}").apply { mkdirs() }
  private val random = SecureRandom()

  private fun file(page: Int) = File(dir, if (key != null) "$page.bin" else "$page.jpg")
  fun has(page: Int) = file(page).exists()

  /** A thumbnail that cannot be written (its key is gone, the disk is full) is only rendered again. */
  fun save(page: Int, bitmap: Bitmap) {
    try {
      write(page, bitmap)
    } catch (e: Exception) {
      android.util.Log.w("ExpoPdfReader", "Thumbnail not saved", e)
    }
  }

  private fun write(page: Int, bitmap: Bitmap) {
    val jpeg = ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.JPEG, 72, it) }.toByteArray()
    val bytes = if (key == null) jpeg else {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      if (key is javax.crypto.spec.SecretKeySpec) {
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, ByteArray(12).also { random.nextBytes(it) }))
      } else {
        // A Keystore key picks its own random IV.
        cipher.init(Cipher.ENCRYPT_MODE, key)
      }
      cipher.updateAAD("thumb:$docId:$page".toByteArray())
      val sealed = cipher.doFinal(jpeg)
      cipher.iv + sealed
    }
    val tmp = File(dir, "$page.tmp")
    tmp.writeBytes(bytes)
    tmp.renameTo(file(page))
  }

  /** The thumbnail, or null if missing or unreadable (then it is rendered again). */
  fun load(page: Int): Bitmap? = try {
    val bytes = file(page).readBytes()
    val jpeg = if (key == null) bytes else Cipher.getInstance("AES/GCM/NoPadding").run {
      init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, 12))
      updateAAD("thumb:$docId:$page".toByteArray())
      doFinal(bytes, 12, bytes.size - 12)
    }
    BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size, BitmapFactory.Options().apply {
      inPreferredConfig = Bitmap.Config.RGB_565
    })
  } catch (_: Exception) {
    file(page).delete()
    null
  }

  companion object {
    const val WIDTH = 270
    fun clear(root: File) = File(root, "expo-pdf-reader/thumbs").deleteRecursively()
  }
}
