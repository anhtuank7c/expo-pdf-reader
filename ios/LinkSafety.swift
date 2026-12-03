import Foundation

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
enum LinkSafety {
  private static let openable: Set<String> = ["http", "https", "mailto", "tel"]

  private static let shorteners: Set<String> = [
    "bit.ly", "tinyurl.com", "t.co", "goo.gl", "is.gd", "ow.ly", "cutt.ly", "rb.gy", "shorturl.at",
    "tiny.cc", "bom.so", "s.id", "t.ly", "rebrand.ly", "buff.ly", "lnkd.in", "v.gd", "tinyurl.vn",
    // QR code services that redirect: the code shows their address, not where it goes.
    "me-qr.com", "qrco.de", "qr.page", "qrfy.io", "qr.io", "scnv.io",
  ]

  private static let riskyTlds: Set<String> = [
    "zip", "mov", "top", "xyz", "click", "link", "work", "gq", "tk", "ml", "cf", "ga", "cyou", "rest",
    "country", "kim", "loan", "men", "icu", "monster", "buzz", "cam", "sbs", "quest",
  ]

  /// Second-level domains under which names are registered (example.com.vn).
  private static let secondLevel: Set<String> = [
    "com.vn", "net.vn", "org.vn", "edu.vn", "gov.vn", "ac.vn", "info.vn", "biz.vn", "name.vn", "pro.vn", "health.vn", "int.vn",
    "co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "co.jp", "co.kr", "com.sg", "com.cn", "com.br", "co.in",
  ]

  /// Names worth impersonating, and the domains that really are theirs.
  private static let brands: [(String, [String])] = [
    ("vietcombank", ["vietcombank.com.vn"]),
    ("techcombank", ["techcombank.com.vn", "techcombank.com"]),
    ("vietinbank", ["vietinbank.vn"]),
    ("bidv", ["bidv.com.vn"]),
    ("agribank", ["agribank.com.vn"]),
    ("mbbank", ["mbbank.com.vn"]),
    ("tpbank", ["tpb.vn", "tpbank.com.vn"]),
    ("vpbank", ["vpbank.com.vn"]),
    ("sacombank", ["sacombank.com.vn"]),
    ("momo", ["momo.vn"]),
    ("zalopay", ["zalopay.vn"]),
    ("vnpay", ["vnpay.vn"]),
    ("shopee", ["shopee.vn", "shopee.com"]),
    ("lazada", ["lazada.vn", "lazada.com"]),
    ("zalo", ["zalo.me", "zalo.vn", "zaloapp.com"]),
    ("facebook", ["facebook.com", "fb.com", "fb.me"]),
    ("google", ["google.com", "google.com.vn", "goo.gl", "youtube.com"]),
    ("apple", ["apple.com", "icloud.com"]),
    ("microsoft", ["microsoft.com", "live.com", "office.com"]),
    ("paypal", ["paypal.com"]),
    ("vneid", ["vneid.gov.vn"]),
    ("dichvucong", ["dichvucong.gov.vn"]),
    ("thuedientu", ["thuedientu.gdt.gov.vn", "gdt.gov.vn"]),
    ("baohiemxahoi", ["baohiemxahoi.gov.vn"]),
  ]

  private static let downloadDanger: Set<String> = [
    "apk", "exe", "msi", "bat", "cmd", "scr", "com", "jar", "vbs", "ps1", "dmg", "pkg"
  ]

  /// Why a link is suspicious: a stable `code` and its `params` for the app's own words, and the English `text`.
  struct Reason: Equatable {
    let code: String
    let text: String
    var params: [String: String] = [:]
    init(_ code: String, _ text: String, _ params: [String: String] = [:]) { self.code = code; self.text = text; self.params = params }
  }

  struct Verdict: Equatable {
    let level: String
    let reasons: [Reason]
    let scheme: String
    var host: String?
    var shownHost: String?
  }

  private static func hasDeviation(_ host: String) -> Bool { host.unicodeScalars.contains { [0xDF, 0x3C2, 0x200C, 0x200D].contains($0.value) } }
  private static let deviation = Reason("deviation", "The name has letters (ß, ς) that browsers read differently from this check")

