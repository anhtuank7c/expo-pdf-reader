import CryptoKit
import Foundation
import Security

/// The device's document-signing key, for trusted signing (Phase 2b): one
/// P-256 key in the Secure Enclave (the Keychain where there is none), used to
/// sign PDFs. It is separate from the device identity keys (`DeviceKeys`):
/// those authenticate requests and unwrap content keys; this one only signs
/// documents and never leaves secure storage.
///
/// Each trusted signature sends a CSR for this key to the server, which — if
/// the account has the `signing` feature — returns a short-lived certificate
/// chained to its CA. The trust is in who signed that certificate (the
/// server), not in this code, which is why the client stays open source.
enum DocSigner {
  private static let tagString = "expo-pdf-reader.docsign"
  private static let tag = Data(tagString.utf8)
  private static let lock = NSLock()

  private static func find() -> SecKey? {
    let q: [String: Any] = [kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag, kSecReturnRef as String: true]
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let o = out, CFGetTypeID(o) == SecKeyGetTypeID() else { return nil }
    return (o as! SecKey)
  }

  private static func make(enclave: Bool) throws {
    var flags: SecAccessControlCreateFlags = []
    if enclave { flags.insert(.privateKeyUsage) }
    var e: Unmanaged<CFError>?
    guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, flags, &e) else { throw PdfError("Can't protect the signing key") }
    var a: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits as String: 256,
      kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: true, kSecAttrApplicationTag as String: tag, kSecAttrAccessControl as String: access] as [String: Any],
    ]
    if enclave { a[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave }
    if SecKeyCreateRandomKey(a as CFDictionary, &e) == nil { throw PdfError("Can't make the signing key: \(e?.takeRetainedValue().localizedDescription ?? "")") }
  }

  /// The key, made the first time (Secure Enclave where available).
  private static func key() throws -> SecKey {
    lock.lock(); defer { lock.unlock() }
    if let k = find() { return k }
    if SecureEnclave.isAvailable { try? make(enclave: true) }
    if find() == nil { try make(enclave: false) }
    guard let k = find() else { throw PdfError("The signing key is missing") }
    return k
  }

  /// SHA256withECDSA by secure storage: the same key the CSR is for. Used by `PdfSigner`.
  static func identity(_ chainPem: [String]) throws -> PdfSigner.Identity {
    PdfSigner.Identity(key: try key(), chain: try PdfSigner.parseChain(chainPem))
  }

  /// X.509 SubjectPublicKeyInfo around the raw 65-byte point Security exports.
  private static func spki(_ k: SecKey) throws -> [UInt8] {
    guard let pub = SecKeyCopyPublicKey(k), let point = SecKeyCopyExternalRepresentation(pub, nil) as Data? else { throw PdfError("No public key") }
    // AlgorithmIdentifier { id-ecPublicKey, prime256v1 } + the point as a BIT STRING.
    return Der.seq(
      Der.seq(Der.oid("1.2.840.10045.2.1"), Der.oid("1.2.840.10045.3.1.7")),
      Der.tlv(Der.bitString, [0] + [UInt8](point)))
  }

  /// A PKCS#10 CSR (PEM) for this key: proof the device holds the private
  /// half. The subject is a placeholder — the server sets the real identity
  /// (account + device) on the certificate it issues.
  static func csrPem() throws -> String {
    let k = try key()
    let subject = Der.seq(Der.set(Der.seq(Der.oid("2.5.4.3"), Der.tlv(Der.utf8, Array("expo-pdf-reader signing".utf8)))))
    // CertificationRequestInfo: version 0, subject, SPKI, [0] IMPLICIT empty attributes.
    let info = Der.seq(Der.integer([0]), subject, try spki(k), Der.tlv(0xA0, []))
    var e: Unmanaged<CFError>?
    guard let sig = SecKeyCreateSignature(k, .ecdsaSignatureMessageX962SHA256, Data(info) as CFData, &e) as Data? else {
      throw (e?.takeRetainedValue() as Error?) ?? PdfError("The signing key could not sign")
    }
    let csr = Der.seq(
      info,
      Der.seq(Der.oid("1.2.840.10045.4.3.2")), // ecdsa-with-SHA256
      Der.tlv(Der.bitString, [0] + [UInt8](sig)))
    return pem(csr, "CERTIFICATE REQUEST")
  }

  private static func pem(_ der: [UInt8], _ label: String) -> String {
    let b64 = Data(der).base64EncodedString()
    let lines = stride(from: 0, to: b64.count, by: 64).map { i -> String in
      let start = b64.index(b64.startIndex, offsetBy: i)
      let end = b64.index(start, offsetBy: min(64, b64.count - i))
      return String(b64[start..<end])
    }.joined(separator: "\n")
    return "-----BEGIN \(label)-----\n\(lines)\n-----END \(label)-----\n"
  }

  /// Forgets the key (a new one is made on the next signature).
  static func reset() {
    lock.lock(); defer { lock.unlock() }
    SecItemDelete([kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag] as CFDictionary)
  }
}
