import CryptoKit
import Foundation
import Security

/**
 * Signatures drawn once and kept, to put on pages. A signature can be misused,
 * so they stay on this phone: encrypted with a key of the Keychain (this
 * device only, never in a backup), in a file that backups skip, and never
 * synced with the annotations.
 *
 * Strokes are x, y pairs from 0 to 1 over the signature's own box; `aspect` is
 * the box's height over its width, `pen` the pen's width over the box's.
 */
final class SignatureStore {
  /// The key; made when missing only if `create`.
  typealias KeyProvider = (_ create: Bool) throws -> SymmetricKey

  private static let account = "expo.pdfreader.signatures"
  private static let lock = NSLock()
  private let file: URL
  private let key: KeyProvider

  init(directory: URL = AnnotationStore.directory(), key: @escaping KeyProvider = SignatureStore.keychainKey) {
    file = directory.appendingPathComponent("signatures.bin")
    self.key = key
  }

  private static func keychainKey(create: Bool) throws -> SymmetricKey {
    let item: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: account, kSecAttrAccount as String: account]
    var found: CFTypeRef?
    var status = SecItemCopyMatching(item.merging([kSecReturnData as String: true]) { a, _ in a } as CFDictionary, &found)
    if status == errSecSuccess, let d = found as? Data, d.count == 32 { return SymmetricKey(data: d) }
    if status == errSecItemNotFound, create {
      let k = SymmetricKey(size: .bits256)
      status = SecItemAdd(item.merging([
        kSecValueData as String: k.withUnsafeBytes { Data($0) },
        kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
      ]) { a, _ in a } as CFDictionary, nil)
      if status == errSecSuccess { return k }
    }
    throw AnnotationError("Cannot read the key of the signatures (Keychain \(status))")
  }

  private func read() throws -> [[String: Any]] {
    guard FileManager.default.fileExists(atPath: file.path) else { return [] }
    // Nonce, then the ciphertext and its tag.
    let box = try AES.GCM.SealedBox(combined: Data(contentsOf: file))
    let plain = try AES.GCM.open(box, using: key(false))
    return try JSONSerialization.jsonObject(with: plain) as? [[String: Any]] ?? []
  }

  private func write(_ a: [[String: Any]]) throws {
    guard let sealed = try AES.GCM.seal(Data(AnnotationStore.jsonText(a).utf8), using: key(true)).combined else {
      throw AnnotationError("Could not save the signature")
    }
    var part = file.appendingPathExtension("part")
    #if os(iOS)
    try sealed.write(to: part, options: .completeFileProtection)
    #else
    try sealed.write(to: part)
    #endif
    var skip = URLResourceValues()
    skip.isExcludedFromBackup = true
    try part.setResourceValues(skip)
    if rename(part.path, file.path) != 0 { throw AnnotationError("Could not save the signature") }
  }

  private func locked<T>(_ block: () throws -> T) rethrows -> T {
    Self.lock.lock()
    defer { Self.lock.unlock() }
    return try block()
  }

  func list() throws -> [[String: Any]] {
    try locked { try read() }
  }

  func save(_ m: [String: Any]) throws -> [String: Any] {
    try locked {
      let all = try read()
      if all.count >= 20 { throw AnnotationError("20 signatures at most: delete one first") }
      let strokes = AnnotationStore.strokes(m["strokes"]).filter { $0.count >= 2 }
      if strokes.isEmpty { throw AnnotationError("Nothing drawn") }
      guard let aspect = AnnotationStore.number(m["aspect"]), let pen = AnnotationStore.number(m["pen"]), aspect.isFinite, pen.isFinite else {
        throw AnnotationError("A signature needs its aspect and its pen")
      }
      let o: [String: Any] = [
        "id": UUID().uuidString.lowercased(),
        "color": m["color"] as? String ?? "#0D47A1",
        "aspect": aspect,
        "pen": pen,
        "strokes": strokes.map { $0.map { Double($0) } },
        "createdAt": Double(AnnotationStore.now()),
      ]
      try write([o] + all)
      return o
    }
  }

  func remove(_ id: String) throws {
    try locked { try write(read().filter { $0["id"] as? String != id }) }
  }
}
