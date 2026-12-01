package expo.modules.pdfreader

import android.graphics.Bitmap
import android.graphics.Color
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Looking for codes fits in a small heap, and never ends the app. */
class ScanMemoryTest {
  private val a4 = 1.4143f

  private fun page(w: Int, h: Int, qr: Int): Bitmap {
    val m = QRCodeWriter().encode("https://example.com/a", BarcodeFormat.QR_CODE, qr, qr)
    return Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).apply {
      eraseColor(Color.WHITE)
      for (y in 0 until qr) for (x in 0 until qr) if (m[x, y]) setPixel(w / 3 + x, h / 3 + y, Color.BLACK)
    }
  }

  @Test fun largeHeapKeepsFullSize() {
    assertEquals(1600 to 2263, PageTargets.scanSize(a4, 192L shl 20, true))
    assertEquals(1600 to 2263, PageTargets.scanSize(a4, 96L shl 20, false))
    assertEquals(1600 to 3200, PageTargets.scanSize(5f, 512L shl 20, false))
  }

  @Test fun smallHeapFitsAQuarter() {
    for (aspect in listOf(0.2f, 0.7f, a4, 2f, 5f)) for (mb in listOf(16L, 48L, 64L, 96L)) {
      val (w, h) = PageTargets.scanSize(aspect, mb shl 20, true)
      assertTrue("$w x $h in $mb MB", w > 0 && h > 0 && w * h * 9.5 <= (mb shl 20) / 4)
      assertEquals(aspect.coerceAtMost(2f), h.toFloat() / w, 0.02f)
    }
  }

  @Test fun smallScanStillReadsACode() {
    val (w, h) = PageTargets.scanSize(a4, 48L shl 20, true)
    // 15 % of the page's width: about 3 cm on A4.
    assertEquals(listOf("https://example.com/a"), PageTargets.codes(page(w, h, w * 15 / 100)).map { it.value })
  }

  @Test fun noMemoryIsNoCodes() {
    val bitmap = page(800, 1131, 200)
    val ballast = ArrayList<ByteArray>()
    try {
      // Less than the 3.6 MB of pixels stays free.
      try { while (true) ballast += ByteArray(1 shl 20) } catch (_: OutOfMemoryError) {}
      // Between 1 and 2 MB: with nothing left, the error itself could not be made, nor handled.
      ballast.removeAt(ballast.lastIndex)
      assertEquals(emptyList<Any>(), PageTargets.codes(bitmap))
    } finally {
      ballast.clear()
    }
    assertEquals(1, PageTargets.codes(bitmap).size)
  }
}
