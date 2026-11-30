import CommonCrypto
import CryptoKit
import Foundation

/// The standard security handler of an encrypted PDF that opens without a
/// password (RC4 and AES-128: V 1, 2 and 4): what is appended to the file has
/// to be encrypted like the rest. It also says what the owner allows, which
/// signing respects. Files that need a password, or use AES-256, are refused.
final class PdfCrypt {
  private let key: [UInt8]
  private let strings: String
  private let streams: String
  private let p: Int32

  /// Changing the pages.
  var canModify: Bool { p & 8 != 0 }
  /// Adding signature fields: annotations and modification (ISO 32000-1, table 22).
  var canSign: Bool { p & 32 != 0 && canModify }

  init(_ dict: PdfFile.Dict, id: [UInt8], resolve: (PdfFile.Value?) throws -> PdfFile.Value?) throws {
    let unsupported = PdfFile.Invalid("This kind of PDF encryption is not supported for signing")
    func num(_ k: String, _ or: Int32) throws -> Int32 { (try resolve(dict[k])?.long).map { Int32(truncatingIfNeeded: $0) } ?? or }
    func str(_ k: String) throws -> [UInt8] {
      guard let raw = try resolve(dict[k]) as? PdfFile.Raw else { throw unsupported }
      return PdfCrypt.decodeString(raw.raw)
    }
    guard dict["Filter"]?.name == "Standard" else { throw unsupported }
    let v = try num("V", 0)
    let r = try num("R", 2)
    p = try num("P", 0)
    func method(_ k: String) throws -> String {
      let name = dict[k]?.name ?? "Identity"
      if name == "Identity" { return "None" }
      let cf = try resolve((try resolve(dict["CF"]) as? PdfFile.Dict)?[name]) as? PdfFile.Dict
      return cf?["CFM"]?.name ?? "None"
    }
    switch v {
    case 1, 2:
      strings = "V2"
      streams = "V2"
    case 4:
      strings = try method("StrF")
      streams = try method("StmF")
    default: throw unsupported
    }
    let methods: Set<String> = ["None", "V2", "AESV2"]
    guard methods.contains(strings), methods.contains(streams) else { throw unsupported }
    let n = v == 1 ? 5 : v == 2 ? Int(try num("Length", 40)) / 8 : 16
    guard (5...16).contains(n) else { throw unsupported }
    var seed = PdfCrypt.pad + PdfCrypt.copyOf(try str("O"), 32)
    for shift in [0, 8, 16, 24] as [Int32] { seed.append(UInt8(truncatingIfNeeded: p >> shift)) }
    seed += id
    if r >= 4, try resolve(dict["EncryptMetadata"])?.text == "false" { seed += [0xFF, 0xFF, 0xFF, 0xFF] }
    var k = PdfCrypt.md5(seed)
    if r >= 3 { for _ in 0..<50 { k = PdfCrypt.md5(Array(k.prefix(n))) } }
    key = Array(k.prefix(n))
    // Is the empty password the right one? Otherwise what we write could not be read.
    let u = try str("U")
    let ok: Bool
    if r == 2 {
      ok = try PdfCrypt.rc4(key, PdfCrypt.pad) == PdfCrypt.copyOf(u, 32)
    } else {
      var x = try PdfCrypt.rc4(key, PdfCrypt.md5(PdfCrypt.pad + id))
      for i in 1...19 { x = try PdfCrypt.rc4(key.map { $0 ^ UInt8(i) }, x) }
      ok = Array(x.prefix(16)) == PdfCrypt.copyOf(u, 16)
    }
    guard ok else { throw PdfFile.Invalid("This PDF needs a password to be changed") }
  }

  private func objectKey(_ num: Int, _ gen: Int, _ method: String) -> [UInt8] {
    let extra = [num, num >> 8, num >> 16, gen, gen >> 8].map { UInt8(truncatingIfNeeded: $0) }
    let salt = method == "AESV2" ? Array("sAlT".utf8) : []
    return Array(PdfCrypt.md5(key + extra + salt).prefix(min(key.count + 5, 16)))
  }

  private func encrypt(_ data: [UInt8], _ num: Int, _ gen: Int, _ method: String) throws -> [UInt8] {
    switch method {
    case "None": return data
    case "V2": return try PdfCrypt.rc4(objectKey(num, gen, method), data)
    default:
      var iv = [UInt8](repeating: 0, count: 16)
      guard SecRandomCopyBytes(kSecRandomDefault, iv.count, &iv) == errSecSuccess else { throw PdfFile.Invalid("no random numbers") }
      let out = try PdfCrypt.cipher(kCCEncrypt, kCCAlgorithmAES, kCCOptionPKCS7Padding, objectKey(num, gen, method), iv, data[...])
      return iv + out
    }
  }

  func stream(_ data: [UInt8], _ num: Int, _ gen: Int) throws -> [UInt8] { try encrypt(data, num, gen, streams) }

