package expo.modules.pdfreader

import android.graphics.Bitmap
import android.graphics.RectF
import android.os.Build
import android.util.Log
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.NotFoundException
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.multi.GenericMultipleBarcodeReader
import kotlin.math.sqrt
import kotlin.math.roundToInt

/**
 * What can be tapped on a page, beyond annotations:
 *
 *  - the document's own links (link annotations): to another page, or out;
 *  - addresses, emails, phone numbers and dates found in its text;
 *  - QR codes and barcodes printed on it, read from the rendered page.
 *
 * Boxes are normalized to the page. Anything that leaves the app goes
 * through LinkSafety (and the server's check) before it opens.
 */
object PageTargets {
  data class Target(
    /** uri | page | email | phone | date | launch | remote | code */
    val kind: String,
    /** The URL, page index, address, number, ISO date, or the code's content. */
    val value: String,
    /** The text it was found in (what the page shows). */
    val text: String,
    val rects: List<RectF>,
    /** link (the document's), text (found in the text), code (QR, barcode) */
    val source: String,
    /** For codes: QR_CODE, EAN_13…; what the content is (url, payment, wifi, text…). */
    val format: String? = null,
    val contentType: String? = null,
  ) {
    fun contains(x: Float, y: Float, slop: Float) = rects.any { RectF(it).apply { inset(-slop, -slop) }.contains(x, y) }
  }

  /* --- links of the document ------------------------------------------------------------ */

  fun links(raw: String?, text: TextPage?): List<Target> = raw.orEmpty().lineSequence().filter { it.isNotBlank() }.mapNotNull { line ->
    val f = line.split('\t')
    if (f.size < 6) return@mapNotNull null
    val r = RectF(f[1].toFloat(), f[2].toFloat(), f[3].toFloat(), f[4].toFloat())
    // What the link covers on the page: the text a reader believes they tap.
    val shown = text?.let { t -> (0 until t.count).filter { i -> r.contains((t.left(i) + t.right(i)) / 2, (t.top(i) + t.bottom(i)) / 2) } }
      ?.let { ids -> if (ids.isEmpty()) "" else text.textOf(ids.first(), ids.last()) } ?: ""
    Target(kind = f[0], value = f[5], text = shown, rects = listOf(r), source = "link")
  }.toList()

  /* --- found in the text ------------------------------------------------------------------- */

  /** Addresses, emails, numbers and dates of the page's text (the rules are in TextPatterns). */
  fun inText(t: TextPage): List<Target> {
    if (t.isScan || t.isGarbled) return emptyList()
    return TextPatterns.find(t.text).map { f -> Target(f.kind, f.value, t.text.substring(f.start, f.end), t.rects(f.start, f.end - 1), "text") }
  }

  /* --- QR codes and barcodes ------------------------------------------------------------------ */

  private val HINTS = mapOf(
    DecodeHintType.TRY_HARDER to true,
    DecodeHintType.POSSIBLE_FORMATS to listOf(
      BarcodeFormat.QR_CODE, BarcodeFormat.DATA_MATRIX, BarcodeFormat.AZTEC, BarcodeFormat.PDF_417,
      // Not Codabar, UPC-E, EAN-8: too little to check, lines of text pass for them.
      BarcodeFormat.EAN_13, BarcodeFormat.UPC_A, BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.ITF,
    ),
    DecodeHintType.CHARACTER_SET to "UTF-8",
  )

  private const val SCAN_WIDTH = 1600
  private const val SCAN_MAX_HEIGHT = 3200

