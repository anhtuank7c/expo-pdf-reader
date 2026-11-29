import CryptoKit
import Foundation
import Security

/// The device's two keys. Signing: P-256 in the Secure Enclave (the Keychain
/// where there is none), never exportable. Unwrapping: RSA, which the Secure
/// Enclave does not have, so a Keychain key of this device only. A content key
/// is therefore unwrapped into the app's memory, unlike on Android 9+.
enum DeviceKeys {
  private static let sign = "expo-pdf-reader.sign"
  private static let wrap = "expo-pdf-reader.wrap"
  private static let lock = NSRecursiveLock()

  private static func tag(_ t: String) -> Data { Data(t.utf8) }

  private static func find(_ t: String) -> SecKey? {
    let q: [String: Any] = [kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag(t), kSecReturnRef as String: true]
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let o = out, CFGetTypeID(o) == SecKeyGetTypeID() else { return nil }
    return (o as! SecKey)
  }

  private static func make(_ t: String, _ type: CFString, _ bits: Int, enclave: Bool) throws {
    var flags: SecAccessControlCreateFlags = []
    if enclave { flags.insert(.privateKeyUsage) }
    var e: Unmanaged<CFError>?
    guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, flags, &e) else { throw PdfError("Can't protect the device key") }
    var a: [String: Any] = [
      kSecAttrKeyType as String: type, kSecAttrKeySizeInBits as String: bits,
      kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: true, kSecAttrApplicationTag as String: tag(t), kSecAttrAccessControl as String: access] as [String: Any],
    ]
    if enclave { a[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave }
    if SecKeyCreateRandomKey(a as CFDictionary, &e) == nil { throw PdfError("Can't make the device key: \(e?.takeRetainedValue().localizedDescription ?? "")") }
  }

  static func ensure() throws {
    lock.lock(); defer { lock.unlock() }
    if find(sign) == nil || find(wrap) == nil { try generate() }
  }

  static func generate() throws {
    lock.lock(); defer { lock.unlock() }
    reset()
    if SecureEnclave.isAvailable { try? make(sign, kSecAttrKeyTypeECSECPrimeRandom, 256, enclave: true) }
    if find(sign) == nil { try make(sign, kSecAttrKeyTypeECSECPrimeRandom, 256, enclave: false) }
    try make(wrap, kSecAttrKeyTypeRSA, 2048, enclave: false)
  }

  static func reset() {
    lock.lock(); defer { lock.unlock() }
    for t in [sign, wrap] { SecItemDelete([kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag(t)] as CFDictionary) }
  }

  private static func key(_ t: String) throws -> SecKey {
    guard let k = find(t) else { throw PdfError("The device key is missing: sign in again") }
    return k
  }
  private static func publicBytes(_ t: String) throws -> Data {
    guard let p = SecKeyCopyPublicKey(try key(t)), let d = SecKeyCopyExternalRepresentation(p, nil) else { throw PdfError("No public key") }
    return d as Data
  }

  /// The raw 65-byte point, which the server takes from iOS.
  static func signPublicKey() throws -> String { try publicBytes(sign).base64EncodedString() }

  /// X.509 SubjectPublicKeyInfo around the PKCS #1 key Security exports.
  static func wrapPublicKey() throws -> String {
    func der(_ tag: UInt8, _ body: Data) -> Data {
      var len = Data()
      if body.count < 128 { len.append(UInt8(body.count)) } else {
        var n = body.count
        var bytes: [UInt8] = []
        while n > 0 { bytes.insert(UInt8(n & 255), at: 0); n >>= 8 }
        len.append(0x80 | UInt8(bytes.count))
        len.append(contentsOf: bytes)
      }
      return Data([tag]) + len + body
    }
    let rsa = Data([0x30, 0x0D, 0x06, 0x09, 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x01, 0x05, 0x00])
    return der(0x30, rsa + der(0x03, Data([0]) + (try publicBytes(wrap)))).base64EncodedString()
  }

  static func signature(_ message: Data) throws -> Data {
    var e: Unmanaged<CFError>?
    guard let s = SecKeyCreateSignature(try key(sign), .ecdsaSignatureMessageX962SHA256, message as CFData, &e) else {
      throw PdfError("Can't sign: \(e?.takeRetainedValue().localizedDescription ?? "")")
    }
    return s as Data
  }

  /// RSA-OAEP with SHA-1 and MGF1-SHA-1, as the server wraps content keys.
  static func unwrap(_ wrapped: Data) throws -> SymmetricKey {
    guard let d = SecKeyCreateDecryptedData(try key(wrap), .rsaEncryptionOAEPSHA1, wrapped as CFData, nil) else { throw PdfError("Can't unwrap the key of this book") }
    return SymmetricKey(data: d as Data)
  }
}