  func decryptStream(_ data: [UInt8], _ num: Int, _ gen: Int) throws -> [UInt8] {
    switch streams {
    case "None": return data
    case "V2": return try PdfCrypt.rc4(objectKey(num, gen, streams), data)
    default:
      guard data.count >= 32, data.count % 16 == 0 else { throw PdfFile.Invalid("a damaged encrypted stream") }
      // CommonCrypto removes the padding by its last byte alone; a wrong one is an error here too.
      let out = try PdfCrypt.cipher(kCCDecrypt, kCCAlgorithmAES, 0, objectKey(num, gen, streams), Array(data[0..<16]), data[16...])
      guard let last = out.last, last >= 1, last <= 16, out.count >= Int(last), out.suffix(Int(last)).allSatisfy({ $0 == last })
      else { throw PdfFile.Invalid("a damaged encrypted stream") }
      return Array(out.dropLast(Int(last)))
    }
  }

  /// A string as written in the file, encrypted for object `num`.
  func string(_ raw: PdfFile.Raw, _ num: Int, _ gen: Int) throws -> PdfFile.Raw {
    PdfFile.Raw(PdfFile.hexString(try encrypt(PdfCrypt.decodeString(raw.raw), num, gen, strings)))
  }

  /// Every string in a value (one that came out of an object stream, where strings are not encrypted one by one).
  func strings(_ v: PdfFile.Value, _ num: Int, _ gen: Int) throws -> PdfFile.Value {
    switch v {
    case let d as PdfFile.Dict:
      let out = PdfFile.Dict()
      for k in d.keys { out[k] = try d[k].map { try strings($0, num, gen) } }
      return out
    case let a as PdfFile.Arr:
      return PdfFile.Arr(try a.items.map { try strings($0, num, gen) })
    case let r as PdfFile.Raw:
      return r.raw.first == 0x28 || r.raw.first == 0x3C ? try string(r, num, gen) : r
    default:
      return v
    }
  }

  private static let pad: [UInt8] = [
    0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
    0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
  ]

  private static func copyOf(_ b: [UInt8], _ n: Int) -> [UInt8] {
    b.count >= n ? Array(b.prefix(n)) : b + [UInt8](repeating: 0, count: n - b.count)
  }

  private static func md5(_ b: [UInt8]) -> [UInt8] { Array(Insecure.MD5.hash(data: b)) }

  private static func rc4(_ k: [UInt8], _ b: [UInt8]) throws -> [UInt8] {
    try cipher(kCCEncrypt, kCCAlgorithmRC4, 0, k, nil, b[...])
  }

  private static func cipher(_ op: Int, _ algorithm: Int, _ options: Int, _ key: [UInt8], _ iv: [UInt8]?, _ data: ArraySlice<UInt8>) throws -> [UInt8] {
    if data.isEmpty && options == 0 { return [] }
    var out = [UInt8](repeating: 0, count: data.count + 16)
    let room = out.count
    var done = 0
    let status = data.withUnsafeBytes { src in
      out.withUnsafeMutableBytes { dst in
        CCCrypt(CCOperation(op), CCAlgorithm(algorithm), CCOptions(options), key, key.count, iv, src.baseAddress, src.count, dst.baseAddress, room, &done)
      }
    }
    guard status == kCCSuccess, done <= room else { throw PdfFile.Invalid("encryption failed (\(status))") }
    return Array(out[0..<done])
  }

  /// The bytes of a string as written in a file: (literal) or <hex>.
  static func decodeString(_ t: [UInt8]) -> [UInt8] {
    var out: [UInt8] = []
    if t.first == 0x3C {
      var high: UInt8?
      for c in t {
        let d: UInt8
        switch c {
        case 0x30...0x39: d = c - 0x30
        case 0x41...0x46: d = c - 0x41 + 10
        case 0x61...0x66: d = c - 0x61 + 10
        default: continue
        }
        if let h = high {
          out.append(h << 4 | d)
          high = nil
        } else {
          high = d
        }
      }
      if let h = high { out.append(h << 4) }
      return out
    }
    let end = t.count - 1
    var i = 1
    while i < end {
      let c = t[i]
      i += 1
      if c == 0x0D {
        if i < end && t[i] == 0x0A { i += 1 }
        out.append(10)
      } else if c != 0x5C {
        out.append(c)
      } else {
        let e = t[i]
        i += 1
        switch e {
        case 0x6E: out.append(10)
        case 0x72: out.append(13)
        case 0x74: out.append(9)
        case 0x62: out.append(8)
        case 0x66: out.append(12)
        case 0x0D: if i < end && t[i] == 0x0A { i += 1 }
        case 0x0A: break
        case 0x30...0x37:
          var v = Int(e - 0x30)
          var k = 0
          while k < 2 && i < end && (0x30...0x37).contains(t[i]) {
            v = v * 8 + Int(t[i] - 0x30)
            i += 1
            k += 1
          }
          out.append(UInt8(truncatingIfNeeded: v))
        default: out.append(e)
        }
      }
    }
    return out
  }
}