  /**
   * The size a page is drawn at to look for codes: large enough for small
   * ones, smaller when that would take over a quarter of the heap. A pixel
   * costs 4 bytes as an int and about 1.5 in the decoder, and 4 more for the
   * bitmap before Android 8, where bitmaps are on the heap too.
   */
  fun scanSize(
    aspect: Float,
    maxMemory: Long = Runtime.getRuntime().maxMemory(),
    bitmapsOnHeap: Boolean = Build.VERSION.SDK_INT < Build.VERSION_CODES.O,
  ): Pair<Int, Int> {
    val h = (SCAN_WIDTH * aspect).roundToInt().coerceIn(1, SCAN_MAX_HEIGHT)
    val pixels = maxMemory / 4 / (if (bitmapsOnHeap) 9.5 else 5.5)
    val scale = sqrt(pixels / (SCAN_WIDTH.toDouble() * h)).coerceAtMost(1.0)
    return (SCAN_WIDTH * scale).toInt().coerceAtLeast(1) to (h * scale).toInt().coerceAtLeast(1)
  }

  /** Codes on a rendered page (several per page); none if memory is too short to look. Not on the main thread. */
  fun codes(bitmap: Bitmap): List<Target> = try {
    scan(bitmap)
  } catch (e: OutOfMemoryError) {
    Log.w("ExpoPdfReader", "no memory to look for codes: ${e.message}")
    emptyList()
  }

  private fun scan(bitmap: Bitmap): List<Target> {
    val w = bitmap.width
    val h = bitmap.height
    val px = IntArray(w * h)
    bitmap.getPixels(px, 0, w, 0, 0, w, h)
    val results = try {
      GenericMultipleBarcodeReader(MultiFormatReader()).decodeMultiple(BinaryBitmap(HybridBinarizer(RGBLuminanceSource(w, h, px))), HINTS)
    } catch (_: NotFoundException) {
      emptyArray()
    } catch (_: Exception) {
      emptyArray()
    }
    return results.mapNotNull { r ->
      val pts = r.resultPoints?.filterNotNull().orEmpty()
      if (pts.isEmpty()) return@mapNotNull null
      if (r.barcodeFormat in LINEAR) {
        // Bars are the same on many rows; a line of text read as a code is not.
        val bars = bars(px, w, h, pts.minOf { it.x }, pts.maxOf { it.x }, pts.map { it.y }.average().toFloat()) ?: return@mapNotNull null
        val text = r.text ?: ""
        if (r.barcodeFormat == BarcodeFormat.ITF && text.length != 14 || r.barcodeFormat == BarcodeFormat.CODE_39 && text.length < 4) return@mapNotNull null
        bars.inset(-8f, -8f)
        return@mapNotNull Target("code", text, text, listOf(RectF(bars.left / w, bars.top / h, bars.right / w, bars.bottom / h)), "code", r.barcodeFormat.name, contentType(text))
      }
      // Finder patterns sit inside the code: widen the box a little.
      val box = RectF(pts.minOf { it.x }, pts.minOf { it.y }, pts.maxOf { it.x }, pts.maxOf { it.y })
      val pad = maxOf(box.width(), box.height(), 24f) * 0.15f
      box.inset(-pad, -pad)
      val norm = RectF(box.left / w, box.top / h, box.right / w, box.bottom / h)
      val content = r.text ?: ""
      Target("code", content, content, listOf(norm), "code", r.barcodeFormat.name, contentType(content))
    }.distinctBy { it.value + it.format }
  }

  private val LINEAR = setOf(BarcodeFormat.EAN_13, BarcodeFormat.UPC_A, BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.ITF)