  private static func isAttach(_ param: Substring) -> Bool {
    let name = param.split(separator: "=", maxSplits: 1).first.map { $0.lowercased() } ?? ""
    return ["attach", "attachment", "attachments"].contains(name)
  }
  private static func mailAttachments(_ url: String) -> Bool {
    guard let q = url.split(separator: "?", maxSplits: 1).dropFirst().first else { return false }
    return q.split(separator: "&").contains(where: isAttach)
  }

  /// The URL as it is opened: a mailto: without parameters that attach files.
  static func forOpening(_ url: String) -> String {
    guard url.lowercased().hasPrefix("mailto:"), let i = url.firstIndex(of: "?") else { return url }
    let kept = url[url.index(after: i)...].split(separator: "&").filter { !isAttach($0) }
    return String(url[..<i]) + (kept.isEmpty ? "" : "?" + kept.joined(separator: "&"))
  }

  static func analyze(_ raw: String, _ shownText: String? = nil) -> Verdict {
    var reasons: [Reason] = []
    var danger = false
    var caution = false
    let url = normalize(Array(raw.utf16))
    let scheme = url.before(":", else: []).string.lowercased()
    if !openable.contains(scheme) {
      return Verdict(level: "danger", reasons: [Reason("scheme", "“\(scheme):” links can run code or open apps and files", ["scheme": scheme])], scheme: scheme)
    }
    if scheme == "tel" { return Verdict(level: "safe", reasons: [], scheme: scheme) }
    if scheme == "mailto" {
      let domain = url.after("@", else: []).before("?").string.lowercased()
      let v = hostChecks(domain)
      // Some mail apps attach a file of the phone that the link names: it is
      // left out when the link is opened (forOpening), and said here.
      if mailAttachments(url.string) {
        return Verdict(level: "danger", reasons: v.reasons + [Reason("attach", "The email would attach a file from this phone")], scheme: scheme, host: domain)
      }
      return Verdict(level: v.level, reasons: v.reasons, scheme: scheme, host: domain)
    }
    // Before the host becomes ASCII: that is where ß turns into "ss".
    let written = url.string.components(separatedBy: "://").dropFirst().first.map { a in
      String(a.prefix { !"/?#".contains($0) }.split(separator: "@").last ?? "")
    } ?? ""
    if hasDeviation(written) { return Verdict(level: "danger", reasons: [deviation], scheme: scheme, host: written.lowercased()) }
    guard let uri = JavaUri(asciiHost(url)) else {
      return Verdict(level: "danger", reasons: [Reason("malformed", "The address is malformed")], scheme: scheme)
    }
    // http://bank.vn@evil.example goes to evil.example.
    if uri.userInfo != nil || withAuthority.first(url)?.groups[2].has("@") == true {
      danger = true
      reasons.append(Reason("hiddenHost", "The address hides where it really goes (“…@\(uri.host ?? "null")”)", ["host": uri.host ?? "null"]))
    }
    guard let found = uri.host else {
      return Verdict(level: "danger", reasons: [Reason("noHost", "The address has no host")], scheme: scheme)
    }
    let host = Array(found.lowercased().utf16).dropLastWhile { $0 == 0x2E }.string
    if scheme == "http" {
      caution = true
      reasons.append(Reason("http", "Not encrypted (http)"))
    }
    if let port = uri.port, port != 80, port != 443 {
      caution = true
      reasons.append(Reason("port", "Unusual port \(port)", ["port": "\(port)"]))
    }
    let checked = hostChecks(host)
    reasons += checked.reasons
    if checked.level == "danger" { danger = true } else if checked.level == "caution" { caution = true }
    // Apps and programs to install.
    let ext = uri.path.afterLast("/").afterLast(".", else: []).string.lowercased()
    if downloadDanger.contains(ext) {
      danger = true
      reasons.append(Reason("download", "Downloads a program or an app (.\(ext))", ["ext": ext]))
    }
    // The text on the page says one domain, the link goes to another.
    var shownHost: String?
    if let shownText {
      shownHost = hostIn(shownText)
      if let shown = shownHost, registered(shown) != registered(host) {
        danger = true
        reasons.append(Reason("shownMismatch", "The page shows “\(shown)” but the link goes to “\(host)”", ["shown": shown, "host": host]))
      }
    }
    return Verdict(level: danger ? "danger" : caution ? "caution" : "safe", reasons: reasons, scheme: scheme, host: host, shownHost: shownHost)
  }

