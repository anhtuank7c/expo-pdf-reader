import CryptoKit
import Foundation
import Security

/// Reads and checks the digital signatures of a PDF (PAdES / PKCS #7):
///
///  - integrity: the signed byte ranges hash to the digest in the signature,
///    and the signature over the signed attributes verifies with the signer's
///    certificate, so the signed revision is exactly as it was signed;
///  - coverage: whether the signature covers the whole file, or later
///    revisions were appended (further signatures, or changes);
///  - the signer: name, organization, tax code (MST) or ID (CCCD) from the
///    certificate, its issuer, and whether it was valid at signing time;
///  - trust: whether the chain leads to a trusted root: those of iOS, plus the
///    roots the app passes (Vietnamese CAs chain up to the national root,
///    which iOS does not ship); the signer's certificate is meant for signing
///    (key usage, extended key usage: a web server's certificate is not); and
///    the digest is not SHA-1. `untrusted` says which failed.
///
/// Not checked: revocation (OCSP, CRL) and timestamps.
enum PdfSignatures {
  struct Found {
    let contents: [UInt8]
    let range: [Int32]
    let base: [String: Any]
    fileprivate let time: Double?
  }

  /// What the document says of its signatures: quick, on PDFium's thread.
  static func collect(_ doc: PdfiumDocument) -> [Found] {
    (0..<max(0, doc.signatureCount)).map { i in
      var base: [String: Any] = ["index": i]
      base["subFilter"] = doc.signatureField(i, field: 0)
      base["reason"] = doc.signatureField(i, field: 1)
      let time = parsePdfDate(doc.signatureField(i, field: 2))
      base["time"] = time
      base["docMdp"] = doc.signatureField(i, field: 3).flatMap { Int32($0) }.map { Int($0) }
      let ints = [UInt8](doc.signatureByteRange(i) ?? Data())
      let range = stride(from: 0, to: ints.count - ints.count % 4, by: 4).map { k in
        Int32(bitPattern: UInt32(ints[k]) | UInt32(ints[k + 1]) << 8 | UInt32(ints[k + 2]) << 16 | UInt32(ints[k + 3]) << 24)
      }
      return Found(contents: [UInt8](doc.signatureContents(i) ?? Data()), range: range, base: base, time: time)
    }
  }

  /// Hashes and checks them: every signature reads the document it covers, so not on the main thread.
  static func check(_ found: [Found], length: UInt64, read: (UInt64, Int) throws -> Data, roots: [SecCertificate]) throws -> [[String: Any]] {
    found.map { f in
      let result: [String: Any]
      do {
        result = try verify(f, length, read, roots)
      } catch {
        result = ["integrity": "unreadable", "problem": (error as? LocalizedError)?.errorDescription ?? "\(error)"]
      }
      return f.base.merging(result) { $1 }
    }
  }

  /// PEM certificates, one or several per string.
  static func parseRoots(_ pems: [String]?) -> [SecCertificate] {
    (pems ?? []).flatMap { pem -> [SecCertificate] in
      var out: [SecCertificate] = []
      var rest = pem[...]
      while let begin = rest.range(of: "-----BEGIN CERTIFICATE-----"),
            let end = rest.range(of: "-----END CERTIFICATE-----", range: begin.upperBound..<rest.endIndex) {
        if let der = Data(base64Encoded: String(rest[begin.upperBound..<end.lowerBound]), options: .ignoreUnknownCharacters),
           let c = SecCertificateCreateWithData(nil, der as CFData) { out.append(c) }
        rest = rest[end.upperBound...]
      }
      return out
    }
  }

  /// The bytes that are not signed must be the signature itself and nothing
  /// else: otherwise content could be slipped in there (signature wrapping).
  private static func gapProblem(_ f: Found, _ range: [Int64], _ length: UInt64, _ read: (UInt64, Int) throws -> Data) throws -> String? {
    let wrong = "the signature leaves out more of the document than itself"
    guard range[0] == 0, range[1] > 0, range[2] > range[1], range[3] >= 0,
          range[2] + range[3] <= Int64(clamping: length) else { return wrong }
    let size = range[2] - range[1]
    guard size >= 2, size <= Int64(f.contents.count) * 2 + 4096 else { return wrong }
    let gap = [UInt8](try read(UInt64(range[1]), Int(size)))
    guard gap.count == Int(size), gap.first == UInt8(ascii: "<"), gap.last == UInt8(ascii: ">") else { return wrong }
    var nibbles: [UInt8] = []
    nibbles.reserveCapacity(gap.count)
    for c in gap[1..<(gap.count - 1)] {
      switch c {
      case 0x30...0x39: nibbles.append(c - 0x30)
      case 0x41...0x46: nibbles.append(c - 0x37)
      case 0x61...0x66: nibbles.append(c - 0x57)
      case 0, 9, 10, 12, 13, 32: continue
      default: return wrong
      }
    }
    if nibbles.count % 2 == 1 { nibbles.append(0) }
    let bytes = stride(from: 0, to: nibbles.count, by: 2).map { nibbles[$0] << 4 | nibbles[$0 + 1] }
    return bytes == f.contents ? nil : wrong
  }

