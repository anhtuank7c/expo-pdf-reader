package expo.modules.pdfreader

import java.time.LocalDate

/**
 * Web addresses, emails, phone numbers, postal addresses and dates in plain
 * text. A shape alone is not enough ("README.md" looks like a site, a tax code
 * like a phone number), so every match is then checked by the rules of its
 * kind; when in doubt it is left out, since a wrong underline is worse than a
 * missing one.
 */
object TextPatterns {
  data class Found(val kind: String, val value: String, val start: Int, val end: Int)

  // Top-level domains a bare name (no http, no www) may end with. Not names
  // that are also file types or common words (md, py, sh, zip, rs, so, pl, in…).
  private val BARE_TLDS = setOf("vn", "com", "net", "org", "gov", "edu", "info", "biz", "io", "app", "dev", "asia", "shop", "store", "online", "site", "tech", "cloud", "ai", "uk", "jp", "kr", "sg", "au", "fr", "de", "eu", "us", "ca")
  private val LABEL = Regex("[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")

  private val EMAIL = Regex("(?<![A-Za-z0-9._%+-])[A-Za-z0-9](?:[A-Za-z0-9._%+-]{0,62}[A-Za-z0-9_+-])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,24}(?![A-Za-z0-9@-])")
  private val URL_FULL = Regex("(?i)(?<![A-Za-z0-9@])(?:https?://|www\\.)[^\\s<>\"“”‘’«»\\u0000-\\u001F]+")
  private val URL_BARE = Regex("(?<![A-Za-z0-9@._/\\\\-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,24}(?![A-Za-z0-9@_-])(?::\\d{2,5})?(?:[/?#][^\\s<>\"“”‘’«»]*)?")

  // Digits in groups, with one separator between them; what they are is decided after.
  private val PHONE = Regex("(?<![\\p{L}\\d+./-])(?:\\+\\d{1,3}[ .-]?|\\(\\+?\\d{1,4}\\)[ .-]?)?(?:\\(0\\d{0,3}\\)[ .-]?)?\\d(?:[ .-]?\\d){6,13}(?![\\p{L}\\d]|[./-]\\d)")
  private val PHONE_LABEL = Regex("(?i)(?:điện\\s*thoại|đt|sđt|tel|phone|mobile|di\\s*động|hotline|fax|zalo|call|liên\\s*hệ)[^\\p{L}\\d]{0,12}$")
  /** Words just before a number that say it is not a phone number. */
  private val NOT_PHONE = Regex("(?i)(?:mã\\s*số(?:\\s*(?:thuế|doanh\\s*nghiệp|dự\\s*án))?|mst|tax\\s*(?:code|id)|cccd|cmnd|căn\\s*cước|hộ\\s*chiếu|passport|số\\s*(?:tài\\s*khoản|tk|hồ\\s*sơ|hợp\\s*đồng|hóa\\s*đơn|đơn|seri(?:al)?)|stk|account|order|invoice|isbn|issn|ref|serial|mã\\s*(?:đơn|vận\\s*đơn|hồ\\s*sơ|khách\\s*hàng))[^\\p{L}\\d]{0,12}$")

  // Vietnamese mobile prefixes (after the 2018 change of numbering) and landline area codes.
  private val MOBILE = Regex("0(?:3[2-9]|5[25689]|7[06-9]|8[1-9]|9[0-46-9])\\d{7}")
  private val AREA = setOf(
    "203", "204", "205", "206", "207", "208", "209", "210", "211", "212", "213", "214", "215", "216", "218", "219", "220", "221", "222", "225", "226", "227", "228", "229",
    "232", "233", "234", "235", "236", "237", "238", "239", "251", "252", "254", "255", "256", "257", "258", "259", "260", "261", "262", "263", "269", "270", "271", "272",
    "273", "274", "275", "276", "277", "290", "291", "292", "293", "294", "296", "297", "299",
  )