  private static let number = Rx("^([0-9]+|0x[0-9a-f]*)$")

  private static func hostChecks(_ host: String) -> (level: String, reasons: [Reason]) {
    var reasons: [Reason] = []
    var danger = false
    var caution = false
    if host.isEmpty { return ("danger", [Reason("noAddress", "No address")]) }
    // ß, ς and the zero-width joiners are where IDNA2003 (Idn, here) and
    // browsers (UTS 46) part: "faß.de" is checked as fass.de but opens
    // xn--fa-hia.de. Such a name is not checked as anything: danger.
    if hasDeviation(host) { return ("danger", [deviation]) }
    guard let encoded = Idn.toAscii(host) else { return ("danger", [Reason("malformed", "The address is malformed")]) }
    let ascii = encoded.lowercased()
    let units = Array(ascii.utf16)
    let unicode = Idn.toUnicode(ascii)
    // Browsers read a last part that is a number (3232235777, 0xC0A80101, 192.168.1.1) as an IP address.
    if number.matches(units.dropLastWhile { $0 == 0x2E }.afterLast(".")) || units.starts(with: "[") || units.has(":") {
      caution = true
      reasons.append(Reason("ipAddress", "A bare IP address instead of a name"))
    }
    if units.parts(".").contains(where: { $0.starts(with: "xn--") }) {
      caution = true
      reasons.append(Reason("international", "International characters in the name (shown as “\(unicode)”)", ["name": unicode]))
      if mixedScripts(unicode) {
        danger = true
        reasons.append(Reason("mixedScripts", "The name mixes alphabets, a common way to imitate a known site"))
      }
    }
    if shorteners.contains(registered(ascii)) || shorteners.contains(ascii) {
      caution = true
      reasons.append(Reason("shortener", "A shortened link: where it leads is hidden"))
    }
    let tld = units.afterLast(".").string
    if riskyTlds.contains(tld) {
      caution = true
      reasons.append(Reason("riskyTld", "“.\(tld)” addresses are often used for scams", ["tld": tld]))
    }
    if units.count > 60 || units.filter({ $0 == 0x2E }).count > 4 {
      caution = true
      reasons.append(Reason("long", "An unusually long address"))
    }
    // A bank, wallet or public service name outside its own domains.
    // Every word of the name: vietcornbank-xacthuc.top has "vietcornbank".
    let words = units.parts(".").flatMap { $0.parts("-") }.filter { $0.count >= 4 }
    for (brand, domains) in brands {
      if domains.contains(where: { ascii == $0 || ascii.hasSuffix(".\($0)") }) { continue }
      let name = Array(brand.utf16)
      let mentions = ascii.range(of: brand, options: .literal) != nil
      // vietcornbank, techcombanks: a letter or two away from the real name.
      let looksLike = words.contains { $0.count >= 5 && $0 != name && distance($0, name) <= (name.count >= 8 ? 2 : 1) }
      if mentions || looksLike {
        caution = true
        reasons.append(Reason("lookalike", "Looks like \(brand.prefix(1).uppercased() + brand.dropFirst()) but is not its site (\(domains[0]))", ["brand": brand.prefix(1).uppercased() + brand.dropFirst(), "site": domains[0]]))
        break
      }
    }
    return (danger ? "danger" : caution ? "caution" : "safe", reasons)
  }

  /// The registered domain: example.com.vn for a.b.example.com.vn.
  static func registered(_ host: String) -> String {
    let parts = Array(host.lowercased().utf16).dropLastWhile { $0 == 0x2E }.parts(".").map(\.string)
    if parts.count <= 2 { return parts.joined(separator: ".") }
    let last2 = parts.suffix(2).joined(separator: ".")
    return secondLevel.contains(last2) ? parts.suffix(3).joined(separator: ".") : last2
  }

  private static let withAuthority = Rx("^([a-zA-Z][a-zA-Z0-9+.-]*://)([^/?#]*)(.*)$")

