package expo.modules.pdfreader

import java.text.Normalizer
import java.util.Locale

/**
 * Finds words in the text layer of a page, the way a reader types them:
 *
 *  - case never matters;
 *  - accents matter only if the query has some: "thue" finds "thuế", "Thuế"
 *    and "thue"; "thuế" finds only "thuế" (and "THUẾ"). đ counts as d;
 *  - spaces, line breaks and a hyphen at the end of a line count as one space,
 *    so a phrase broken over two lines is still found.
 */
object TextSearch {
  private val MARKS = Regex("\\p{Mn}+")

  /** The query as the page text will be folded. */
  private fun foldQuery(q: String, keepAccents: Boolean): String =
    fold(q.trim().replace(Regex("\\s+"), " "), keepAccents)

  private fun fold(s: String, keepAccents: Boolean): String {
    val lower = s.lowercase(Locale.ROOT)
    if (keepAccents) return Normalizer.normalize(lower, Normalizer.Form.NFC)
    return MARKS.replace(Normalizer.normalize(lower, Normalizer.Form.NFD), "").replace('đ', 'd')
  }

  fun hasAccents(q: String) = fold(q, keepAccents = false) != fold(q, keepAccents = true)

  /** The hits on the page, as ranges of character indexes of [TextPage.text]. */
  fun find(page: TextPage, query: String): List<IntRange> {
    val keep = hasAccents(query)
    val q = foldQuery(query, keep)
    if (q.isEmpty() || page.count == 0) return emptyList()
    // The page folded, with the index of the character each folded char comes from.
    val sb = StringBuilder(page.count)
    var from = IntArray(page.count * 2 + 1)
    var n = 0
    for (i in 0 until page.count) {
      val c = page.text[i]
      if (page.hyphen(i) || c == '\u0002' || c == '￾') continue
      if (c.isWhitespace() || page.generated(i)) {
        if (sb.isNotEmpty() && sb[sb.length - 1] != ' ') {
          sb.append(' ')
          if (n == from.size) from = from.copyOf(n * 2)
          from[n++] = i
        }
        continue
      }
      for (f in fold(c.toString(), keep)) {
        sb.append(f)
        // A letter may fold into several (a Hangul syllable: three).
        if (n == from.size) from = from.copyOf(n * 2)
        from[n++] = i
      }
    }
    val hay = sb.toString()
    val out = ArrayList<IntRange>()
    var at = hay.indexOf(q)
    while (at >= 0 && out.size < 500) {
      out += from[at]..from[at + q.length - 1]
      at = hay.indexOf(q, at + q.length)
    }
    return out
  }

  /** The hit with some words around it, for a list of results. */
  fun snippet(page: TextPage, hit: IntRange): Map<String, String> {
    val before = page.textOf(maxOf(0, hit.first - 50), hit.first - 1).let { if (hit.first == 0) "" else it }
    val match = page.textOf(hit.first, hit.last)
    val after = page.textOf(hit.last + 1, minOf(page.count - 1, hit.last + 60)).let { if (hit.last >= page.count - 1) "" else it }
    return mapOf(
      "before" to before.substringAfter(' ', before).takeLast(40),
      "match" to match,
      "after" to after.substringBeforeLast(' ', after).take(50),
    )
  }
}
