import Foundation

/// A minimal ASN.1 reader and DER writer: enough for CMS signatures in PDFs
/// (reading what signers produce, BER indefinite lengths included, and
/// writing our own). Not a general ASN.1 library.
enum Der {
  static let integerTag = 0x02
  static let bitString = 0x03
  static let octetString = 0x04
  static let null = 0x05
  static let oidTag = 0x06
  static let utf8 = 0x0C
  static let printable = 0x13
  static let ia5 = 0x16
  static let utcTime = 0x17
  static let generalizedTime = 0x18
  static let bmp = 0x1E
  static let sequence = 0x30
  static let setTag = 0x31

  struct Malformed: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
  }

  /// One element: `tag` is the first identifier byte (class, constructed, number < 31).
  final class El {
    let buf: [UInt8]
    let tag: Int
    let start: Int
    let contentStart: Int
    let end: Int
    let indefinite: Bool
    private var parsed: [El]?

    init(buf: [UInt8], tag: Int, start: Int, contentStart: Int, end: Int, indefinite: Bool) {
      self.buf = buf
      self.tag = tag
      self.start = start
      self.contentStart = contentStart
      self.end = end
      self.indefinite = indefinite
    }

    var constructed: Bool { tag & 0x20 != 0 }
    var contextNumber: Int { tag & 0xC0 == 0x80 ? tag & 0x1F : -1 }
    private var contentEnd: Int { indefinite ? end - 2 : end }
    /// Content bytes (for an indefinite length, without the end-of-contents marker).
    var value: [UInt8] { Array(buf[contentStart..<contentEnd]) }
    /// The whole element as encoded.
    var raw: [UInt8] { Array(buf[start..<end]) }

    func children() throws -> [El] {
      if let parsed { return parsed }
      let list = constructed ? try Der.parseAll(buf, contentStart, contentEnd) : []
      parsed = list
      return list
    }

    func at(_ i: Int) throws -> El {
      let c = try children()
      guard i >= 0, i < c.count else { throw Malformed("a missing element") }
      return c[i]
    }

    func child(_ contextTag: Int) throws -> El? { try children().first { $0.contextNumber == contextTag } }
    func oid() -> String { Der.oidString(value) }

    /// A two's complement integer in its shortest form: equal integers have equal bytes.
    func bigInt() throws -> [UInt8] {
      var v = value[...]
      guard !v.isEmpty else { throw Malformed("an empty integer") }
      while v.count > 1, let a = v.first {
        let next = v[v.startIndex + 1]
        guard (a == 0 && next < 0x80) || (a == 0xFF && next >= 0x80) else { break }
        v = v.dropFirst()
      }
      return Array(v)
    }

    /// Text of a string type (UTF8, Printable, IA5, BMP…).
    func string() -> String {
      switch tag {
      case Der.bmp: return String(bytes: value.count % 2 == 0 ? value : Array(value.dropLast()), encoding: .utf16BigEndian) ?? ""
      case Der.utf8: return String(decoding: value, as: UTF8.self)
      default: return Der.latin1(value)
      }
    }
  }

  static func latin1<S: Sequence>(_ b: S) -> String where S.Element == UInt8 {
    var s = String.UnicodeScalarView()
    for x in b { s.append(Unicode.Scalar(x)) }
    return String(s)
  }

  static func parse(_ buf: [UInt8]) throws -> El { try parseAt(buf, 0, buf.count, 0) }

  fileprivate static func parseAll(_ buf: [UInt8], _ from: Int, _ to: Int) throws -> [El] {
    var out: [El] = []
    var i = from
    while i < to {
      // End-of-contents of an indefinite length: the caller stops here.
      if buf[i] == 0 && i + 1 < to && buf[i + 1] == 0 { break }
      let el = try parseAt(buf, i, to, 0)
      out.append(el)
      i = el.end
    }
    return out
  }

  private static func parseAt(_ buf: [UInt8], _ offset: Int, _ limit: Int, _ depth: Int) throws -> El {
    guard depth < 64 else { throw Malformed("elements nested too deep") }
    var i = offset
    func next() throws -> Int {
      guard i >= 0, i < limit, i < buf.count else { throw Malformed("element overruns its parent") }
      defer { i += 1 }
      return Int(buf[i])
    }
    let tag = try next()
    if tag & 0x1F == 0x1F { throw Malformed("high tag numbers are not supported") }
    var len = try next()
    if len == 0x80 {
      // Indefinite length (BER): children until 00 00.
      if tag & 0x20 == 0 { throw Malformed("indefinite length on a primitive") }
      var j = i
      while true {
        if j + 1 >= limit { throw Malformed("unterminated indefinite length") }
        if buf[j] == 0 && buf[j + 1] == 0 { break }
        j = try parseAt(buf, j, limit, depth + 1).end
      }
      return El(buf: buf, tag: tag, start: offset, contentStart: i, end: j + 2, indefinite: true)
    }
    if len & 0x80 != 0 {
      let n = len & 0x7F
      if n == 0 || n > 4 { throw Malformed("unsupported length") }
      len = 0
      for _ in 0..<n { len = (len << 8) | (try next()) }
    }
    if len > limit - i { throw Malformed("element overruns its parent") }
    return El(buf: buf, tag: tag, start: offset, contentStart: i, end: i + len, indefinite: false)
  }

  static func oidString(_ v: [UInt8]) -> String {
    var parts: [UInt64] = []
    var n: UInt64 = 0
    for b in v {
      n = (n << 7) | UInt64(b & 0x7F)
      if b & 0x80 == 0 {
        if parts.isEmpty {
          let first: UInt64 = n < 40 ? 0 : n < 80 ? 1 : 2
          parts.append(first)
          parts.append(n &- first &* 40)
        } else {
          parts.append(n)
        }
        n = 0
      }
    }
    return parts.map { String($0) }.joined(separator: ".")
  }

  // MARK: - writer

  static func tlv(_ tag: Int, _ content: [UInt8]) -> [UInt8] {
    var out: [UInt8] = [UInt8(truncatingIfNeeded: tag)]
    out.reserveCapacity(content.count + 6)
    let n = content.count
    func byte(_ shift: Int) -> UInt8 { UInt8(truncatingIfNeeded: n >> shift) }
    if n < 0x80 { out.append(byte(0)) }
    else if n < 0x100 { out += [0x81, byte(0)] }
    else if n < 0x10000 { out += [0x82, byte(8), byte(0)] }
    else if n < 0x1000000 { out += [0x83, byte(16), byte(8), byte(0)] }
    else { out += [0x84, byte(24), byte(16), byte(8), byte(0)] }
    return out + content
  }

  static func seq(_ items: [UInt8]...) -> [UInt8] { tlv(sequence, Array(items.joined())) }
  /// A DER SET OF: elements sorted by their encoding.
  static func set(_ items: [UInt8]...) -> [UInt8] { tlv(setTag, sorted(items)) }
  /// [n] IMPLICIT, constructed: the content of a SET OF, sorted, under a context tag.
  static func implicitSet(_ n: Int, _ items: [[UInt8]]) -> [UInt8] { tlv(0xA0 | n, sorted(items)) }
  /// [n] EXPLICIT.
  static func explicit(_ n: Int, _ inner: [UInt8]) -> [UInt8] { tlv(0xA0 | n, inner) }
  static func octets(_ v: [UInt8]) -> [UInt8] { tlv(octetString, v) }
  /// An integer from its two's complement bytes.
  static func integer(_ v: [UInt8]) -> [UInt8] { tlv(integerTag, v) }
  static func nul() -> [UInt8] { [UInt8(null), 0] }

  static func oid(_ dotted: String) -> [UInt8] {
    let p = dotted.split(separator: ".").map { UInt64($0) ?? 0 }
    guard p.count >= 2 else { return tlv(oidTag, []) }
    var out: [UInt8] = []
    func base128(_ v: UInt64) {
      var bytes: [UInt8] = []
      var x = v
      repeat {
        bytes.insert(UInt8(x & 0x7F), at: 0)
        x >>= 7
      } while x > 0
      for (i, b) in bytes.enumerated() { out.append(i < bytes.count - 1 ? b | 0x80 : b) }
    }
    base128(p[0] * 40 + p[1])
    p.dropFirst(2).forEach(base128)
    return tlv(oidTag, out)
  }

  private static func sorted(_ items: [[UInt8]]) -> [UInt8] {
    Array(items.sorted { $0.lexicographicallyPrecedes($1) }.joined())
  }
}