  /// The URL with its host in ASCII (punycode).
  private static func asciiHost(_ url: [UInt16]) -> [UInt16] {
    guard let m = withAuthority.first(url), m.groups.count == 4 else { return url }
    let user = m.groups[2].beforeLast("@", else: [])
    let hostPort = m.groups[2].afterLast("@")
    let host = hostPort.before(":")
    guard let ascii = Idn.toAscii(host.string) else { return url }
    return m.groups[1] + (user.isEmpty ? [] : user + [0x40]) + Array(ascii.utf16) + hostPort[host.count...] + m.groups[3]
  }

  private static let invisible = Rx("[\\s\\u200B-\\u200D\\uFEFF]")
  private static let hasScheme = Rx("^[a-zA-Z][a-zA-Z0-9+.-]*:")

  /// "https://…" or "www.…" or a bare domain: an openable URL.
  static func normalize(_ raw: String) -> String { normalize(Array(raw.utf16)).string }

  static func normalize(_ raw: [UInt16]) -> [UInt16] {
    let s = invisible.replace(raw.trimmed, "")
    if hasScheme.found(s) { return s }
    if s.has("@"), !s.has("/") { return Array("mailto:".utf16) + s }
    return Array("https://".utf16) + s
  }

  private static let domain = Rx("(?i)(?:https?://)?((?:[a-z0-9-]+\\.)+[a-z]{2,})")

  private static func hostIn(_ text: String) -> String? {
    // Not all of a page: on text made for it, the search takes quadratic time.
    domain.first(Array(Array(text.utf16).trimmed.prefix(4096))).map { $0.groups[1].string.lowercased() }
  }

  /// The scripts of the Basic Multilingual Plane, those of domain names first.
  private static let scripts: [Rx] = """
    Latin Cyrillic Greek Han Hiragana Katakana Hangul Arabic Hebrew Thai Armenian Georgian Devanagari Bengali Gurmukhi Gujarati \
    Oriya Tamil Telugu Kannada Malayalam Sinhala Lao Tibetan Myanmar Ethiopic Cherokee Canadian_Aboriginal Ogham Runic Khmer \
    Mongolian Bopomofo Yi Syriac Thaana Nko Samaritan Mandaic Tagalog Hanunoo Buhid Tagbanwa Limbu Tai_Le New_Tai_Lue Buginese \
    Tai_Tham Balinese Sundanese Batak Lepcha Ol_Chiki Glagolitic Coptic Tifinagh Lisu Vai Bamum Syloti_Nagri Phags_Pa Saurashtra \
    Kayah_Li Rejang Javanese Cham Tai_Viet Meetei_Mayek
    """.split(separator: " ").map { Rx("\\p{Script=\($0)}") }
  private static let commonScript = Rx("[\\p{Script=Common}\\p{Script=Inherited}]")

  private static func mixedScripts(_ s: String) -> Bool {
    var found = Set<Int>()
    for c in Set(s.utf16) where c.isLetter && !commonScript.matches([c]) {
      found.insert(scripts.firstIndex { $0.matches([c]) } ?? -1)
    }
    return found.count > 1
  }

  private static func distance(_ a: [UInt16], _ b: [UInt16]) -> Int {
    var row = Array(0...b.count)
    for (i, x) in a.enumerated() {
      var diagonal = row[0]
      row[0] = i + 1
      for (j, y) in b.enumerated() {
        let next = min(row[j + 1] + 1, row[j] + 1, diagonal + (x == y ? 0 : 1))
        diagonal = row[j + 1]
        row[j + 1] = next
      }
    }
    return row[b.count]
  }

  /// The shape JS sees (NSNull where there is no host).
  static func toMap(_ v: Verdict) -> [String: Any] {
    ["level": v.level, "reasons": v.reasons.map(\.text), "details": v.reasons.map { ["code": $0.code, "params": $0.params] as [String: Any] }, "scheme": v.scheme, "host": v.host.map { $0 as Any } ?? NSNull(), "shownHost": v.shownHost.map { $0 as Any } ?? NSNull()]
  }
}

/**
 * An address as java.net.URI (RFC 2396, with Android's underscore in host
 * names) reads it. What it refuses is malformed, and an authority it does not
 * take for a server has no host: URLComponents forgives more.
 */
struct JavaUri {
  private(set) var userInfo: [UInt16]?
  private(set) var host: String?
  private(set) var port: Int?
  /// Percent-decoded.
  private(set) var path: [UInt16] = []