  private val DATE_VI = Regex("(?iu)ngày\\s+(\\d{1,2})\\s+tháng\\s+(\\d{1,2})\\s+năm\\s+(\\d{4})(?!\\d)")
  private val DATE_DMY = Regex("(?<![\\d./-])(\\d{1,2})([/.-])(\\d{1,2})\\2(\\d{4})(?![\\d]|[./-]\\d)")
  private val DATE_ISO = Regex("(?<![\\d./-])(\\d{4})-(\\d{2})-(\\d{2})(?![\\d]|-\\d)")

  // A Vietnamese address: a house number or a lane, then parts between commas,
  // each a name in capitals with or without its unit ("phường Đông Mai",
  // "Quận 3", "Hà Nội"), one of them a ward, district, commune, city or
  // province. A word in lower case that is not a unit ends it: what follows is
  // the sentence. Names may wrap to the next line, but not into a label ("Điện thoại:").
  private const val WORD = "(?-i:\\p{Lu}\\p{L}*|\\d{1,3}[A-Z]?)(?![\\p{L}\\d])"
  private const val NAME = "$WORD(?:(?:[ \\t\\u00A0]+|\\s*[\\r\\n]+\\s*(?!\\p{L}+(?:[ ]+\\p{L}+){0,2}\\s*:))$WORD){0,5}"
  private const val ADMIN_UNIT = "(?:phường|p\\.|quận|q\\.|huyện|h\\.|xã|x\\.|thị\\s*xã|tx\\.|thị\\s*trấn|tt\\.|thành\\s*phố|tp\\.?|tỉnh|phuong|quan|huyen|thanh\\s*pho)"
  private const val STREET_UNIT = "(?:đường|phố|ngõ|ngách|hẻm|kiệt|đại\\s*lộ|quốc\\s*lộ|khu\\s*phố|khu|tổ\\s*dân\\s*phố|tổ|thôn|xóm|ấp|lô|duong|pho)"
  private const val NUMBER = "\\d{1,4}[A-Za-z]?(?:/\\d{1,4}[A-Za-z]?){0,4}(?:\\s*[-–]\\s*\\d{1,4}[A-Za-z]?)?"
  private val ADDRESS = Regex(
    "(?i)(?<![\\p{L}\\d.,/-])(?:(?:số\\s*(?:nhà\\s*)?)?$NUMBER,?\\s+(?:$STREET_UNIT\\s+)?$NAME|$STREET_UNIT\\s+$NAME)" +
      "(?:\\s*,\\s*(?:(?:$ADMIN_UNIT|$STREET_UNIT)\\s*)?$NAME){1,7}",
  )
  private val ADMIN = Regex("(?i),\\s*$ADMIN_UNIT\\s*[\\p{L}\\d]")

  /** Trailing punctuation belongs to the sentence; so does a closing bracket that was not opened inside. */
  private fun trimUrl(s: String): String {
    var v = s
    while (v.isNotEmpty()) {
      val c = v.last()
      val drop = c in ".,;:!?…'\"*_~" || (c == ')' && v.count { it == ')' } > v.count { it == '(' }) ||
        (c == ']' && v.count { it == ']' } > v.count { it == '[' }) || (c == '}' && v.count { it == '}' } > v.count { it == '{' })
      if (!drop) break
      v = v.dropLast(1)
    }
    return v
  }

  private fun validHost(host: String): Boolean {
    val labels = host.split('.')
    return host.length <= 253 && labels.size >= 2 && labels.all { LABEL.matches(it) } && labels.last().length >= 2 && labels.last().any(Char::isLetter)
  }

  private fun hostOf(url: String) = url.substringAfter("://").substringBefore('/').substringBefore('?').substringBefore('#').substringAfterLast('@').substringBefore(':')

