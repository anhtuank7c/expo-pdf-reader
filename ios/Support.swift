import CryptoKit
import Foundation

struct PdfError: LocalizedError {
  let message: String
  /// A short tag the JS side can branch on, e.g. `"password"` when the document needs one.
  let code: String?
  init(_ message: String, code: String? = nil) {
    self.message = message
    self.code = code
  }
  var errorDescription: String? { message }
}

func sha256Hex(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
func sha256Hex(_ s: String) -> String { sha256Hex(Data(s.utf8)) }

func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

/// "file:///a%20b.pdf" or a plain path, as a path.
func plainPath(_ uri: String) -> String {
  guard uri.hasPrefix("file://") else { return uri }
  return URL(string: uri)?.path ?? String(uri.dropFirst(7)).removingPercentEncoding ?? String(uri.dropFirst(7))
}

enum Folders {
  private static func make(_ base: FileManager.SearchPathDirectory, _ name: String) -> URL {
    let u = FileManager.default.urls(for: base, in: .userDomainMask)[0].appendingPathComponent("expo-pdf-reader").appendingPathComponent(name)
    try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    return u
  }
  static func cache(_ name: String) -> URL { make(.cachesDirectory, name) }
  static func support(_ name: String) -> URL { make(.applicationSupportDirectory, name) }
  /// Application Support, but never in a backup: what is of use on this
  /// device only (its registration, licenses wrapped to its keys) and the
  /// offline password hash, which a backup would hand to anyone guessing.
  static func deviceOnly(_ name: String) -> URL {
    var u = make(.applicationSupportDirectory, name)
    var v = URLResourceValues()
    v.isExcludedFromBackup = true
    try? u.setResourceValues(v)
    return u
  }
}

/// A lock around a value.
final class Locked<T> {
  private let lock = NSLock()
  private var value: T
  init(_ v: T) { value = v }
  func with<R>(_ f: (inout T) throws -> R) rethrows -> R {
    lock.lock(); defer { lock.unlock() }
    return try f(&value)
  }
  var get: T { with { $0 } }
  func set(_ v: T) { with { $0 = v } }
}

/// A small LRU; `cost` bounds it. Not thread-safe: kept inside a lock, or on one thread.
struct LRU<K: Hashable, V> {
  private var items: [K: (value: V, cost: Int, used: UInt64)] = [:]
  private var clock: UInt64 = 0
  private(set) var total = 0
  var limit: Int
  init(limit: Int) { self.limit = limit }

  mutating func get(_ k: K) -> V? {
    guard let i = items[k] else { return nil }
    clock += 1
    items[k] = (i.value, i.cost, clock)
    return i.value
  }
  mutating func put(_ k: K, _ v: V, cost: Int = 1) {
    if let old = items[k] { total -= old.cost }
    clock += 1
    items[k] = (v, cost, clock)
    total += cost
    while total > limit, items.count > 1, let eldest = items.min(by: { $0.value.used < $1.value.used }) {
      total -= eldest.value.cost
      items[eldest.key] = nil
    }
  }
  mutating func remove(_ k: K) {
    if let old = items.removeValue(forKey: k) { total -= old.cost }
  }
  mutating func removeWhere(_ pred: (K) -> Bool) {
    for k in items.keys where pred(k) { if let old = items.removeValue(forKey: k) { total -= old.cost } }
  }
  mutating func clear() { items = [:]; total = 0 }
}
