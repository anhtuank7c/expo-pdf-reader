package expo.modules.pdfreader

import java.net.IDN
import java.net.URI
import java.util.Locale

/**
 * Checks a link before the reader opens it, on the phone, from the link
 * alone. The server adds its block list and Google Safe Browsing
 * (/v1/links/check); this catches what a link gives away by its form:
 *
 *  - danger (not opened without the reader insisting): schemes that run code
 *    or open apps or files (javascript:, intent:, file:, content:, data:…),
 *    an address hidden behind "user@" (https://bank.vn@evil.example), a host
 *    mixing alphabets (Cyrillic "а" for Latin "a"), text that shows one
 *    domain while the link goes to another, apps and programs to download;
 *  - caution: http without encryption, an IP address, punycode, a link
 *    shortener, an unusual port, a top-level domain much used for abuse,
 *    a name that looks like a bank, wallet or government site but is not
 *    on its domain;
 *  - safe: none of these (which does not prove a site is honest).
 */
object LinkSafety {
  private val OPENABLE = setOf("http", "https", "mailto", "tel")

  private val SHORTENERS = setOf(
    "bit.ly", "tinyurl.com", "t.co", "goo.gl", "is.gd", "ow.ly", "cutt.ly", "rb.gy", "shorturl.at",
    "tiny.cc", "bom.so", "s.id", "t.ly", "rebrand.ly", "buff.ly", "lnkd.in", "v.gd", "tinyurl.vn",
    // QR code services that redirect: the code shows their address, not where it goes.
    "me-qr.com", "qrco.de", "qr.page", "qrfy.io", "qr.io", "scnv.io",
  )

  private val RISKY_TLDS = setOf(
    "zip", "mov", "top", "xyz", "click", "link", "work", "gq", "tk", "ml", "cf", "ga", "cyou", "rest",
    "country", "kim", "loan", "men", "icu", "monster", "buzz", "cam", "sbs", "quest",
  )

  /** Second-level domains under which names are registered (example.com.vn). */
  private val SECOND_LEVEL = setOf(
    "com.vn", "net.vn", "org.vn", "edu.vn", "gov.vn", "ac.vn", "info.vn", "biz.vn", "name.vn", "pro.vn", "health.vn", "int.vn",
    "co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "co.jp", "co.kr", "com.sg", "com.cn", "com.br", "co.in",
  )

  /** Names worth impersonating, and the domains that really are theirs. */
  private val BRANDS = mapOf(
    "vietcombank" to setOf("vietcombank.com.vn"),
    "techcombank" to setOf("techcombank.com.vn", "techcombank.com"),
    "vietinbank" to setOf("vietinbank.vn"),
    "bidv" to setOf("bidv.com.vn"),
    "agribank" to setOf("agribank.com.vn"),
    "mbbank" to setOf("mbbank.com.vn"),
    "tpbank" to setOf("tpb.vn", "tpbank.com.vn"),
    "vpbank" to setOf("vpbank.com.vn"),
    "sacombank" to setOf("sacombank.com.vn"),
    "momo" to setOf("momo.vn"),
    "zalopay" to setOf("zalopay.vn"),
    "vnpay" to setOf("vnpay.vn"),
    "shopee" to setOf("shopee.vn", "shopee.com"),
    "lazada" to setOf("lazada.vn", "lazada.com"),
    "zalo" to setOf("zalo.me", "zalo.vn", "zaloapp.com"),
    "facebook" to setOf("facebook.com", "fb.com", "fb.me"),
    "google" to setOf("google.com", "google.com.vn", "goo.gl", "youtube.com"),
    "apple" to setOf("apple.com", "icloud.com"),
    "microsoft" to setOf("microsoft.com", "live.com", "office.com"),
    "paypal" to setOf("paypal.com"),
    "vneid" to setOf("vneid.gov.vn"),
    "dichvucong" to setOf("dichvucong.gov.vn"),
    "thuedientu" to setOf("thuedientu.gdt.gov.vn", "gdt.gov.vn"),
    "baohiemxahoi" to setOf("baohiemxahoi.gov.vn"),
  )

  private val NUMBER = Regex("\\d+|0x[0-9a-f]*")

  private val DOWNLOAD_DANGER = setOf("apk", "exe", "msi", "bat", "cmd", "scr", "com", "jar", "vbs", "ps1", "dmg", "pkg")

  /** Why a link is suspicious: a stable `code` and its `params` for the app's own words, and the English `text`. */
  data class Reason(val code: String, val text: String, val params: Map<String, String>) {
    constructor(code: String, text: String, vararg params: Pair<String, String>) : this(code, text, params.toMap())
  }

  data class Verdict(val level: String, val reasons: List<Reason>, val scheme: String, val host: String?, val shownHost: String?)