  private static func ascii(_ c: UInt16, _ others: StaticString) -> Bool {
    guard c < 0x80 else { return false }
    if c.isLetter || c.isDigit { return true }
    return others.withUTF8Buffer { $0.contains(UInt8(c)) }
  }

  /// Letters, digits, the characters listed, escapes, and (as in Java) any other that is neither a space nor a control.
  private static func legal(_ s: [UInt16], _ others: StaticString) -> Bool {
    var i = 0
    while i < s.count {
      let c = s[i]
      if c == 0x25 {
        guard i + 2 < s.count, isHex(s[i + 1]), isHex(s[i + 2]) else { return false }
        i += 3
        continue
      }
      let other = c >= 0xA0 && !c.isSpace
      if !ascii(c, others) && !other { return false }
      i += 1
    }
    return true
  }

  private static func isHex(_ c: UInt16) -> Bool { c < 0x80 && isxdigit(Int32(c)) != 0 }

  private static func decoded(_ s: [UInt16]) -> [UInt16] {
    guard s.has("%") else { return s }
    var bytes: [UInt8] = []
    let utf8 = Array(s.string.utf8)
    var i = 0
    while i < utf8.count {
      if utf8[i] == 0x25, i + 2 < utf8.count, let v = UInt8(String(decoding: utf8[(i + 1)...(i + 2)], as: UTF8.self), radix: 16) {
        bytes.append(v)
        i += 3
      } else {
        bytes.append(utf8[i])
        i += 1
      }
    }
    return Array(String(decoding: bytes, as: UTF8.self).utf16)
  }

  /// nil when malformed. `url` begins with a scheme.
  init?(_ url: [UInt16]) {
    guard let colon = url.firstIndex(of: 0x3A) else { return nil }
    var rest = Array(url[(colon + 1)...])
    if let hash = rest.firstIndex(of: 0x23) {
      guard Self.legal(Array(rest[(hash + 1)...]), ";/?:@&=+$,[]-_.!~*'()") else { return nil }
      rest = Array(rest[..<hash])
    }
    guard rest.first == 0x2F else {
      // Opaque ("https:example.com"): it has no host.
      if rest.isEmpty || !Self.legal(rest, ";/?:@&=+$,[]-_.!~*'()") { return nil }
      return
    }
    if let q = rest.firstIndex(of: 0x3F) {
      guard Self.legal(Array(rest[(q + 1)...]), ";/?:@&=+$,[]-_.!~*'()") else { return nil }
      rest = Array(rest[..<q])
    }
    if rest.count >= 2, rest[1] == 0x2F {
      let from = Array(rest[2...])
      let authority = from.before("/")
      rest = Array(from[authority.count...])
      if authority.isEmpty {
        if rest.isEmpty { return nil }
      } else if !server(authority) {
        userInfo = nil
        host = nil
        port = nil
        guard Self.legal(authority, "-_.!~*'()$,;:@&=+") else { return nil }
      }
    }
    guard Self.legal(rest, "-_.!~*'():@&=+$,;/") else { return nil }
    path = Self.decoded(rest)
  }

  private mutating func server(_ authority: [UInt16]) -> Bool {
    var s = authority
    // Escapes are for registry names only (java.net.URI allows them here next to an IPv6 address).
    if !s.has("]"), !s.allSatisfy({ Self.ascii($0, "-_.!~*'();:&=+$,@[]") }) { return false }
    if let at = s.firstIndex(of: 0x40) {
      let user = Array(s[..<at])
      guard Self.legal(user, "-_.!~*'();:&=+$,") else { return false }
      userInfo = user
      s = Array(s[(at + 1)...])
    }
    if s.first == 0x5B {
      guard let close = s.firstIndex(of: 0x5D) else { return false }
      var address = in6_addr()
      let inside = Array(s[1..<close]).before("%").string
      guard inet_pton(AF_INET6, inside, &address) == 1 else { return false }
      host = Array(s[...close]).string
      s = Array(s[(close + 1)...])
    } else {
      let name = s.before(":")
      guard Self.hostname(name) else { return false }
      host = name.string
      s = Array(s[name.count...])
    }
    guard let c = s.first else { return true }
    guard c == 0x3A else { return false }
    let digits = Array(s.dropFirst())
    if digits.isEmpty { return true }
    guard digits.allSatisfy({ $0 < 0x80 && $0.isDigit }), let p = Int32(digits.string) else { return false }
    port = Int(p)
    return true
  }