  private static func verify(_ f: Found, _ length: UInt64, _ read: (UInt64, Int) throws -> Data, _ roots: [SecCertificate]) throws -> [String: Any] {
    let range = f.range.map { Int64($0) }
    if range.count != 4 { return ["integrity": "unreadable", "problem": "no byte range"] }
    if let p = try gapProblem(f, range, length, read) { return ["integrity": "invalid", "problem": p] }
    let ci = try Der.parse(f.contents)
    if try ci.at(0).oid() != "1.2.840.113549.1.7.2" { return ["integrity": "unsupported", "problem": "not a CMS SignedData"] }
    guard let content = try ci.child(0) else { throw Der.Malformed("no SignedData") }
    let sd = try content.at(0)
    let certs = try (sd.child(0)?.children() ?? []).filter { $0.tag == Der.sequence }.map { try Cert($0.raw) }
    guard let encap = try sd.children().first(where: { try $0.tag == Der.sequence && $0.children().first?.tag == Der.oidTag })
    else { throw Der.Malformed("no encapsulated content") }
    let eContent = try encap.child(0)?.children().first?.value
    guard let infos = try sd.children().last(where: { $0.tag == Der.setTag }) else { throw Der.Malformed("no signer") }
    let si = try infos.at(0)

    // The signer's certificate: by issuer and serial, or by key identifier.
    let sid = try si.at(1)
    let signer: Cert?
    if sid.tag == Der.sequence {
      let issuer = try canonical(sid.at(0))
      let serial = try sid.at(1).bigInt()
      signer = certs.first { $0.serial == serial && $0.issuerKey == issuer }
    } else {
      signer = certs.first { $0.keyId == sid.value }
    }
    guard let signer else { return ["integrity": "invalid", "problem": "the signer's certificate is not in the signature"] }

    let digestOid = try si.at(2).at(0).oid()
    guard let hash = Hash.byOid[digestOid] else { return ["integrity": "unsupported", "problem": "digest \(digestOid)"] }
    let docHash = try digest(hash, range, read)
    // After the version, the signer id (which may be tagged [0] too) and the digest.
    let attrs = try si.children().dropFirst(3).first { $0.tag == 0xA0 }
    let sigAlgIndex = try attrs.flatMap { a in try si.children().firstIndex { $0 === a } }.map { $0 + 1 } ?? 3
    let sigAlg = try si.at(sigAlgIndex).at(0).oid()
    let sigValue = try si.at(sigAlgIndex + 1).value
    guard let algorithm = signatureAlgorithm(sigAlg, hash, signer)
    else { return ["integrity": "unsupported", "problem": "signature algorithm \(sigAlg)"] }

    var signingTime: Double?
    var problems: [String] = []
    let changed = "the document was changed after it was signed"
    let signed: [UInt8] // the digest the signature is over
    if let attrs {
      var messageDigest: [UInt8]?
      for a in try attrs.children() {
        switch try a.at(0).oid() {
        case "1.2.840.113549.1.9.4": messageDigest = try a.at(1).at(0).value
        case "1.2.840.113549.1.9.5": signingTime = parseAsn1Time(try a.at(1).at(0))
        default: break
        }
      }
      if messageDigest != docHash { problems.append(changed) }
      // The signature covers the attributes encoded as a SET.
      var set = attrs.raw
      set[0] = UInt8(Der.setTag)
      signed = algorithm.hash.of(set)
    } else if let eContent {
      // adbe.pkcs7.sha1: the signed content is the document digest.
      if eContent != (try digest(.sha1, range, read)) { problems.append(changed) }
      signed = algorithm.hash.of(eContent)
    } else {
      signed = algorithm.hash == hash ? docHash : try digest(algorithm.hash, range, read)
    }
    if try !signer.verifies(sigValue, digest: signed, algorithm) { problems.append("the signature does not match the signer's key") }

    // When: the signed attribute, else /M of the signature dictionary.
    let at = signingTime ?? f.time
    let chain = chainOf(signer, certs)
    let untrusted: String? =
      !trusted(signer, certs, roots, at) ? "issuer"
      : !signer.forSigning ? "usage"
      : hash == .sha1 || algorithm.hash == .sha1 || (attrs == nil && eContent != nil) ? "sha1"
      : nil
    let subject = try names(signer.subject.raw)
    let issuer = try names(signer.issuer.raw)
    let revisionEnd = range[2] + range[3]
    var who: [String: Any] = [:]
    who["name"] = subject["CN"] ?? subject["O"]
    who["organization"] = subject["O"]
    who["unit"] = subject["OU"]
    let locality = [subject["L"], subject["ST"]].compactMap { $0 }.joined(separator: ", ")
    if !locality.isEmpty { who["locality"] = locality }
    // Vietnamese certificates carry "MST:<tax code>" or "CCCD:<id>" in UID.
    who["id"] = subject["UID"]
    who["email"] = subject["E"]
    var out: [String: Any] = [
      "integrity": problems.isEmpty ? "valid" : "invalid",
      "coversWholeDocument": revisionEnd == Int64(clamping: length),
      "revisionLength": Double(revisionEnd),
      "signer": who,
      "serial": hexNumber(signer.serial),
      "validFrom": signer.notBefore,
      "validTo": signer.notAfter,
      "chain": try chain.map { try names($0.subject.raw)["CN"] ?? rfc2253($0.subject) },
      "trusted": untrusted == nil,
      "digest": hash.rawValue,
      "algorithm": algorithm.name,
    ]
    if !problems.isEmpty { out["problem"] = problems.joined(separator: "; ") }
    out["untrusted"] = untrusted
    out["signingTime"] = at
    out["issuer"] = issuer["CN"] ?? issuer["O"]
    if let at { out["certificateValidAtSigning"] = at >= signer.notBefore && at <= signer.notAfter }
    return out
  }