  fun analyze(raw: String, shownText: String? = null): Verdict {
    val reasons = ArrayList<Reason>()
    var danger = false
    var caution = false
    val url = normalize(raw)
    val scheme = url.substringBefore(':', "").lowercase(Locale.ROOT)
    if (scheme !in OPENABLE) {
      return Verdict("danger", listOf(Reason("scheme", "“$scheme:” links can run code or open apps and files", "scheme" to scheme)), scheme, null, null)
    }
    if (scheme == "tel") return Verdict("safe", emptyList(), scheme, null, null)
    if (scheme == "mailto") {
      val domain = url.substringAfter('@', "").substringBefore('?').lowercase(Locale.ROOT)
      val v = hostChecks(domain)
      // Some mail apps attach a file of the phone that the link names: it is
      // left out when the link is opened (forOpening), and said here.
      if (mailAttachments(url)) {
        return Verdict("danger", v.second + Reason("attach", "The email would attach a file from this phone"), scheme, domain, null)
      }
      return Verdict(v.first, v.second, scheme, domain, null)
    }
    // Before the host becomes ASCII: that is where ß turns into "ss".
    val written = url.substringAfter("://", "").substringBefore('/').substringBefore('?').substringBefore('#').substringAfterLast('@')
    if (hasDeviation(written)) return Verdict("danger", listOf(DEVIATION), scheme, written.lowercase(Locale.ROOT), null)
    val uri = try {
      URI(asciiHost(url))
    } catch (_: Exception) {
      return Verdict("danger", listOf(Reason("malformed", "The address is malformed")), scheme, null, null)
    }
    // http://bank.vn@evil.example goes to evil.example.
    if (uri.rawUserInfo != null || url.substringAfter("://", "").substringBefore('/').substringBefore('?').substringBefore('#').contains('@')) {
      danger = true
      reasons += Reason("hiddenHost", "The address hides where it really goes (“…@${uri.host}”)", "host" to "${uri.host}")
    }
    val host = (uri.host ?: return Verdict("danger", listOf(Reason("noHost", "The address has no host")), scheme, null, null)).lowercase(Locale.ROOT).trimEnd('.')
    if (scheme == "http") {
      caution = true
      reasons += Reason("http", "Not encrypted (http)")
    }
    if (uri.port != -1 && uri.port != 80 && uri.port != 443) {
      caution = true
      reasons += Reason("port", "Unusual port ${uri.port}", "port" to "${uri.port}")
    }
    val (hostLevel, hostReasons) = hostChecks(host)
    reasons += hostReasons
    if (hostLevel == "danger") danger = true else if (hostLevel == "caution") caution = true
    // Apps and programs to install.
    val ext = (uri.path ?: "").substringAfterLast('/').substringAfterLast('.', "").lowercase(Locale.ROOT)
    if (ext in DOWNLOAD_DANGER) {
      danger = true
      reasons += Reason("download", "Downloads a program or an app (.$ext)", "ext" to ext)
    }
    // The text on the page says one domain, the link goes to another.
    var shownHost: String? = null
    if (shownText != null) {
      shownHost = hostIn(shownText)
      if (shownHost != null && registered(shownHost) != registered(host)) {
        danger = true
        reasons += Reason("shownMismatch", "The page shows “$shownHost” but the link goes to “$host”", "shown" to shownHost, "host" to host)
      }
    }
    val level = if (danger) "danger" else if (caution) "caution" else "safe"
    return Verdict(level, reasons, scheme, host, shownHost)
  }

  private fun hostChecks(host: String): Pair<String, List<Reason>> {
    val reasons = ArrayList<Reason>()
    var danger = false
    var caution = false
    if (host.isEmpty()) return "danger" to listOf(Reason("noAddress", "No address"))
    // ß, ς and the zero-width joiners are where IDNA2003 (java.net.IDN, used
    // here) and browsers (UTS 46) part: "faß.de" is checked as fass.de but
    // opens xn--fa-hia.de. Such a name is not checked as anything: danger.
    if (hasDeviation(host)) return "danger" to listOf(DEVIATION)
    val ascii = try {
      IDN.toASCII(host, IDN.ALLOW_UNASSIGNED).lowercase(Locale.ROOT)
    } catch (_: Exception) {
      return "danger" to listOf(Reason("malformed", "The address is malformed"))
    }
    val unicode = try {
      IDN.toUnicode(ascii)
    } catch (_: Exception) {
      ascii
    }
    // Browsers read a last part that is a number (3232235777, 0xC0A80101, 192.168.257) as an IP address.
    if (NUMBER.matches(ascii.trimEnd('.').substringAfterLast('.')) || ascii.startsWith("[") || ascii.contains(':')) {
      caution = true
      reasons += Reason("ipAddress", "A bare IP address instead of a name")
    }
    if (ascii.split('.').any { it.startsWith("xn--") }) {
      caution = true
      reasons += Reason("international", "International characters in the name (shown as “$unicode”)", "name" to unicode)
      if (mixedScripts(unicode)) {
        danger = true
        reasons += Reason("mixedScripts", "The name mixes alphabets, a common way to imitate a known site")
      }
    }
    val reg = registered(ascii)
    if (reg in SHORTENERS || ascii in SHORTENERS) {
      caution = true
      reasons += Reason("shortener", "A shortened link: where it leads is hidden")
    }
    val tld = ascii.substringAfterLast('.')
    if (tld in RISKY_TLDS) {
      caution = true
      reasons += Reason("riskyTld", "“.$tld” addresses are often used for scams", "tld" to tld)
    }
    if (ascii.length > 60 || ascii.count { it == '.' } > 4) {
      caution = true
      reasons += Reason("long", "An unusually long address")
    }
    // A bank, wallet or public service name outside its own domains.
    // Every word of the name: vietcornbank-xacthuc.top has "vietcornbank".
    val words = ascii.split('.', '-').filter { it.length >= 4 }
    for ((brand, domains) in BRANDS) {
      val official = domains.any { ascii == it || ascii.endsWith(".$it") }
      if (official) continue
      val mentions = ascii.contains(brand)
      // vietcornbank, techcombanks: a letter or two away from the real name.
      val looksLike = words.any { w -> w.length >= 5 && w != brand && distance(w, brand) <= (if (brand.length >= 8) 2 else 1) }
      if (mentions || looksLike) {
        caution = true
        reasons += Reason("lookalike", "Looks like ${brand.replaceFirstChar { it.uppercase() }} but is not its site (${domains.first()})", "brand" to brand.replaceFirstChar { it.uppercase() }, "site" to domains.first())
        break
      }
    }
    return (if (danger) "danger" else if (caution) "caution" else "safe") to reasons
  }

