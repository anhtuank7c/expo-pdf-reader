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
 * (PdfCover), and only if its license allows it (`allowCover`, or
 * screenshots), as the library's window can be captured. The license is asked
 * again from time to time: a right that is taken back takes the cover away.
 */
object Covers {
  private const val WIDTH = 420
  /** How long what a license said of a sealed book stands: with a cover, and without. */
  private const val DAY_MS = 24 * 3600_000L
  private const val SOON_MS = 10 * 60_000L
  private const val ALIAS = "expo.pdfreader.covers"

  /** One at a time, off the queue other calls share: opening may wait for the network. */
  val io = ThreadPoolExecutor(1, 1, 5, TimeUnit.SECONDS, LinkedBlockingQueue()).apply { allowCoreThreadTimeOut(true) }

  private val memory = object : LruCache<String, Bitmap>(24 shl 20) {
    override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
  }

  private fun dir(context: Context) = File(context.cacheDir, "expo-pdf-reader/covers").apply { mkdirs() }

  private fun id(source: Map<String, Any?>): String {
    val book = source["bookId"] as? String
    val base64 = source["base64"] as? String
    val text = when {
      book != null -> "book:$book"
      base64 != null -> "data:$base64"
      else -> (source["uri"] as String).removePrefix("file://").let { p ->
        val f = File(p)
        "$p|${f.length()}|${f.lastModified()}"
      }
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
    val old = (if (meta.exists()) runCatching { JSONObject(meta.readText()) }.getOrNull() else null)?.takeIf { !it.optBoolean("cover") || image.exists() }
    val age = System.currentTimeMillis() - meta.lastModified()
    val fresh = old != null && (!sealed || age in 0..(if (old.optBoolean("cover")) DAY_MS else SOON_MS))
    val o = if (fresh) old!! else try {
      make(context, source, sealed, image).also {
        if (!it.getBoolean("cover")) forget(id, image)
        meta.writeText(it.toString())
      }
    } catch (t: Throwable) {
      if (t is SecureClient.HttpError && (t.status == 403 || t.status == 404)) {
        // No longer this reader's book.
        forget(id, image)
        meta.delete()
        throw t
      }
      // Offline: what is known of it.
      old ?: throw t
    }
    return mapOf(
      "key" to o.getString("key"), "pageCount" to o.getInt("pageCount"), "aspect" to o.getDouble("aspect"), "color" to o.getString("color"),
      "hasCover" to o.getBoolean("cover"), "cover" to if (o.getBoolean("cover") && !sealed) Uri.fromFile(image).toString() else "",
      "signatures" to o.optInt("signatures"),
    )
  }

  private fun forget(id: String, image: File) {
    image.delete()
    memory.remove(id)
  }

  /** What is kept of sealed books other than these goes: they are no longer the reader's. */
  fun keepOnly(context: Context, books: List<String>) = io.execute {
    val keep = books.map { id(mapOf("bookId" to it)) }.toSet()
    dir(context).listFiles()?.forEach { f ->
      val name = f.name.substringBefore('.')
      if (name in keep) return@forEach
      val sealed = f.name.endsWith(".bin") || f.name.endsWith(".bin.tmp") ||
        (f.name.endsWith(".json") && runCatching { JSONObject(f.readText()).getString("key").startsWith("book:") }.getOrDefault(false))
      if (sealed) forget(name, f)
    }
  }

  private fun make(context: Context, source: Map<String, Any?>, sealed: Boolean, out: File): JSONObject {
    val doc = ReaderDocument.open(source, context.cacheDir, context.contentResolver)
    try {
      val aspect = doc.aspect(0).coerceIn(0.5f, 2.2f)
      // A library can be captured: a page of a sealed book only if its license says so.
      val shown = !sealed || doc.rights["allowCover"] == true || doc.rights["allowScreenshots"] == true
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
    if (info(context, source)["hasCover"] != true) return null
    memory.get(id)?.let { return it }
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
