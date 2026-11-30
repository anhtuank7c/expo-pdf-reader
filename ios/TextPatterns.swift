import Foundation

/**
 * Web addresses, emails, phone numbers, postal addresses and dates in plain
 * text. A shape alone is not enough ("README.md" looks like a site, a tax code
 * like a phone number), so every match is then checked by the rules of its
 * kind; when in doubt it is left out, since a wrong underline is worse than a
 * missing one.
 */
enum TextPatterns {
  /// `start` and `end` (exclusive) are UTF-16 indexes.
  struct Found: Equatable {
    let kind: String
    let value: String
    let start: Int
    let end: Int
  }

  // Top-level domains a bare name (no http, no www) may end with. Not names
  // that are also file types or common words (md, py, sh, zip, rs, so, pl, in…).
  private static let bareTlds: Set<String> = ["vn", "com", "net", "org", "gov", "edu", "info", "biz", "io", "app", "dev", "asia", "shop", "store", "online", "site", "tech", "cloud", "ai", "uk", "jp", "kr", "sg", "au", "fr", "de", "eu", "us", "ca"]
  private static let labelRx = Rx("[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")

  private static let email = Rx("(?<![A-Za-z0-9._%+-])[A-Za-z0-9](?:[A-Za-z0-9._%+-]{0,62}[A-Za-z0-9_+-])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,24}(?![A-Za-z0-9@-])")
  private static let urlFull = Rx("(?i)(?<![A-Za-z0-9@])(?:https?://|www\\.)[^\\s<>\"“”‘’«»\\u0000-\\u001F]+")
  private static let urlBare = Rx("(?<![A-Za-z0-9@._/\\\\-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,24}(?![A-Za-z0-9@_-])(?::\\d{2,5})?(?:[/?#][^\\s<>\"“”‘’«»]*)?")

  // Digits in groups, with one separator between them; what they are is decided after.
  private static let phoneRx = Rx("(?<![\\p{L}\\d+./-])(?:\\+\\d{1,3}[ .-]?|\\(\\+?\\d{1,4}\\)[ .-]?)?(?:\\(0\\d{0,3}\\)[ .-]?)?\\d(?:[ .-]?\\d){6,13}(?![\\p{L}\\d]|[./-]\\d)")
  private static let phoneLabel = Rx("(?i)(?:điện\\s*thoại|đt|sđt|tel|phone|mobile|di\\s*động|hotline|fax|zalo|call|liên\\s*hệ)[^\\p{L}\\d]{0,12}$")
  /// Words just before a number that say it is not a phone number.
  private static let notPhone = Rx("(?i)(?:mã\\s*số(?:\\s*(?:thuế|doanh\\s*nghiệp|dự\\s*án))?|mst|tax\\s*(?:code|id)|cccd|cmnd|căn\\s*cước|hộ\\s*chiếu|passport|số\\s*(?:tài\\s*khoản|tk|hồ\\s*sơ|hợp\\s*đồng|hóa\\s*đơn|đơn|seri(?:al)?)|stk|account|order|invoice|isbn|issn|ref|serial|mã\\s*(?:đơn|vận\\s*đơn|hồ\\s*sơ|khách\\s*hàng))[^\\p{L}\\d]{0,12}$")

  // Vietnamese mobile prefixes (after the 2018 change of numbering) and landline area codes.
  private static let mobile = Rx("0(?:3[2-9]|5[25689]|7[06-9]|8[1-9]|9[0-46-9])\\d{7}")
  private static let area: Set<String> = [
    "203", "204", "205", "206", "207", "208", "209", "210", "211", "212", "213", "214", "215", "216", "218", "219", "220", "221", "222", "225", "226", "227", "228", "229",
    "232", "233", "234", "235", "236", "237", "238", "239", "251", "252", "254", "255", "256", "257", "258", "259", "260", "261", "262", "263", "269", "270", "271", "272",
    "273", "274", "275", "276", "277", "290", "291", "292", "293", "294", "296", "297", "299",
  ]

  private static let dateVi = Rx("(?i)ngày\\s+(\\d{1,2})\\s+tháng\\s+(\\d{1,2})\\s+năm\\s+(\\d{4})(?!\\d)")
  private static let dateDmy = Rx("(?<![\\d./-])(\\d{1,2})([/.-])(\\d{1,2})\\2(\\d{4})(?![\\d]|[./-]\\d)")
  private static let dateIso = Rx("(?<![\\d./-])(\\d{4})-(\\d{2})-(\\d{2})(?![\\d]|-\\d)")