  /** The registered domain: example.com.vn for a.b.example.com.vn. */
  fun registered(host: String): String {
    val parts = host.lowercase(Locale.ROOT).trimEnd('.').split('.')
    if (parts.size <= 2) return parts.joinToString(".")
    val last2 = parts.takeLast(2).joinToString(".")
    return if (last2 in SECOND_LEVEL) parts.takeLast(3).joinToString(".") else last2
  }

  /** The URL with its host in ASCII (punycode): java.net.URI reads no other. */
  private fun asciiHost(url: String): String {
    val m = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*://)([^/?#]*)(.*)$").find(url) ?: return url
    val (scheme, authority, rest) = m.destructured
    val user = authority.substringBeforeLast('@', "")
    val hostPort = authority.substringAfterLast('@')
    val host = hostPort.substringBefore(':')
    val port = hostPort.substring(host.length)
    val ascii = try {
      IDN.toASCII(host, IDN.ALLOW_UNASSIGNED)
    } catch (_: Exception) {
      return url
    }
    return scheme + (if (user.isNotEmpty()) "$user@" else "") + ascii + port + rest
  }

  private fun hasDeviation(host: String) = host.any { it == '\u00DF' || it == '\u03C2' || it == '\u200C' || it == '\u200D' }
  private val DEVIATION = Reason("deviation", "The name has letters (ß, ς) that browsers read differently from this check")

  private val ATTACH = Regex("(?i)(^|[?&])(attach|attachment|attachments)=")
  private fun mailAttachments(url: String) = ATTACH.containsMatchIn(url.substringAfter('?', ""))

  /** The URL as it is opened: a mailto: without parameters that attach files. */
  fun forOpening(url: String): String {
    if (!url.startsWith("mailto:", ignoreCase = true) || !url.contains('?')) return url
    val kept = url.substringAfter('?').split('&').filterNot { ATTACH.containsMatchIn("?$it") }
    return url.substringBefore('?') + if (kept.isEmpty()) "" else "?" + kept.joinToString("&")
  }

  /** "https://…" or "www.…" or a bare domain: an openable URL. */
  fun normalize(raw: String): String {
    val s = raw.trim().replace(Regex("[\\s\\u200B-\\u200D\\uFEFF]"), "")
    return when {
      Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:").containsMatchIn(s) -> s
      s.contains('@') && !s.contains('/') -> "mailto:$s"
      else -> "https://$s"
    }
  }

  private fun hostIn(text: String): String? {
    val m = Regex("(?i)(?:https?://)?((?:[a-z0-9-]+\\.)+[a-z]{2,})").find(text.trim()) ?: return null
    return m.groupValues[1].lowercase(Locale.ROOT)
  }

  private fun mixedScripts(s: String): Boolean {
    val scripts = HashSet<Character.UnicodeScript>()
    for (c in s) {
      if (!c.isLetter()) continue
      val script = Character.UnicodeScript.of(c.code)
      if (script != Character.UnicodeScript.COMMON && script != Character.UnicodeScript.INHERITED) scripts += script
    }
    return scripts.size > 1
  }

  private fun distance(a: String, b: String): Int {
    val d = Array(a.length + 1) { IntArray(b.length + 1) }
    for (i in 0..a.length) d[i][0] = i
    for (j in 0..b.length) d[0][j] = j
    for (i in 1..a.length) for (j in 1..b.length) {
      d[i][j] = minOf(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + if (a[i - 1] == b[j - 1]) 0 else 1)
    }
    return d[a.length][b.length]
  }

  fun toMap(v: Verdict) = mapOf("level" to v.level, "reasons" to v.reasons.map { it.text }, "details" to v.reasons.map { mapOf("code" to it.code, "params" to it.params) }, "scheme" to v.scheme, "host" to v.host, "shownHost" to v.shownHost)
}