  // MARK: - algorithms

  fileprivate enum Hash: String {
    case sha1 = "SHA-1", sha256 = "SHA-256", sha384 = "SHA-384", sha512 = "SHA-512"

    static let byOid: [String: Hash] = [
      "1.3.14.3.2.26": .sha1,
      "2.16.840.1.101.3.4.2.1": .sha256,
      "2.16.840.1.101.3.4.2.2": .sha384,
      "2.16.840.1.101.3.4.2.3": .sha512,
    ]

    /// The digest of what `feed` passes on, a block at a time.
    func of(_ feed: ((Data) -> Void) throws -> Void) rethrows -> [UInt8] {
      func run<H: HashFunction>(_ h: H) throws -> [UInt8] {
        var h = h
        try feed { h.update(data: $0) }
        return Array(h.finalize())
      }
      switch self {
      case .sha1: return try run(Insecure.SHA1())
      case .sha256: return try run(SHA256())
      case .sha384: return try run(SHA384())
      case .sha512: return try run(SHA512())
      }
    }
    func of(_ b: [UInt8]) -> [UInt8] { of { $0(Data(b)) } }
  }

  fileprivate enum Scheme { case rsa, ecdsa, pss }

  fileprivate struct Algorithm {
    let hash: Hash
    let scheme: Scheme
    var name: String { hash.rawValue.replacingOccurrences(of: "-", with: "") + (scheme == .ecdsa ? "withECDSA" : scheme == .rsa ? "withRSA" : "withRSA/PSS") }
    /// Over a digest, not the message.
    var secKey: SecKeyAlgorithm {
      switch (scheme, hash) {
      case (.rsa, .sha1): return .rsaSignatureDigestPKCS1v15SHA1
      case (.rsa, .sha256): return .rsaSignatureDigestPKCS1v15SHA256
      case (.rsa, .sha384): return .rsaSignatureDigestPKCS1v15SHA384
      case (.rsa, .sha512): return .rsaSignatureDigestPKCS1v15SHA512
      case (.ecdsa, .sha1): return .ecdsaSignatureDigestX962SHA1
      case (.ecdsa, .sha256): return .ecdsaSignatureDigestX962SHA256
      case (.ecdsa, .sha384): return .ecdsaSignatureDigestX962SHA384
      case (.ecdsa, .sha512): return .ecdsaSignatureDigestX962SHA512
      case (.pss, .sha1): return .rsaSignatureDigestPSSSHA1
      case (.pss, .sha256): return .rsaSignatureDigestPSSSHA256
      case (.pss, .sha384): return .rsaSignatureDigestPSSSHA384
      case (.pss, .sha512): return .rsaSignatureDigestPSSSHA512
      }
    }
  }

