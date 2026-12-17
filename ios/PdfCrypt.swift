import CommonCrypto
import CryptoKit
import Foundation

/// The standard security handler of an encrypted PDF (RC4, AES-128 and
/// AES-256: V 1, 2, 4 and 5): what is appended to the file has to be encrypted
/// like the rest. It also says what the owner allows, which signing respects.
/// The file key is derived from the password (empty for a file that opens
/// without one, or the user's or owner's password otherwise).
final class PdfCrypt {
  private let key: [UInt8]
  private let strings: String
  private let streams: String
  private let p: Int32

  /// Changing the pages.
  var canModify: Bool { p & 8 != 0 }
  /// Adding signature fields: annotations and modification (ISO 32000-1, table 22).
  var canSign: Bool { p & 32 != 0 && canModify }

  init(_ dict: PdfFile.Dict, id: [UInt8], password: [UInt8] = [], resolve: (PdfFile.Value?) throws -> PdfFile.Value?) throws {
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
    case 4, 5:
      strings = try method("StrF")
      streams = try method("StmF")
    default: throw unsupported
    }
    if v == 5 {
      // AES-256: a 32-byte file key unwrapped from UE/OE with a key made from the password (Algorithm 2.A).
      let methods: Set<String> = ["None", "AESV3"]
      guard methods.contains(strings), methods.contains(streams), r == 5 || r == 6 else { throw unsupported }
      let u = try str("U"), ue = try str("UE"), o = try str("O"), oe = try str("OE")
      guard u.count >= 48, o.count >= 48 else { throw unsupported }
      key = try PdfCrypt.deriveV5(password, u: u, ue: ue, o: o, oe: oe, r: r)
    } else {
      let methods: Set<String> = ["None", "V2", "AESV2"]
      guard methods.contains(strings), methods.contains(streams) else { throw unsupported }
      let n = v == 1 ? 5 : v == 2 ? Int(try num("Length", 40)) / 8 : 16
      guard (5...16).contains(n) else { throw unsupported }
      let metaFalse = try r >= 4 && resolve(dict["EncryptMetadata"])?.text == "false"
      key = try PdfCrypt.deriveLegacy(password, o: try str("O"), u: try str("U"), p: p, id: id, r: r, n: n, metaFalse: metaFalse)
    }
  }

  /// RC4 / AES-128 (V 1, 2, 4): the file key from the user's password, then,
  /// if that does not open it, from the owner's (Algorithms 2, 7).
  private static func deriveLegacy(_ password: [UInt8], o: [UInt8], u: [UInt8], p: Int32, id: [UInt8], r: Int32, n: Int, metaFalse: Bool) throws -> [UInt8] {
    func keyFrom(_ padded: [UInt8]) -> [UInt8] {
      var seed = padded + copyOf(o, 32)
      for shift in [0, 8, 16, 24] as [Int32] { seed.append(UInt8(truncatingIfNeeded: p >> shift)) }
      seed += id
      if metaFalse { seed += [0xFF, 0xFF, 0xFF, 0xFF] }
      var k = md5(seed)
      if r >= 3 { for _ in 0..<50 { k = md5(Array(k.prefix(n))) } }
      return Array(k.prefix(n))
    }
    // Would what we write with this key be readable: does it reproduce U?
    func opens(_ key: [UInt8]) throws -> Bool {
      if r == 2 { return try rc4(key, pad) == copyOf(u, 32) }
      var x = try rc4(key, md5(pad + id))
      for i in 1...19 { x = try rc4(key.map { $0 ^ UInt8(i) }, x) }
      return Array(x.prefix(16)) == copyOf(u, 16)
    }
    let asUser = keyFrom(pad32(password))
    if try opens(asUser) { return asUser }
    // The password may be the owner's: recover the user password it hides, then derive.
    var rc4k = md5(pad32(password))
    if r >= 3 { for _ in 0..<50 { rc4k = md5(Array(rc4k.prefix(n))) } }
    rc4k = Array(rc4k.prefix(n))
    var userPadded = copyOf(o, 32)
    if r == 2 {
      userPadded = try rc4(rc4k, userPadded)
    } else {
      for i in stride(from: 19, through: 0, by: -1) { userPadded = try rc4(rc4k.map { $0 ^ UInt8(i) }, userPadded) }
    }
    let asOwner = keyFrom(userPadded)
    if try opens(asOwner) { return asOwner }
    throw PdfFile.Invalid("This PDF needs a password to be changed")
  }

  /// AES-256 (V 5): validate the password against U/O, then unwrap the 32-byte
  /// file key from UE/OE (ISO 32000-2 Algorithm 2.A).
  private static func deriveV5(_ password: [UInt8], u: [UInt8], ue: [UInt8], o: [UInt8], oe: [UInt8], r: Int32) throws -> [UInt8] {
    let pw = Array(password.prefix(127))
    let uHash = Array(u.prefix(48))
    if try hash2B(pw, Array(uHash[32..<40]), [], r: r) == Array(uHash[0..<32]) {
      let ik = try hash2B(pw, Array(uHash[40..<48]), [], r: r)
      return try cipher(kCCDecrypt, kCCAlgorithmAES, 0, ik, [UInt8](repeating: 0, count: 16), ue[...])
    }
    let oHash = Array(o.prefix(48))
    if try hash2B(pw, Array(oHash[32..<40]), uHash, r: r) == Array(oHash[0..<32]) {
      let ik = try hash2B(pw, Array(oHash[40..<48]), uHash, r: r)
      return try cipher(kCCDecrypt, kCCAlgorithmAES, 0, ik, [UInt8](repeating: 0, count: 16), oe[...])
    }
    throw PdfFile.Invalid("This PDF needs a password to be changed")
  }

  /// The password-hashing algorithm of AES-256: plain SHA-256 for R5, the
  /// hardened iterated hash for R6 (ISO 32000-2 Algorithm 2.B).
  private static func hash2B(_ pw: [UInt8], _ salt: [UInt8], _ udata: [UInt8], r: Int32) throws -> [UInt8] {
    var k = sha(0, pw + salt + udata)
    if r < 6 { return k }
    var round = 0
    while true {
      let block = pw + k + udata
      var k1: [UInt8] = []
      k1.reserveCapacity(block.count * 64)
      for _ in 0..<64 { k1 += block }
      let e = try cipher(kCCEncrypt, kCCAlgorithmAES, 0, Array(k[0..<16]), Array(k[16..<32]), k1[...])
      let mod = Int(e[0..<16].reduce(0) { $0 + Int($1) }) % 3
      k = sha(mod, e)
      round += 1
      // At least 64 rounds, then stop once the last byte of E is small enough.
      if round >= 64, Int(e.last!) <= round - 32 { break }
    }
    return Array(k[0..<32])
  }

  private func objectKey(_ num: Int, _ gen: Int, _ method: String) -> [UInt8] {
    let extra = [num, num >> 8, num >> 16, gen, gen >> 8].map { UInt8(truncatingIfNeeded: $0) }
    let salt = method == "AESV2" ? Array("sAlT".utf8) : []
    return Array(PdfCrypt.md5(key + extra + salt).prefix(min(key.count + 5, 16)))
  }

  /// The key an AES object uses: the file key itself for AES-256 (V3), a
  /// per-object key for RC4 and AES-128.
  private func aesKey(_ num: Int, _ gen: Int, _ method: String) -> [UInt8] {
    method == "AESV3" ? key : objectKey(num, gen, method)
  }

  private func encrypt(_ data: [UInt8], _ num: Int, _ gen: Int, _ method: String) throws -> [UInt8] {
    switch method {
    case "None": return data
    case "V2": return try PdfCrypt.rc4(objectKey(num, gen, method), data)
    default:
      var iv = [UInt8](repeating: 0, count: 16)
      guard SecRandomCopyBytes(kSecRandomDefault, iv.count, &iv) == errSecSuccess else { throw PdfFile.Invalid("no random numbers") }
      let out = try PdfCrypt.cipher(kCCEncrypt, kCCAlgorithmAES, kCCOptionPKCS7Padding, aesKey(num, gen, method), iv, data[...])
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
      let out = try PdfCrypt.cipher(kCCDecrypt, kCCAlgorithmAES, 0, aesKey(num, gen, streams), Array(data[0..<16]), data[16...])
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

  /// A password padded to the 32 bytes the RC4/AES-128 key derivation wants.
  private static func pad32(_ pw: [UInt8]) -> [UInt8] { Array((pw + pad).prefix(32)) }

  /// SHA-256, -384 or -512 by `which` (0, 1, 2): the three AES-256 hash sizes.
  private static func sha(_ which: Int, _ b: [UInt8]) -> [UInt8] {
    let d = Data(b)
    switch which {
    case 1: return Array(SHA384.hash(data: d))
    case 2: return Array(SHA512.hash(data: d))
    default: return Array(SHA256.hash(data: d))
    }
  }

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
