package expo.modules.pdfreader

import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Shader
import java.security.MessageDigest
import java.util.zip.CRC32

/**
 * The invisible forensic mark (server/src/watermark.js has the decoder and
 * the details): 32 bits of SHA-256("wm:" + licenseId) and their CRC-32 as an
 * 8 × 8 grid of 6-pixel cells, a 2 × 2 dot of black at alpha 6 for a 1. The
 * 48-pixel tile repeats over the whole reader in screen pixels, so any
 * screenshot of it carries the license it was taken under.
 */
class ForensicMark(licenseId: String) {
  private val paint: Paint

  init {
    val digest = MessageDigest.getInstance("SHA-256").digest("wm:$licenseId".toByteArray()).copyOf(4)
    val crc = CRC32().apply { update(digest) }.value
    val bytes = digest + byteArrayOf((crc shr 24).toByte(), (crc shr 16).toByte(), (crc shr 8).toByte(), crc.toByte())
    val tile = Bitmap.createBitmap(TILE, TILE, Bitmap.Config.ARGB_8888)
    val dot = Color.argb(ALPHA, 0, 0, 0)
    for (i in 0 until 64) {
      if ((bytes[i shr 3].toInt() shr (7 - (i and 7))) and 1 == 0) continue
      val x0 = (i and 7) * CELL + DOT_AT
      val y0 = (i shr 3) * CELL + DOT_AT
      for (dy in 0 until DOT) for (dx in 0 until DOT) tile.setPixel(x0 + dx, y0 + dy, dot)
    }
    // No filtering: the dots must land on whole device pixels.
    paint = Paint().apply { shader = BitmapShader(tile, Shader.TileMode.REPEAT, Shader.TileMode.REPEAT) }
  }

  fun draw(canvas: Canvas, width: Int, height: Int) {
    canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), paint)
  }

  companion object {
    const val CELL = 6
    const val TILE = CELL * 8
    const val DOT = 2
    const val DOT_AT = 2
    const val ALPHA = 6
  }
}