  // A Vietnamese address: a house number or a lane, then parts between commas,
  // each a name in capitals with or without its unit ("phường Đông Mai",
  // "Quận 3", "Hà Nội"), one of them a ward, district, commune, city or
  // province. A word in lower case that is not a unit ends it: what follows is
  // the sentence. Names may wrap to the next line, but not into a label ("Điện thoại:").
  private static let word = "(?-i:\\p{Lu}\\p{L}*|\\d{1,3}[A-Z]?)(?![\\p{L}\\d])"
  private static let name = "\(word)(?:(?:[ \\t\\u00A0]+|\\s*[\\r\\n]+\\s*(?!\\p{L}+(?:[ ]+\\p{L}+){0,2}\\s*:))\(word)){0,5}"
  private static let adminUnit = "(?:phường|p\\.|quận|q\\.|huyện|h\\.|xã|x\\.|thị\\s*xã|tx\\.|thị\\s*trấn|tt\\.|thành\\s*phố|tp\\.?|tỉnh|phuong|quan|huyen|thanh\\s*pho)"
  private static let streetUnit = "(?:đường|phố|ngõ|ngách|hẻm|kiệt|đại\\s*lộ|quốc\\s*lộ|khu\\s*phố|khu|tổ\\s*dân\\s*phố|tổ|thôn|xóm|ấp|lô|duong|pho)"
  private static let numberPart = "\\d{1,4}[A-Za-z]?(?:/\\d{1,4}[A-Za-z]?){0,4}(?:\\s*[-–]\\s*\\d{1,4}[A-Za-z]?)?"
  private static let address = Rx(
    "(?i)(?<![\\p{L}\\d.,/-])(?:(?:số\\s*(?:nhà\\s*)?)?\(numberPart),?\\s+(?:\(streetUnit)\\s+)?\(name)|\(streetUnit)\\s+\(name))"
      + "(?:\\s*,\\s*(?:(?:\(adminUnit)|\(streetUnit))\\s*)?\(name)){1,7}")
  private static let admin = Rx("(?i),\\s*\(adminUnit)\\s*[\\p{L}\\d]")

  private static let spaces = Rx("\\s+")
  private static let zeroInBrackets = Rx("\\(0\\)")
  private static let closing = Set(".,;:!?…'\"*_~".utf16)

  /// Trailing punctuation belongs to the sentence; so does a closing bracket that was not opened inside.
  private static func trimUrl(_ s: [UInt16]) -> [UInt16] {
    var v = s
    var count: [UInt16: Int] = [:]
    for c in v { count[c, default: 0] += 1 }
    let pairs: [(UInt16, UInt16)] = [(0x28, 0x29), (0x5B, 0x5D), (0x7B, 0x7D)]
    while let c = v.last {
      guard closing.contains(c) || pairs.contains(where: { c == $0.1 && count[$0.1, default: 0] > count[$0.0, default: 0] }) else { break }
      count[c, default: 0] -= 1
      v.removeLast()
    }
    return v
  }

  private static func validHost(_ host: [UInt16]) -> Bool {
    guard host.count <= 253 else { return false }
    let labels = host.parts(".")
    guard labels.count >= 2, let last = labels.last else { return false }
    return labels.allSatisfy(labelRx.matches) && last.count >= 2 && last.contains(where: \.isLetter)
  }

  private static func hostOf(_ url: [UInt16]) -> [UInt16] {
    var s = url
    for i in s.indices.dropLast(2) where s[i] == 0x3A && s[i + 1] == 0x2F && s[i + 2] == 0x2F {
      s = Array(s[(i + 3)...])
      break
    }
    return s.before("/").before("?").before("#").afterLast("@").before(":")
  }