  private static func signatureAlgorithm(_ oid: String, _ hash: Hash, _ signer: Cert) -> Algorithm? {
    switch oid {
    case "1.2.840.113549.1.1.1": return Algorithm(hash: hash, scheme: .rsa)
    case "1.2.840.113549.1.1.5": return Algorithm(hash: .sha1, scheme: .rsa)
    case "1.2.840.113549.1.1.11": return Algorithm(hash: .sha256, scheme: .rsa)
    case "1.2.840.113549.1.1.12": return Algorithm(hash: .sha384, scheme: .rsa)
    case "1.2.840.113549.1.1.13": return Algorithm(hash: .sha512, scheme: .rsa)
    case "1.2.840.10045.2.1", "1.2.840.10045.4.1": return Algorithm(hash: hash, scheme: .ecdsa)
    case "1.2.840.10045.4.3.2": return Algorithm(hash: .sha256, scheme: .ecdsa)
    case "1.2.840.10045.4.3.3": return Algorithm(hash: .sha384, scheme: .ecdsa)
    case "1.2.840.10045.4.3.4": return Algorithm(hash: .sha512, scheme: .ecdsa)
    default: return signer.isEc ? Algorithm(hash: hash, scheme: .ecdsa) : nil
    }
  }

  private static func digest(_ hash: Hash, _ range: [Int64], _ read: (UInt64, Int) throws -> Data) throws -> [UInt8] {
    try hash.of { sink in
      for k in 0..<2 {
        var left = range[k * 2 + 1]
        if left <= 0 { continue }
        guard var pos = UInt64(exactly: range[k * 2]) else { throw Der.Malformed("bad byte range") }
        while left > 0 {
          let n = Int(min(left, 1 << 20))
          try autoreleasepool {
            let d = try read(pos, n)
            guard d.count == n else { throw Der.Malformed("the signed bytes run past the end of the file") }
            sink(d)
          }
          pos += UInt64(n)
          left -= Int64(n)
        }
      }
    }
  }

  // MARK: - certificates

  /// What is needed of an X.509 certificate, beyond what Security tells.
  final class Cert {
    let der: [UInt8]
    let sec: SecCertificate
    let serial: [UInt8]
    let issuer: Der.El
    let subject: Der.El
    let issuerKey: String
    let subjectKey: String
    /// ms since 1970
    let notBefore: Double
    let notAfter: Double
    let isEc: Bool
    let keyId: [UInt8]?
    /// Key usage, when present, has digitalSignature or nonRepudiation; extended
    /// key usage, when present, names a signing purpose (any, e-mail, document
    /// signing), or client authentication without server authentication:
    /// Vietnamese signing tokens often say only clientAuth, a web server's
    /// certificate says serverAuth.
    let forSigning: Bool
    private let tbs: [UInt8]
    private let sigAlg: Der.El
    private let signature: [UInt8]
    private lazy var key: SecKey? = SecCertificateCopyKey(sec)

