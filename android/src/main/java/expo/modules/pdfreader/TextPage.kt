package expo.modules.pdfreader

import android.graphics.RectF
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * The text layer of one page, from PDFium: character i of [text] has its box
 * at [boxes] (normalized to the displayed page, 0..1 from the top left). Used
 * to select text, and to reflow it for the reading mode.
 */
class TextPage(val text: String, private val boxes: FloatArray) {
  val count get() = text.length

  fun left(i: Int) = boxes[i * 6]
  fun top(i: Int) = boxes[i * 6 + 1]
  fun right(i: Int) = boxes[i * 6 + 2]
  fun bottom(i: Int) = boxes[i * 6 + 3]
  fun fontSize(i: Int) = boxes[i * 6 + 4]
  private fun flags(i: Int) = boxes[i * 6 + 5].toInt()
  fun generated(i: Int) = flags(i) and 1 != 0
  fun hyphen(i: Int) = flags(i) and 2 != 0

  /** A character with a box (generated spaces and line breaks have none). */
  private fun visible(i: Int) = !generated(i) && right(i) > left(i) && bottom(i) > top(i) && !text[i].isWhitespace()

  /** Letters with a box on the page. */
  val letterCount: Int by lazy { (0 until count).count { visible(it) && text[it].isLetter() } }

  /**
   * Little text for a page: a scan with a line printed over it (a URL in the
   * footer), a cover, a picture. Its content is in the image.
   */
  val isSparse: Boolean get() = letterCount < 400

  /** True when the page has no real text: a scan without OCR. */
  val isScan: Boolean by lazy { (0 until count).count { visible(it) } < 8 }

  /**
   * True when the text layer cannot be read: fonts embedded without a
   * Unicode mapping (common in Vietnamese PDFs made with legacy fonts or old
   * Word exports) give glyph numbers instead of letters, which come out as
   * Cyrillic, IPA or replacement characters among Latin text. Acrobat copies
   * the same garbage; the page itself displays fine.
   */
  val isGarbled: Boolean by lazy {
    var letters = 0
    var odd = 0
    for (c in text) {
      if (!c.isLetter() && c != '�') continue
      letters++
      if (c == '�' || c in 'ɐ'..'ʯ' || c in 'Ͱ'..'ԯ' || c in ''..'') odd++
    }
    letters > 20 && odd * 25 > letters
  }

  /**
   * The character at (x, y), or the nearest on the line under the point,
   * within `slop` (normalized). -1 if nothing is close.
   */
  fun charAt(x: Float, y: Float, slop: Float = 0.02f): Int {
    var best = -1
    var bestScore = Float.MAX_VALUE
    for (i in 0 until count) {
      if (!visible(i)) continue
      val dx = if (x < left(i)) left(i) - x else if (x > right(i)) x - right(i) else 0f
      val dy = if (y < top(i)) top(i) - y else if (y > bottom(i)) y - bottom(i) else 0f
      if (dx == 0f && dy == 0f) return i
      // Prefer the same line: vertical distance weighs more.
      val score = dx + dy * 4
      if (score < bestScore && dx < slop * 4 && dy < slop) {
        bestScore = score
        best = i
      }
    }
    return best
  }

  /** The word around character i (letters and digits, Vietnamese included). */
  fun wordAt(i: Int): IntRange {
    if (i < 0) return IntRange.EMPTY
    val isWord = { c: Char -> c.isLetterOrDigit() || c == '\'' || c == '’' }
    if (!isWord(text[i])) return i..i
    var a = i
    var b = i
    while (a > 0 && isWord(text[a - 1]) && !generated(a - 1)) a--
    while (b < count - 1 && isWord(text[b + 1]) && !generated(b + 1)) b++
    return a..b
  }

  /** Boxes of the characters a..b, merged into one rectangle per line. */
  fun rects(a: Int, b: Int): List<RectF> {
    val out = ArrayList<RectF>()
    var cur: RectF? = null
    for (i in min(a, b)..max(a, b)) {
      if (i !in 0 until count || !visible(i) && !(text[i] == ' ' && right(i) > left(i))) continue
      val r = RectF(left(i), top(i), right(i), bottom(i))
      val c = cur
      val sameLine = c != null && r.left >= c.left - (c.height()) &&
        min(c.bottom, r.bottom) - max(c.top, r.top) > 0.5f * min(c.height(), r.height())
      if (sameLine) c!!.union(r) else {
        cur = r
        out += r
      }
    }
    return out
  }