  private static func hostname(_ name: [UInt16]) -> Bool {
    var labels = name.parts(".")
    if labels.count == 4, labels.allSatisfy({ (1...3).contains($0.count) && $0.allSatisfy { $0 < 0x80 && $0.isDigit } && Int($0.string) ?? 256 <= 255 }) { return true }
    if labels.count > 1, labels.last?.isEmpty == true { labels.removeLast() }
    for l in labels {
      guard let a = l.first, let b = l.last, ascii(a, ""), ascii(b, "_"), l.allSatisfy({ ascii($0, "-_") }) else { return false }
    }
    // Of several labels, the last starts with a letter.
    return labels.count == 1 || labels.last?.first?.isLetter == true
  }
}

/// Domain names in ASCII and back (IDNA 2003, as java.net.IDN: unassigned characters allowed).
enum Idn {
  /// nil when a label is empty, too long, or holds what names cannot.
  static func toAscii(_ host: String) -> String? {
    let labels = host.unicodeScalars.split(omittingEmptySubsequences: false) { "\u{2E}\u{3002}\u{FF0E}\u{FF61}".unicodeScalars.contains($0) }
    var out: [String] = []
    for (i, l) in labels.enumerated() {
      if l.isEmpty, i > 0, i == labels.count - 1 {
        out.append("")
        continue
      }
      guard let a = label(Array(l)) else { return nil }
      out.append(a)
    }
    let s = out.joined(separator: ".")
    return s.utf8.count <= 255 ? s : nil
  }

  static func toUnicode(_ host: String) -> String {
    host.split(separator: ".", omittingEmptySubsequences: false).map { part -> String in
      let l = String(part)
      guard l.lowercased().hasPrefix("xn--"), let d = decode(Array(l.utf8.dropFirst(4))), label(d)?.lowercased() == l.lowercased() else { return l }
      return string(d)
    }.joined(separator: ".")
  }

  private static func string(_ s: [Unicode.Scalar]) -> String {
    var v = String.UnicodeScalarView()
    v.append(contentsOf: s)
    return String(v)
  }

  private static func label(_ l: [Unicode.Scalar]) -> String? {
    var s = l
    if !s.allSatisfy(\.isASCII) {
      guard s.count <= 1000, let p = prepare(s) else { return nil }
      s = p
    }
    if s.isEmpty || s.count > 63 { return nil }
    if s.allSatisfy(\.isASCII) { return string(s) }
    if string(Array(s.prefix(4))).lowercased() == "xn--" { return nil }
    guard let e = encode(s) else { return nil }
    let out = "xn--" + e
    return out.utf8.count <= 63 ? out : nil
  }

  /// Full case folding: the lower case of the upper case (ß, ſ, ς), except the dotless i, which keeps its own.
  private static func folded(_ s: [Unicode.Scalar]) -> String {
    s.map { c -> String in
      if c == "\u{131}" { return "\u{131}" }
      return c.properties.uppercaseMapping.unicodeScalars.map(\.properties.lowercaseMapping).joined()
    }.joined()
  }

  /// Nameprep (RFC 3491).
  private static func prepare(_ l: [Unicode.Scalar]) -> [Unicode.Scalar]? {
    let kept = l.filter { c in
      switch c.value {
      case 0xAD, 0x34F, 0x1806, 0x180B...0x180D, 0x200B...0x200D, 0x2060, 0xFE00...0xFE0F, 0xFEFF: return false
      default: return true
      }
    }
    let once = folded(kept).precomposedStringWithCompatibilityMapping
    let s = Array(folded(Array(once.unicodeScalars)).precomposedStringWithCompatibilityMapping.unicodeScalars)
    var rightToLeft = false, leftToRight = false
    for c in s {
      switch c.value {
      case 0x80...0x9F, 0x340, 0x341, 0x6DD, 0x70F, 0x180E, 0x200E, 0x200F, 0x2028...0x202E, 0x2060...0x206F, 0x2FF0...0x2FFB, 0xFFF9...0xFFFD,
        0x1D173...0x1D17A, 0xE0001, 0xE0020...0xE007F, 0xFDD0...0xFDEF: return nil
      default: break
      }
      if c.value & 0xFFFE == 0xFFFE || c.properties.generalCategory == .privateUse { return nil }
      if c.properties.generalCategory == .spaceSeparator, !c.isASCII { return nil }
      if isRightToLeft(c) { rightToLeft = true } else if c.properties.isAlphabetic, !c.properties.isDiacritic { leftToRight = true }
    }
    if rightToLeft, leftToRight || s.first.map(isRightToLeft) != true || s.last.map(isRightToLeft) != true { return nil }
    return s
  }