    init(_ der: [UInt8]) throws {
      guard let sec = SecCertificateCreateWithData(nil, Data(der) as CFData) else { throw Der.Malformed("a certificate that cannot be read") }
      self.der = der
      self.sec = sec
      let c = try Der.parse(der)
      let t = try c.at(0)
      tbs = t.raw
      sigAlg = try c.at(1)
      signature = Array(try c.at(2).value.dropFirst())
      let v = try t.at(0).contextNumber == 0 ? 1 : 0
      serial = try t.at(v).bigInt()
      issuer = try t.at(v + 2)
      let validity = try t.at(v + 3)
      subject = try t.at(v + 4)
      issuerKey = try PdfSignatures.canonical(issuer)
      subjectKey = try PdfSignatures.canonical(subject)
      guard let from = PdfSignatures.parseAsn1Time(try validity.at(0)), let to = PdfSignatures.parseAsn1Time(try validity.at(1))
      else { throw Der.Malformed("a certificate without dates") }
      notBefore = from
      notAfter = to
      isEc = try t.at(v + 5).at(0).at(0).oid() == "1.2.840.10045.2.1"
      var id: [UInt8]?
      var usageOk = true
      var eku: [String]?
      for x in try t.child(3)?.at(0).children() ?? [] {
        guard let v = try x.children().last?.value else { continue }
        switch try x.at(0).oid() {
        case "2.5.29.14": id = try Der.parse(v).value
        case "2.5.29.15":
          // BIT STRING: unused bits, then digitalSignature (0x80), nonRepudiation (0x40), …
          let bits = try Der.parse(v).value
          usageOk = bits.count > 1 && bits[1] & 0xC0 != 0
        case "2.5.29.37": eku = try Der.parse(v).children().map { $0.oid() }
        default: break
        }
      }
      keyId = id
      forSigning = usageOk && eku.map { e in
        e.contains { Cert.signingPurposes.contains($0) } || (e.contains("1.3.6.1.5.5.7.3.2") && !e.contains("1.3.6.1.5.5.7.3.1"))
      } ?? true
    }

    static let signingPurposes: Set<String> = [
      "2.5.29.37.0", // any
      "1.3.6.1.5.5.7.3.4", // e-mail protection
      "1.3.6.1.5.5.7.3.36", // document signing (RFC 9336)
      "1.2.840.113583.1.1.5", // Adobe Authentic Documents Trust
      "1.3.6.1.4.1.311.10.3.12", // Microsoft document signing
    ]

    /// A key that does not fit the algorithm is an error, as it is for java.security.
    fileprivate func verifies(_ signature: [UInt8], digest: [UInt8], _ a: Algorithm) throws -> Bool {
      guard let key, SecKeyIsAlgorithmSupported(key, .verify, a.secKey) else { throw Der.Malformed("the signer's key cannot be used for \(a.name)") }
      return SecKeyVerifySignature(key, a.secKey, Data(digest) as CFData, Data(signature) as CFData, nil)
    }

    func isSigned(by issuer: Cert) -> Bool {
      guard let a = try? PdfSignatures.certificateAlgorithm(sigAlg) else { return false }
      return (try? issuer.verifies(signature, digest: a.hash.of(tbs), a)) ?? false
    }
  }

  fileprivate static func certificateAlgorithm(_ el: Der.El) throws -> Algorithm? {
    switch try el.at(0).oid() {
    case "1.2.840.113549.1.1.5": return Algorithm(hash: .sha1, scheme: .rsa)
    case "1.2.840.113549.1.1.11": return Algorithm(hash: .sha256, scheme: .rsa)
    case "1.2.840.113549.1.1.12": return Algorithm(hash: .sha384, scheme: .rsa)
    case "1.2.840.113549.1.1.13": return Algorithm(hash: .sha512, scheme: .rsa)
    case "1.2.840.10045.4.1": return Algorithm(hash: .sha1, scheme: .ecdsa)
    case "1.2.840.10045.4.3.2": return Algorithm(hash: .sha256, scheme: .ecdsa)
    case "1.2.840.10045.4.3.3": return Algorithm(hash: .sha384, scheme: .ecdsa)
    case "1.2.840.10045.4.3.4": return Algorithm(hash: .sha512, scheme: .ecdsa)
    case "1.2.840.113549.1.1.10":
      let hash = try el.children().dropFirst().first?.child(0)?.at(0).at(0).oid()
      return hash.map { Hash.byOid[$0] }.map { $0.map { Algorithm(hash: $0, scheme: .pss) } } ?? Algorithm(hash: .sha1, scheme: .pss)
    default: return nil
    }
  }

  /// Signer first, up the issuers found in the signature.
  private static func chainOf(_ leaf: Cert, _ bag: [Cert]) -> [Cert] {
    var chain = [leaf]
    var cur = leaf
    while chain.count < 8 && cur.subjectKey != cur.issuerKey {
      guard let next = bag.first(where: { c in c.subjectKey == cur.issuerKey && !chain.contains { $0.der == c.der } && cur.isSigned(by: c) }) else { break }
      chain.append(next)
      cur = next
    }
    return chain
  }