  /** The number as dialed, or null when its digits are not a phone number. */
  fun phone(raw: String, labelled: Boolean): String? {
    // "+84 (0)24…": the 0 in brackets is only dialed inside the country.
    val plus = raw.trimStart(' ', '(').startsWith("+")
    var d = (if (plus) raw.replace(Regex("\\(0\\)"), "") else raw).filter(Char::isDigit)
    if (plus) {
      if (!d.startsWith("84")) return if (d.length in 8..15 && (labelled || raw.any { !it.isDigit() && it != '+' })) "+$d" else null
      d = "0" + d.drop(2).removePrefix("0")
    } else if (d.startsWith("0084")) d = "0" + d.drop(4).removePrefix("0")
    else if (d.startsWith("84") && d.length == 11 && labelled) d = "0" + d.drop(2)
    val ok = MOBILE.matches(d) ||
      // Hà Nội 024 and Hồ Chí Minh 028 have eight digits after the area code, the others seven.
      (d.startsWith("024") || d.startsWith("028")) && d.length == 11 && d[3] in '2'..'8' ||
      d.length == 11 && d.startsWith("02") && d.substring(1, 4) in AREA ||
      (d.startsWith("1800") || d.startsWith("1900")) && d.length in listOf(8, 10)
    if (!ok) return null
    return if (plus) "+84" + d.drop(1) else d
  }

  fun find(s: String): List<Found> {
    val taken = BooleanArray(s.length)
    val out = ArrayList<Found>()
    fun add(kind: String, start: Int, end: Int, value: String) {
      if (start >= end || (start until end).any { taken[it] }) return
      for (i in start until end) taken[i] = true
      out += Found(kind, value, start, end)
    }

    for (m in EMAIL.findAll(s)) if (!m.value.contains("..") && validHost(m.value.substringAfter('@'))) add("email", m.range.first, m.range.last + 1, m.value)
    for (m in URL_FULL.findAll(s)) {
      val v = trimUrl(m.value)
      if (validHost(hostOf(v))) add("uri", m.range.first, m.range.first + v.length, LinkSafety.normalize(v))
    }
    for (m in URL_BARE.findAll(s)) {
      val v = trimUrl(m.value)
      val host = hostOf(v)
      // Lower-case endings only: "Ninh.Vn" or "end.Com" is a missing space between sentences.
      val tld = host.substringAfterLast('.')
      if (tld in BARE_TLDS && validHost(host) && host.substringBeforeLast('.').any(Char::isLetter)) add("uri", m.range.first, m.range.first + v.length, LinkSafety.normalize(v))
    }

    fun date(start: Int, end: Int, y: String, mo: String, d: String) {
      val date = try {
        LocalDate.of(y.toInt(), mo.toInt(), d.toInt())
      } catch (_: Exception) {
        return // 31/02, month 13
      }
      if (date.year in 1900..2100) add("date", start, end, date.toString())
    }
    for (m in DATE_VI.findAll(s)) date(m.range.first, m.range.last + 1, m.groupValues[3], m.groupValues[2], m.groupValues[1])
    for (m in DATE_DMY.findAll(s)) date(m.range.first, m.range.last + 1, m.groupValues[4], m.groupValues[3], m.groupValues[1])
    for (m in DATE_ISO.findAll(s)) date(m.range.first, m.range.last + 1, m.groupValues[1], m.groupValues[2], m.groupValues[3])

    for (m in PHONE.findAll(s)) {
      val before = s.substring(maxOf(0, m.range.first - 40), m.range.first)
      if (NOT_PHONE.containsMatchIn(before)) continue
      val v = phone(m.value, PHONE_LABEL.containsMatchIn(before)) ?: continue
      add("phone", m.range.first, m.range.last + 1, v)
    }

    for (m in ADDRESS.findAll(s)) {
      if (ADMIN.containsMatchIn(m.value)) add("address", m.range.first, m.range.last + 1, m.value.replace(Regex("\\s+"), " ").trim())
    }
    return out.sortedBy { it.start }
  }
}