  private static func isRightToLeft(_ c: Unicode.Scalar) -> Bool {
    switch c.value {
    case 0x5BE, 0x5D0...0x5F4, 0x61B...0x64A, 0x66D...0x66F, 0x671...0x6D5, 0x6FA...0x710, 0x712...0x72F, 0x74D...0x7A5,
      0x7B1...0x7EA, 0x800...0x815, 0x840...0x858, 0x8A0...0x8C9, 0xFB1D...0xFDFC, 0xFE70...0xFEFC: return true
    default: return false
    }
  }

  /* --- punycode (RFC 3492) --- */

  private static func adapt(_ delta: Int, _ count: Int, _ first: Bool) -> Int {
    var d = first ? delta / 700 : delta / 2
    d += d / count
    var k = 0
    while d > 455 {
      d /= 35
      k += 36
    }
    return k + 36 * d / (d + 38)
  }

  private static func threshold(_ k: Int, _ bias: Int) -> Int { min(max(k - bias, 1), 26) }

  /// At most 63 characters (see `label`), so nothing here overflows.
  private static func encode(_ s: [Unicode.Scalar]) -> String? {
    let digits = Array("abcdefghijklmnopqrstuvwxyz0123456789".utf8)
    var out = s.filter(\.isASCII).map { UInt8($0.value) }
    let basic = out.count
    if basic > 0 { out.append(0x2D) }
    var n = 128, delta = 0, bias = 72, handled = basic
    while handled < s.count {
      guard let m = s.map({ Int($0.value) }).filter({ $0 >= n }).min() else { return nil }
      delta += (m - n) * (handled + 1)
      n = m
      for c in s {
        if c.value < n { delta += 1 }
        guard c.value == n else { continue }
        var q = delta
        var k = 36
        while true {
          let t = threshold(k, bias)
          if q < t { break }
          out.append(digits[t + (q - t) % (36 - t)])
          q = (q - t) / (36 - t)
          k += 36
        }
        out.append(digits[q])
        bias = adapt(delta, handled + 1, handled == basic)
        delta = 0
        handled += 1
      }
      delta += 1
      n += 1
    }
    return String(decoding: out, as: UTF8.self)
  }

  private static func decode(_ s: [UInt8]) -> [Unicode.Scalar]? {
    guard s.count <= 255, s.allSatisfy({ $0 < 0x80 }) else { return nil }
    var out: [Unicode.Scalar] = []
    var at = 0
    if let dash = s.lastIndex(of: 0x2D), dash > 0 {
      out = s[..<dash].map { Unicode.Scalar($0) }
      at = dash + 1
    }
    var n = 128, i = 0, bias = 72
    while at < s.count {
      let old = i
      var w = 1
      var k = 36
      while true {
        guard at < s.count else { return nil }
        let digit: Int
        switch s[at] {
        case 0x61...0x7A: digit = Int(s[at]) - 0x61
        case 0x41...0x5A: digit = Int(s[at]) - 0x41
        case 0x30...0x39: digit = Int(s[at]) - 0x30 + 26
        default: return nil
        }
        at += 1
        i += digit * w
        if i > 0x7FFF_FFFF { return nil }
        let t = threshold(k, bias)
        if digit < t { break }
        w *= 36 - t
        if w > 0x7FFF_FFFF { return nil }
        k += 36
      }
      let count = out.count + 1
      bias = adapt(i - old, count, old == 0)
      n += i / count
      i %= count
      guard n >= 128, let c = UInt32(exactly: n).flatMap(Unicode.Scalar.init) else { return nil }
      out.insert(c, at: i)
      i += 1
    }
    return out
  }
}