  /// True when the chain leads to a root iOS trusts, or to one of `extra`.
  /// Dates are told apart from trust (certificateValidAtSigning): any moment will do.
  private static func trusted(_ leaf: Cert, _ bag: [Cert], _ extra: [SecCertificate], _ signedAt: Double?) -> Bool {
    let others = bag.filter { $0.der != leaf.der }
    var trust: SecTrust?
    guard SecTrustCreateWithCertificates(([leaf] + others).map(\.sec) as CFArray, SecPolicyCreateBasicX509(), &trust) == errSecSuccess, let trust else { return false }
    SecTrustSetNetworkFetchAllowed(trust, false)
    if !extra.isEmpty {
      SecTrustSetAnchorCertificates(trust, extra as CFArray)
      SecTrustSetAnchorCertificatesOnly(trust, false)
    }
    let all = [leaf] + others + extra.compactMap { try? Cert([UInt8](SecCertificateCopyData($0) as Data)) }
    var moments = [Date().timeIntervalSince1970 * 1000, leaf.notBefore + 1000, leaf.notAfter - 1000]
    if let signedAt { moments.insert(signedAt, at: 0) }
    moments += all.prefix(16).map { $0.notBefore + 1000 }
    var tried = Set<Double>()
    for m in moments where m >= leaf.notBefore && m <= leaf.notAfter && tried.insert(m).inserted {
      SecTrustSetVerifyDate(trust, Date(timeIntervalSince1970: m / 1000) as CFDate)
      if SecTrustEvaluateWithError(trust, nil) { return true }
    }
    return false
  }

  private static let nameKeys = [
    "2.5.4.3": "CN", "2.5.4.10": "O", "2.5.4.11": "OU", "2.5.4.7": "L", "2.5.4.8": "ST",
    "2.5.4.6": "C", "0.9.2342.19200300.100.1.1": "UID", "1.2.840.113549.1.9.1": "E", "2.5.4.5": "SERIALNUMBER",
  ]

  /// Attributes of an X.500 name (DER), the first of each kind.
  static func names(_ der: [UInt8]) throws -> [String: String] {
    var out: [String: String] = [:]
    for rdn in try Der.parse(der).children() {
      for atv in try rdn.children() {
        guard let key = nameKeys[try atv.at(0).oid()], out[key] == nil else { continue }
        out[key] = try atv.at(1).string()
      }
    }
    return out
  }

  static func names(_ cert: SecCertificate) throws -> [String: String] {
    try names(Cert([UInt8](SecCertificateCopyData(cert) as Data)).subject.raw)
  }

  /// A name as X500Principal compares it: without regard to case, spaces, and which string type holds it.
  fileprivate static func canonical(_ name: Der.El) throws -> String {
    let words = ["2.5.4.3", "2.5.4.6", "2.5.4.7", "2.5.4.8", "2.5.4.9", "2.5.4.10", "2.5.4.11", "0.9.2342.19200300.100.1.25", "0.9.2342.19200300.100.1.1"]
    return try name.children().map { rdn in
      try rdn.children().map { atv -> String in
        let oid = try atv.at(0).oid()
        let v = try atv.at(1)
        guard words.contains(oid), v.tag == Der.printable || v.tag == Der.utf8 else { return "\(oid)=#" + Der.latin1(PdfFile.hex(v.raw)) }
        let s = v.string().decomposedStringWithCompatibilityMapping.lowercased()
        return "\(oid)=" + s.split { $0 == " " || $0 == "\n" || $0 == "\r\n" || $0 == "\r" || $0 == "\t" }.joined(separator: " ").replacingOccurrences(of: "+", with: "\\+").replacingOccurrences(of: ",", with: "\\,")
      }.sorted().joined(separator: "+")
    }.joined(separator: ",")
  }

  /// X500Principal.getName(): for a certificate without a CN.
  private static func rfc2253(_ name: Der.El) throws -> String {
    let keys = ["2.5.4.3": "CN", "2.5.4.6": "C", "2.5.4.7": "L", "2.5.4.8": "ST", "2.5.4.9": "STREET", "2.5.4.10": "O", "2.5.4.11": "OU",
                "0.9.2342.19200300.100.1.25": "DC", "0.9.2342.19200300.100.1.1": "UID"]
    return try name.children().reversed().map { rdn in
      try rdn.children().map { atv -> String in
        let oid = try atv.at(0).oid()
        let v = try atv.at(1)
        guard let k = keys[oid] else { return "\(oid)=#" + Der.latin1(PdfFile.hex(v.raw)).lowercased() }
        var s = ""
        for c in v.string() {
          if ",+\"\\<>;".contains(c) { s.append("\\") }
          s.append(c)
        }
        return "\(k)=\(s)"
      }.joined(separator: "+")
    }.joined(separator: ",")
  }

