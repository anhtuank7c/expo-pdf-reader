package expo.modules.pdfreader

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.net.Uri
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import android.util.LruCache
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.KeyStore
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * What a library shows of a document without opening it in a reader: its
 * first page as a cover (rounded, with a spine), a color taken from it, its
 * key and page count. Made once, kept on disk.
 *
 * The cover of a file is an image other components can load. The cover of a
 * sealed book is kept encrypted (Android Keystore) and only drawn natively
 * (PdfCover); a book that forbids screenshots has none, as the library's
 * window can be captured.
 */
object Covers {
  private const val WIDTH = 420
  private const val ALIAS = "expo.pdfreader.covers"

  /** One at a time, off the queue other calls share: opening may wait for the network. */
  val io = ThreadPoolExecutor(1, 1, 5, TimeUnit.SECONDS, LinkedBlockingQueue()).apply { allowCoreThreadTimeOut(true) }

  private val memory = object : LruCache<String, Bitmap>(24 shl 20) {
    override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
  }

  private fun dir(context: Context) = File(context.cacheDir, "expo-pdf-reader/covers").apply { mkdirs() }

  private fun id(source: Map<String, Any?>): String {
    val book = source["bookId"] as? String
    val text = if (book != null) "book:$book" else (source["uri"] as String).removePrefix("file://").let { p ->
      val f = File(p)
      "$p|${f.length()}|${f.lastModified()}"
    }
    return SecureClient.sha256Hex(text.toByteArray()).take(24)
  }

  private fun key(): SecretKey {
    val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
      init(
        KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build(),
      )
      generateKey()
    }
  }

  /** On [io]. */
  fun info(context: Context, source: Map<String, Any?>): Map<String, Any?> {
    val id = id(source)
    val sealed = source["bookId"] is String
    val meta = File(dir(context), "$id.json")
    val image = File(dir(context), if (sealed) "$id.bin" else "$id.png")
    val o = (if (meta.exists()) runCatching { JSONObject(meta.readText()) }.getOrNull() else null)?.takeIf { !it.optBoolean("cover") || image.exists() }
      ?: make(context, source, sealed, image).also { meta.writeText(it.toString()) }
    return mapOf(
      "key" to o.getString("key"), "pageCount" to o.getInt("pageCount"), "aspect" to o.getDouble("aspect"), "color" to o.getString("color"),
      "hasCover" to o.getBoolean("cover"), "cover" to if (o.getBoolean("cover") && !sealed) Uri.fromFile(image).toString() else "",
      "signatures" to o.optInt("signatures"),
    )
  }

  private fun make(context: Context, source: Map<String, Any?>, sealed: Boolean, out: File): JSONObject {
    val doc = ReaderDocument.open(source, context.cacheDir)
    try {
      val aspect = doc.aspect(0).coerceIn(0.5f, 2.2f)
      val shown = doc.rights["allowScreenshots"] != false
      var color = 0xFF8D6E63.toInt()
      var done = false
      if (shown) {
        val page = Bitmap.createBitmap(WIDTH, (WIDTH * aspect).roundToInt(), Bitmap.Config.ARGB_8888)
        if (Pdfium.renderTile(doc.handle, 0, page, 0, 0, page.width, page.height, 0) == 0) {
          color = dominant(page)
          val png = ByteArrayOutputStream().also { asCover(page).compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
          val tmp = File(out.path + ".tmp")
          tmp.writeBytes(if (sealed) Cipher.getInstance("AES/GCM/NoPadding").run { init(Cipher.ENCRYPT_MODE, key()); iv + doFinal(png) } else png)
          done = tmp.renameTo(out)
        }
        page.recycle()
      }
      return JSONObject().put("key", doc.docKey).put("pageCount", doc.pageCount).put("aspect", aspect.toDouble())
        .put("color", AnnotationStore.colorHex(color)).put("cover", done).put("signatures", if (sealed) 0 else Pdfium.signatureCount(doc.handle))
    } finally {
      doc.close()
    }
  }

  /** The page as a book: rounded, darker along the spine. */
  private fun asCover(page: Bitmap): Bitmap {
    val w = page.width.toFloat()
    val h = page.height.toFloat()
    val out = Bitmap.createBitmap(page.width, page.height, Bitmap.Config.ARGB_8888)
    val c = Canvas(out)
    val shape = Path().apply { addRoundRect(RectF(0f, 0f, w, h), floatArrayOf(6f, 6f, 16f, 16f, 16f, 16f, 6f, 6f), Path.Direction.CW) }
    // The page as a paint, so the rounded edge is smooth.
    c.drawPath(shape, Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = android.graphics.BitmapShader(page, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP) })
    c.drawPath(shape, Paint(Paint.ANTI_ALIAS_FLAG).apply {
      shader = LinearGradient(
        0f, 0f, w * 0.1f, 0f,
        intArrayOf(Color.argb(70, 0, 0, 0), Color.argb(12, 0, 0, 0), Color.argb(50, 255, 255, 255), Color.argb(34, 0, 0, 0), Color.TRANSPARENT),
        floatArrayOf(0f, 0.28f, 0.4f, 0.55f, 1f), Shader.TileMode.CLAMP,
      )
    })
    return out
  }

  /** The color of a cover: what is colorful in it counts, white paper hardly. */
  private fun dominant(page: Bitmap): Int {
    val small = Bitmap.createScaledBitmap(page, 24, 24, true)
    var r = 0.0
    var g = 0.0
    var b = 0.0
    var sum = 0.0
    val hsv = FloatArray(3)
    for (x in 0 until 24) for (y in 0 until 24) {
      val p = small.getPixel(x, y)
      Color.colorToHSV(p, hsv)
      val weight = 0.001 + (hsv[1] * hsv[2]).toDouble().let { it * it }
      r += Color.red(p) * weight
      g += Color.green(p) * weight
      b += Color.blue(p) * weight
      sum += weight
    }
    small.recycle()
    Color.RGBToHSV((r / sum).roundToInt(), (g / sum).roundToInt(), (b / sum).roundToInt(), hsv)
    // A page of plain text has no color of its own: a warm paper brown.
    if (hsv[1] < 0.12f) return 0xFF8D6E63.toInt()
    hsv[1] = hsv[1].coerceIn(0.3f, 0.75f)
    hsv[2] = hsv[2].coerceIn(0.45f, 0.8f)
    return Color.HSVToColor(hsv)
  }

  /** On [io]: the cover as a bitmap, or null. */
  fun bitmap(context: Context, source: Map<String, Any?>): Bitmap? {
    val id = id(source)
    memory.get(id)?.let { return it }
    if (info(context, source)["hasCover"] != true) return null
    val sealed = source["bookId"] is String
    return try {
      val file = File(dir(context), if (sealed) "$id.bin" else "$id.png")
      val bytes = file.readBytes()
      val png = if (!sealed) bytes else Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
        doFinal(bytes, 12, bytes.size - 12)
      }
      BitmapFactory.decodeByteArray(png, 0, png.size, BitmapFactory.Options().apply {
        // In the memory of the GPU: nothing to upload while the shelf scrolls.
        if (android.os.Build.VERSION.SDK_INT >= 26) inPreferredConfig = Bitmap.Config.HARDWARE
      })?.also { memory.put(id, it) }
    } catch (t: Exception) {
      Log.w("ExpoPdfReader", "cover unreadable, made again next time", t)
      File(dir(context), "$id.json").delete()
      null
    }
  }

  fun cached(source: Map<String, Any?>): Bitmap? = memory.get(id(source))
}