  /// The number as dialed, or nil when its digits are not a phone number.
  static func phone(_ raw: [UInt16], _ labelled: Bool) -> String? {
    // "+84 (0)24…": the 0 in brackets is only dialed inside the country.
    let plus = raw.first { $0 != 0x20 && $0 != 0x28 } == 0x2B
    var d = (plus ? zeroInBrackets.replace(raw, "") : raw).filter(\.isDigit)
    let local = { (n: Int) -> [UInt16] in
      let rest = Array(d.dropFirst(n))
      return [0x30] + (rest.first == 0x30 ? Array(rest.dropFirst()) : rest)
    }
    if plus {
      if !d.starts(with: "84") {
        return (8...15).contains(d.count) && (labelled || raw.contains { !$0.isDigit && $0 != 0x2B }) ? "+" + d.string : nil
      }
      d = local(2)
    } else if d.starts(with: "0084") {
      d = local(4)
    } else if d.starts(with: "84"), d.count == 11, labelled {
      d = [0x30] + d.dropFirst(2)
    }
    let ok = mobile.matches(d)
      // Hà Nội 024 and Hồ Chí Minh 028 have eight digits after the area code, the others seven.
      || (d.starts(with: "024") || d.starts(with: "028")) && d.count == 11 && (0x32...0x38).contains(d[3])
      || d.count == 11 && d.starts(with: "02") && area.contains(Array(d[1..<4]).string)
      || (d.starts(with: "1800") || d.starts(with: "1900")) && (d.count == 8 || d.count == 10)
    if !ok { return nil }
    return plus ? "+84" + Array(d.dropFirst()).string : d.string
  }

  static func phone(_ raw: String, labelled: Bool) -> String? { phone(Array(raw.utf16), labelled) }

  private static func number(_ s: [UInt16]) -> Int { s.reduce(0) { $0 * 10 + ($1.digitValue ?? 0) } }

  /// yyyy-MM-dd; nil for 31/02, month 13.
  private static func isoDate(_ y: [UInt16], _ mo: [UInt16], _ d: [UInt16]) -> String? {
    let y = number(y), mo = number(mo), d = number(d)
    guard (1900...2100).contains(y), (1...12).contains(mo) else { return nil }
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)
    guard d >= 1, d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1] else { return nil }
    return String(format: "%04d-%02d-%02d", y, mo, d)
  }

  static func find(_ text: String) -> [Found] { find(Array(text.utf16)) }

  static func find(_ s: [UInt16]) -> [Found] {
    var taken = [Bool](repeating: false, count: s.count)
    var out: [Found] = []
    func add(_ kind: String, _ start: Int, _ end: Int, _ value: String) {
      guard start < end, !taken[start..<end].contains(true) else { return }
      for i in start..<end { taken[i] = true }
      out.append(Found(kind: kind, value: value, start: start, end: end))
    }

    for m in email.all(s) {
      let v = m.text
      let doubled = zip(v, v.dropFirst()).contains { $0 == 0x2E && $1 == 0x2E }
      if !doubled, validHost(v.after("@")) { add("email", m.range.lowerBound, m.range.upperBound, v.string) }
    }
    for m in urlFull.all(s) {
      let v = trimUrl(m.text)
      if validHost(hostOf(v)) { add("uri", m.range.lowerBound, m.range.lowerBound + v.count, LinkSafety.normalize(v).string) }
    }
    for m in urlBare.all(s) {
      let v = trimUrl(m.text)
      let host = hostOf(v)
      // Lower-case endings only: "Ninh.Vn" or "end.Com" is a missing space between sentences.
      if bareTlds.contains(host.afterLast(".").string), validHost(host), host.beforeLast(".").contains(where: \.isLetter) {
        add("uri", m.range.lowerBound, m.range.lowerBound + v.count, LinkSafety.normalize(v).string)
      }
    }

    for (rx, y, mo, d) in [(dateVi, 3, 2, 1), (dateDmy, 4, 3, 1), (dateIso, 1, 2, 3)] {
      for m in rx.all(s) {
        if let date = isoDate(m.groups[y], m.groups[mo], m.groups[d]) { add("date", m.range.lowerBound, m.range.upperBound, date) }
      }
    }

    for m in phoneRx.all(s) {
      let before = Array(s[max(0, m.range.lowerBound - 40)..<m.range.lowerBound])
      if notPhone.found(before) { continue }
      if let v = phone(m.text, phoneLabel.found(before)) { add("phone", m.range.lowerBound, m.range.upperBound, v) }
    }

    for m in address.all(s) where admin.found(m.text) {
      add("address", m.range.lowerBound, m.range.upperBound, spaces.replace(m.text, " ").trimmed.string)
    }
    return out.sorted { $0.start < $1.start }
  }
}
