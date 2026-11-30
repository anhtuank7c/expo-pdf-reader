import CryptoKit
import Foundation

/// Checks the server's signature on a license: ECDSA P-256 over its canonical
/// JSON without `signature`, so an edited license fails, also offline.
struct LicenseVerifier {
  private let key: P256.Signing.PublicKey

  init(_ publicKey: String) throws {
    guard let d = Data(base64Encoded: publicKey) else { throw PdfError("Bad license key") }
    key = try P256.Signing.PublicKey(derRepresentation: d)
  }

  func verify(_ license: [String: Any]) -> Bool {
    guard let s = license["signature"] as? String, let der = Data(base64Encoded: s), let sig = try? P256.Signing.ECDSASignature(derRepresentation: der) else { return false }
    var doc = license
    doc["signature"] = nil
    return key.isValidSignature(sig, for: Data(Self.canonical(doc).utf8))
  }

  /// JSON.stringify with sorted keys and no spaces.
  static func canonical(_ v: Any) -> String {
    switch v {
    case let d as [String: Any]:
      // JavaScript sorts by UTF-16 units.
      let keys = d.keys.sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }
      return "{" + keys.map { quote($0) + ":" + canonical(d[$0] ?? NSNull()) }.joined(separator: ",") + "}"
    case let a as [Any]: return "[" + a.map(canonical).joined(separator: ",") + "]"
    case let s as String: return quote(s)
    case let n as NSNumber:
      if CFGetTypeID(n) == CFBooleanGetTypeID() { return n.boolValue ? "true" : "false" }
      // Integral values only in licenses.
      let x = n.doubleValue
      return x == x.rounded() && abs(x) < 9e15 ? String(Int64(x)) : "\(x)"
    default: return "null"
    }
  }

  private static func quote(_ s: String) -> String {
    var o = "\""
    for u in s.unicodeScalars {
      switch u {
      case "\"": o += "\\\""
      case "\\": o += "\\\\"
      case "\u{8}": o += "\\b"
      case "\u{C}": o += "\\f"
      case "\n": o += "\\n"
      case "\r": o += "\\r"
      case "\t": o += "\\t"
      default:
        if u.value < 0x20 { o += String(format: "\\u%04x", u.value) } else { o.unicodeScalars.append(u) }
      }
    }
    return o + "\""
  }
}