  /** The rows around [y] that show the same bars between [x0] and [x1], or null when too few do. */
  private fun bars(px: IntArray, w: Int, h: Int, x0: Float, x1: Float, y: Float): RectF? {
    val a = x0.toInt().coerceIn(0, w - 1)
    val b = x1.toInt().coerceIn(0, w - 1)
    if (b - a < 40) return null
    fun dark(x: Int, row: Int): Boolean {
      val c = px[row * w + x]
      return ((c shr 16 and 255) * 3 + (c shr 8 and 255) * 6 + (c and 255)) / 10 < 128
    }
    // The row reported can be off by a little: the best of those near it.
    var best: IntRange? = null
    for (base in listOf(0, -6, 6, -14, 14, -26, 26, -40, 40).map { y.toInt() + it }) {
      if (base !in 0 until h) continue
      val ref = BooleanArray(b - a + 1) { dark(a + it, base) }
      if ((1 until ref.size).count { ref[it] != ref[it - 1] } < 16) continue
      fun same(row: Int) = ref.indices.count { dark(a + it, row) == ref[it] } >= ref.size * 0.9
      var top = base
      while (top > 0 && same(top - 1)) top--
      var bottom = base
      while (bottom < h - 1 && same(bottom + 1)) bottom++
      if (best == null || bottom - top > best.last - best.first) best = top..bottom
    }
    val rows = best ?: return null
    if (rows.last - rows.first < maxOf(16, (b - a) / 20)) return null
    return RectF(a.toFloat(), rows.first.toFloat(), b.toFloat(), rows.last.toFloat())
  }

  /** What a code holds: a link, a payment (VietQR / EMVCo), Wi-Fi, a contact, or text. */
  fun contentType(s: String): String = when {
    Regex("(?i)^(https?://|www\\.)").containsMatchIn(s) -> "url"
    s.startsWith("000201") -> "payment"
    s.startsWith("WIFI:", ignoreCase = true) -> "wifi"
    s.startsWith("BEGIN:VCARD", ignoreCase = true) || s.startsWith("MECARD:", ignoreCase = true) -> "contact"
    s.startsWith("mailto:", ignoreCase = true) || s.startsWith("MATMSG:", ignoreCase = true) -> "email"
    s.startsWith("tel:", ignoreCase = true) || s.startsWith("SMSTO:", ignoreCase = true) -> "phone"
    Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:").containsMatchIn(s) -> "scheme"
    else -> "text"
  }

  /**
   * The readable fields of an EMVCo payment code (VietQR): merchant or
   * account name (59), city (60), amount (54), currency (53), purpose (62/08),
   * and for VietQR the bank BIN and account (38/01/00, 38/01/01).
   */
  fun payment(s: String): Map<String, String> {
    fun tlv(x: String): Map<String, String> {
      val out = LinkedHashMap<String, String>()
      var i = 0
      while (i + 4 <= x.length) {
        val id = x.substring(i, i + 2)
        val len = x.substring(i + 2, i + 4).toIntOrNull()?.takeIf { it >= 0 } ?: break
        if (i + 4 + len > x.length) break
        out[id] = x.substring(i + 4, i + 4 + len)
        i += 4 + len
      }
      return out
    }
    val top = tlv(s)
    val out = LinkedHashMap<String, String>()
    top["59"]?.let { out["name"] = it }
    top["60"]?.let { out["city"] = it }
    top["54"]?.let { out["amount"] = it }
    top["53"]?.let { out["currency"] = if (it == "704") "VND" else it }
    top["62"]?.let { tlv(it)["08"] }?.let { out["purpose"] = it }
    top["38"]?.let { tlv(it) }?.let { vietqr ->
      if (vietqr["00"] == "A000000727") {
        vietqr["01"]?.let { tlv(it) }?.let { acct ->
          acct["00"]?.let { out["bank"] = it }
          acct["01"]?.let { out["account"] = it }
        }
      }
    }
    return out
  }

  fun toMap(t: Target, safety: LinkSafety.Verdict?): Map<String, Any?> = mapOf(
    "kind" to t.kind, "value" to t.value, "text" to t.text, "source" to t.source, "format" to t.format,
    "contentType" to t.contentType,
    "rects" to t.rects.map { listOf(it.left.toDouble(), it.top.toDouble(), it.right.toDouble(), it.bottom.toDouble()) },
    "safety" to safety?.let(LinkSafety::toMap),
    "payment" to if (t.contentType == "payment") payment(t.value) else null,
  )
}