  /// BigInteger.toString(16), upper case, of two's complement bytes.
  private static func hexNumber(_ v: [UInt8]) -> String {
    var b = v
    let negative = (b.first ?? 0) >= 0x80
    if negative {
      var carry = true
      for i in b.indices.reversed() {
        b[i] = ~b[i]
        if carry {
          b[i] = b[i] &+ 1
          carry = b[i] == 0
        }
      }
    }
    let s = String(Der.latin1(PdfFile.hex(b)).drop { $0 == "0" })
    return s.isEmpty ? "0" : (negative ? "-" : "") + s
  }

  // MARK: - dates (ms since 1970)

  private static func millis(_ y: Int, _ mo: Int, _ d: Int, _ h: Int, _ mi: Int, _ s: Int) -> Double {
    // Lenient, as java.util.Calendar: month 13 is January of the next year.
    let m0 = mo - 1
    let year = y + (m0 >= 0 ? m0 / 12 : -1)
    let month = (m0 % 12 + 12) % 12 + 1
    let yy = month <= 2 ? year - 1 : year
    let era = (yy >= 0 ? yy : yy - 399) / 400
    let yoe = yy - era * 400
    let doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + d - 1
    let days = era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468
    return Double(((days * 24 + h) * 60 + mi) * 60 + s) * 1000
  }

  /// A PDF date: D:YYYYMMDDHHmmSSOHH'mm'.
  static func parsePdfDate(_ s: String?) -> Double? {
    guard let s else { return nil }
    let b = Array(s.utf8)
    func number(_ i: inout Int, _ n: Int) -> Int? {
      guard i + n <= b.count, b[i..<i + n].allSatisfy({ $0 >= 0x30 && $0 <= 0x39 }) else { return nil }
      defer { i += n }
      return b[i..<i + n].reduce(0) { $0 * 10 + Int($1) - 0x30 }
    }
    for k in b.indices where b[k] == 0x44 && k + 1 < b.count && b[k + 1] == 0x3A {
      var i = k + 2
      guard let y = number(&i, 4) else { continue }
      let mo = number(&i, 2) ?? 1, d = number(&i, 2) ?? 1
      let h = number(&i, 2) ?? 0, mi = number(&i, 2) ?? 0, sec = number(&i, 2) ?? 0
      var sign = 0.0
      if i < b.count, b[i] == 0x5A || b[i] == 0x2B || b[i] == 0x2D {
        sign = b[i] == 0x2B ? 1 : b[i] == 0x2D ? -1 : 0
        i += 1
      }
      let oh = number(&i, 2) ?? 0
      if i < b.count, b[i] == 0x27 { i += 1 }
      let om = number(&i, 2) ?? 0
      return millis(y, mo, d, h, mi, sec) - sign * Double(oh * 60 + om) * 60_000
    }
    return nil
  }

  fileprivate static func parseAsn1Time(_ el: Der.El) -> Double? {
    let utc = el.tag == Der.utcTime
    let digits = utc ? 12 : 14
    let v = el.value.prefix(digits)
    guard v.count == digits, v.allSatisfy({ $0 >= 0x30 && $0 <= 0x39 }) else { return nil }
    let b = v.map { Int($0) - 0x30 }
    func two(_ i: Int) -> Int { b[i] * 10 + b[i + 1] }
    let y = utc ? (two(0) < 50 ? 2000 : 1900) + two(0) : two(0) * 100 + two(2)
    let o = utc ? 2 : 4
    return millis(y, two(o), two(o + 2), two(o + 4), two(o + 6), two(o + 8))
  }

  /// "D:20261128233000+07'00'" for now, in the phone's time zone.
  static func pdfDate(_ date: Date) -> String {
    let off = TimeZone.current.secondsFromGMT(for: date) / 60
    let f = formatter("yyyyMMddHHmmss")
    f.timeZone = TimeZone(secondsFromGMT: off * 60) ?? .current
    func two(_ n: Int) -> String { n < 10 ? "0\(n)" : "\(n)" }
    return "D:\(f.string(from: date))\(off >= 0 ? "+" : "-")\(two(abs(off) / 60))'\(two(abs(off) % 60))'"
  }

  static func formatter(_ format: String) -> DateFormatter {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.calendar = Calendar(identifier: .gregorian)
    f.dateFormat = format
    return f
  }
}