  /** The text of a..b as a reader would copy it: lines joined, hyphens at line ends removed. */
  fun textOf(a: Int, b: Int): String {
    val sb = StringBuilder()
    for (i in min(a, b)..max(a, b)) {
      if (i !in 0 until count) continue
      val c = text[i]
      when {
        hyphen(i) -> {}
        c == '\r' -> {}
        c == '\n' -> if (sb.isNotEmpty() && sb.last() != ' ') sb.append(' ')
        c == '￾' || c == '\u0002' -> {} // soft hyphens as PDFium reports them
        else -> sb.append(c)
      }
    }
    return sb.toString().replace(Regex("[ \\t]+"), " ").trim()
  }

  /* --- reflow ------------------------------------------------------------------- */

  class Line(val start: Int, val end: Int, val box: RectF, val size: Float)

  /** Lines of text in reading order, as PDFium orders the characters. */
  fun lines(): List<Line> {
    val out = ArrayList<Line>()
    var start = -1
    var box: RectF? = null
    var sizes = 0f
    var n = 0
    fun flush(end: Int) {
      val b = box
      if (start >= 0 && b != null && n > 0) out += Line(start, end, b, sizes / n)
      start = -1
      box = null
      sizes = 0f
      n = 0
    }
    for (i in 0 until count) {
      val c = text[i]
      if (c == '\n' || c == '\r') {
        flush(i - 1)
        continue
      }
      if (!visible(i)) {
        if (start < 0) start = i
        continue
      }
      val r = RectF(left(i), top(i), right(i), bottom(i))
      val b = box
      if (b != null) {
        val overlap = min(b.bottom, r.bottom) - max(b.top, r.top)
        val newLine = overlap < 0.3f * min(b.height(), r.height()) || r.left < b.left - b.height()
        if (newLine) flush(i - 1)
      }
      if (start < 0) start = i
      if (box == null) box = r else box!!.union(r)
      sizes += fontSize(i)
      n++
    }
    flush(count - 1)
    return out
  }

  /**
   * Paragraphs and headings for the reading mode. A new block starts where
   * the gap between lines is clearly larger than the spacing of the text,
   * where a line is indented, after a short line that ends a sentence, or
   * where the font size changes; larger text is a heading.
   */
  fun blocks(): List<Map<String, Any>> {
    val lines = lines().filter { textOf(it.start, it.end).isNotBlank() }
    if (lines.isEmpty()) return emptyList()
    val sizes = lines.map { it.size }.sorted()
    val body = sizes[sizes.size / 2].takeIf { it > 0 } ?: 1f
    val gaps = lines.zipWithNext { a, b -> b.box.top - a.box.bottom }.filter { it > 0 }.sorted()
    val usualGap = gaps.getOrNull(gaps.size / 2) ?: 0f
    val colLeft = lines.minOf { it.box.left }
    val colRight = lines.maxOf { it.box.right }
    val colWidth = colRight - colLeft

    val blocks = ArrayList<Map<String, Any>>()
    val sb = StringBuilder()
    var kind = ""
    var size = body
    fun flush() {
      val t = sb.toString().replace(Regex("\\s+"), " ").trim()
      if (t.isNotEmpty()) blocks += mapOf("type" to kind, "text" to t, "scale" to (size / body).toDouble())
      sb.clear()
    }
    var prev: Line? = null
    for (line in lines) {
      val lineKind = if (line.size >= body * 1.25f) "heading" else "paragraph"
      val p = prev
      val startsBlock = p == null || lineKind != kind ||
        abs(line.size - p.size) > body * 0.2f ||
        line.box.top - p.box.bottom > max(usualGap * 1.8f, line.box.height() * 0.6f) ||
        line.box.left - colLeft > colWidth * 0.04f && p.box.left - colLeft < colWidth * 0.04f ||
        p.box.right < colRight - colWidth * 0.2f && textOf(p.start, p.end).trimEnd().lastOrNull()?.let { it in ".!?:;…”\"" } == true
      if (startsBlock) {
        flush()
        kind = lineKind
        size = line.size
      }
      val t = textOf(line.start, line.end)
      if (sb.isNotEmpty()) {
        if (p != null && hyphen(p.end)) { /* joined without a space */ }
        else if (sb.last() == '-' && t.firstOrNull()?.isLowerCase() == true) sb.setLength(sb.length - 1)
        else sb.append(' ')
      }
      sb.append(t)
      prev = line
    }
    flush()
    return blocks
  }
}
