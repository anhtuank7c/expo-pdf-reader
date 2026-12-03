import CoreGraphics
import Foundation
import SQLite3

/// An error of the reader's data layer; `status` is the HTTP status of a failed sync.
struct AnnotationError: LocalizedError {
  let message: String
  var status: Int?
  init(_ message: String, status: Int? = nil) {
    self.message = message
    self.status = status
  }
  var errorDescription: String? { message }
}

/// Files in the app's container are written down relative to it: iOS moves the
/// container (its path has a UUID) on updates and restores.
enum StoredPath {
  private static let home = plain(NSHomeDirectory())
  private static let container = Rx("^.*/Containers/Data/Application/[0-9A-Fa-f-]{36}/")

  /// The same file under /private/var and /var.
  private static func plain(_ path: String) -> String {
    path.hasPrefix("/private/var/") ? String(path.dropFirst("/private".count)) : path
  }

  static func pack(_ path: String) -> String {
    let p = plain(path)
    if p.hasPrefix(home + "/") { return "~/" + p.dropFirst(home.count + 1) }
    // A path JS kept from before the container moved.
    let u = Array(p.utf16)
    if let m = container.first(u) { return "~/" + Array(u[m.range.upperBound...]).string }
    return p
  }

  static func unpack(_ stored: String) -> String {
    stored.hasPrefix("~/") ? home + "/" + stored.dropFirst(2) : stored
  }

  /// Where the file at `path` is now.
  static func current(_ path: String) -> String { unpack(pack(path)) }
}

/// Bits in the byte order of java.util.BitSet (the stored and the wire format).
struct BitSet: Equatable {
  private var bytes: [UInt8]

  init() { bytes = [] }
  init(bytes: Data) {
    self.bytes = Array(bytes)
    trim()
  }

  private mutating func trim() {
    while bytes.last == 0 { bytes.removeLast() }
  }

  /// Without the zeros at the end.
  func toData() -> Data { Data(bytes) }

  var isEmpty: Bool { bytes.isEmpty }
  var cardinality: Int { bytes.reduce(0) { $0 + $1.nonzeroBitCount } }

  func get(_ i: Int) -> Bool { i >= 0 && i >> 3 < bytes.count && bytes[i >> 3] & (1 << UInt8(i & 7)) != 0 }

  mutating func set(_ i: Int) {
    guard i >= 0, i < 1 << 24 else { return }
    if i >> 3 >= bytes.count { bytes += [UInt8](repeating: 0, count: (i >> 3) + 1 - bytes.count) }
    bytes[i >> 3] |= 1 << UInt8(i & 7)
  }

  mutating func or(_ other: BitSet) {
    if other.bytes.count > bytes.count { bytes += [UInt8](repeating: 0, count: other.bytes.count - bytes.count) }
    for i in other.bytes.indices { bytes[i] |= other.bytes[i] }
  }
}

/**
 * The reader's own data, on the phone, in SQLite: highlights, notes on the
 * page, handwriting, bookmarks, and how far each document was read.
 *
 * Documents are keyed by `book:<id>` for books of the server, `pdf:<file id>`
 * for files (the permanent PDF identifier, which a signed or annotated copy
 * keeps). Positions are normalized to the displayed page (0..1 from the top
 * left), so they hold at any zoom and on any screen.
 *
 * Nothing is deleted outright: a deletion is a tombstone with a newer
 * `updatedAt`, and every change marks the row dirty, so a sync can send what
 * changed and the last write wins on both sides (see AnnotationSync).
 *
 * Thread-safe. Locks are taken in one order: history, then pace, then the
 * database; nothing else is called while the database's is held.
 */
final class AnnotationStore {
  struct Annotation: Equatable {
    var id: String
    var doc: String
    var page: Int
    /// highlight | note | ink | bookmark
    var kind: String
    /// ARGB.
    var color: UInt32
    /// Highlight boxes, one per line.
    var rects: [CGRect] = []
    /// The highlighted text.
    var text: String = ""
    /// The note written by the reader (on a note, or on a highlight).
    var note: String = ""
    /// Handwriting: strokes of x, y pairs.
    var strokes: [[Float]] = []
    /// Stroke width, as a fraction of the page width.
    var inkWidth: Float = 0.004
    /// Where a note sits on the page (its top left).
    var x: Float = 0
    var y: Float = 0
    var createdAt: Int64 = 0
    var updatedAt: Int64 = 0
    var deleted: Bool = false

    /// The area it covers on its page, for hit tests.
    func bounds() -> CGRect {
      switch kind {
      case "highlight":
        guard let first = rects.first else { return .zero }
        return rects.reduce(first) { $1.width > 0 && $1.height > 0 ? $0.union($1) : $0 }
      case "ink":
        var l = Float.infinity, t = Float.infinity, r = -Float.infinity, b = -Float.infinity
        for s in strokes {
          for k in stride(from: 0, to: s.count - 1, by: 2) {
            l = min(l, s[k]); r = max(r, s[k])
            t = min(t, s[k + 1]); b = max(b, s[k + 1])
          }
        }
        guard l <= r, t <= b else { return .null }
        let m = CGFloat(inkWidth * 2)
        return CGRect(x: CGFloat(l) - m, y: CGFloat(t) - m, width: CGFloat(r - l) + 2 * m, height: CGFloat(b - t) + 2 * m)
      case "note": return CGRect(x: CGFloat(x), y: CGFloat(y), width: 0.4, height: 0.12)
      default: return CGRect(x: 0.86, y: 0, width: 0.14, height: 0.08)
      }
    }
  }

  struct Progress: Equatable {
    var doc: String
    var page: Int
    var pageCount: Int
    var read: BitSet
    var updatedAt: Int64
  }

  static let shared: AnnotationStore = {
    let dir = directory()
    return AnnotationStore(path: dir.appendingPathComponent("expo-pdf-reader.db").path)
  }()

  /// Application Support/expo-pdf-reader, made when missing. New files in it take its protection.
  static func directory() -> URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support")
    let dir = base.appendingPathComponent("expo-pdf-reader", isDirectory: true)
    try? FileManager.default.createDirectory(
      at: dir, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    return dir
  }

  private let path: String
  private let lock = NSRecursiveLock()
  private var handle: OpaquePointer?

  /// Undo and redo of the changes made through `put` and `delete`.
  let history = AnnotationHistory()

  init(path: String) {
    self.path = path
    history.store = self
  }

  deinit {
    sqlite3_close_v2(handle)
  }

  private func locked<T>(_ block: () throws -> T) rethrows -> T {
    lock.lock()
    defer { lock.unlock() }
    return try block()
  }

  /* --- SQLite ------------------------------------------------------------------------ */

  /// Opened when first used, and again later if it could not be (before the first unlock). Lock held.
  private func db() throws -> OpaquePointer {
    if let handle { return handle }
    var flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
    #if os(iOS)
    flags |= SQLITE_OPEN_FILEPROTECTION_COMPLETEUNTILFIRSTUSERAUTHENTICATION
    #endif
    var opened: OpaquePointer?
    guard sqlite3_open_v2(path, &opened, flags, nil) == SQLITE_OK, let db = opened else {
      let message = opened.map { String(cString: sqlite3_errmsg($0)) } ?? "out of memory"
      sqlite3_close_v2(opened)
      throw AnnotationError("Cannot open the annotations: \(message)")
    }
    sqlite3_busy_timeout(db, 5000)
    do {
      _ = try query(db, "PRAGMA journal_mode = WAL", []) { _ in }
      try run(db, "BEGIN IMMEDIATE", [])
      do {
        if try query(db, "PRAGMA user_version", [], { $0.int(0) }).first == 0 { try create(db) }
        try run(db, "COMMIT", [])
      } catch {
        try? run(db, "ROLLBACK", [])
        throw error
      }
    } catch {
      sqlite3_close_v2(db)
      throw error
    }
    handle = db
    return db
  }

  private func create(_ db: OpaquePointer) throws {
    try run(db, """
      CREATE TABLE annotations (
        id TEXT PRIMARY KEY, doc TEXT NOT NULL, page INTEGER NOT NULL, kind TEXT NOT NULL,
        color INTEGER NOT NULL, rects TEXT, text TEXT, note TEXT, ink TEXT, x REAL, y REAL,
        created INTEGER NOT NULL, updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
        dirty INTEGER NOT NULL DEFAULT 1)
      """, [])
    try run(db, "CREATE INDEX annotations_doc ON annotations(doc, deleted)", [])
    try run(db, """
      CREATE TABLE progress (
        doc TEXT PRIMARY KEY, page INTEGER NOT NULL, pages INTEGER NOT NULL, read BLOB,
        updated INTEGER NOT NULL, dirty INTEGER NOT NULL DEFAULT 1)
      """, [])
    try run(db, "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)", [])
    try run(db, "PRAGMA user_version = 1", [])
  }

  private enum Value {
    case text(String), int(Int64), real(Double), blob(Data)
  }

  private struct Row {
    let stmt: OpaquePointer
    func int(_ i: Int32) -> Int64 { sqlite3_column_int64(stmt, i) }
    func real(_ i: Int32) -> Double { sqlite3_column_double(stmt, i) }
    func text(_ i: Int32) -> String {
      guard let p = sqlite3_column_text(stmt, i) else { return "" }
      return String(decoding: UnsafeBufferPointer(start: p, count: Int(sqlite3_column_bytes(stmt, i))), as: UTF8.self)
    }
    func blob(_ i: Int32) -> Data {
      guard let p = sqlite3_column_blob(stmt, i) else { return Data() }
      return Data(bytes: p, count: Int(sqlite3_column_bytes(stmt, i)))
    }
  }

  private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

  private func query<T>(_ db: OpaquePointer, _ sql: String, _ args: [Value], _ row: (Row) throws -> T) throws -> [T] {
    var prepared: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &prepared, nil) == SQLITE_OK, let stmt = prepared else {
      throw AnnotationError("SQLite: \(String(cString: sqlite3_errmsg(db)))")
    }
    defer { sqlite3_finalize(stmt) }
    for (k, v) in args.enumerated() {
      let i = Int32(k + 1)
      switch v {
      case .text(let s):
        // With its length: a text may hold a NUL.
        let u = Array(s.utf8CString)
        sqlite3_bind_text(stmt, i, u, Int32(clamping: u.count - 1), Self.transient)
      case .int(let n): sqlite3_bind_int64(stmt, i, n)
      case .real(let d): sqlite3_bind_double(stmt, i, d)
      case .blob(let d):
        let b = [UInt8](d)
        if b.isEmpty { sqlite3_bind_zeroblob(stmt, i, 0) } else { sqlite3_bind_blob(stmt, i, b, Int32(clamping: b.count), Self.transient) }
      }
    }
    var out: [T] = []
    while true {
      switch sqlite3_step(stmt) {
      case SQLITE_ROW: out.append(try row(Row(stmt: stmt)))
      case SQLITE_DONE: return out
      default: throw AnnotationError("SQLite: \(String(cString: sqlite3_errmsg(db)))")
      }
    }
  }

  private func run(_ db: OpaquePointer, _ sql: String, _ args: [Value]) throws {
    _ = try query(db, sql, args) { _ in }
  }

  private func transaction<T>(_ block: (OpaquePointer) throws -> T) throws -> T {
    try locked {
      let db = try db()
      try run(db, "BEGIN IMMEDIATE", [])
      do {
        let r = try block(db)
        try run(db, "COMMIT", [])
        return r
      } catch {
        try? run(db, "ROLLBACK", [])
        throw error
      }
    }
  }

  /// For reads, which answer as if nothing were there when the database cannot be read.
  private func reading<T>(_ fallback: T, _ block: (OpaquePointer) throws -> T) -> T {
    locked {
      do {
        return try block(try db())
      } catch {
        NSLog("ExpoPdfReader: %@", error.localizedDescription)
        return fallback
      }
    }
  }

  /* --- listeners ------------------------------------------------------------------ */

  private let listeners = ChangeListeners()

  /// Called on the main thread with the document whose annotations changed. Keep the token to remove it.
  @discardableResult
  func addListener(_ l: @escaping (String) -> Void) -> UUID { listeners.add(l) }
  func removeListener(_ token: UUID) { listeners.remove(token) }

  /* --- annotations ------------------------------------------------------------------ */

  private static let columns = "id, doc, page, kind, color, rects, text, note, ink, x, y, created, updated, deleted"

  func list(_ doc: String, includeDeleted: Bool = false) -> [Annotation] {
    reading([]) { db in
      try query(db, "SELECT \(Self.columns) FROM annotations WHERE doc = ?\(includeDeleted ? "" : " AND deleted = 0") ORDER BY page, created", [.text(doc)], Self.read)
    }
  }

  func get(_ id: String) -> Annotation? {
    reading(nil) { try find($0, id) }
  }

  private func find(_ db: OpaquePointer, _ id: String) throws -> Annotation? {
    try query(db, "SELECT \(Self.columns) FROM annotations WHERE id = ?", [.text(id)], Self.read).first
  }

  private var paceValue: ReadingPace?
  private let paceLock = NSLock()

  /// The reader's reading speed, for auto scrolling.
  var pace: ReadingPace {
    paceLock.lock()
    defer { paceLock.unlock() }
    if let p = paceValue { return p }
    let p = ReadingPace(self)
    paceValue = p
    return p
  }

  static func now() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

  /**
   * Adds or changes an annotation (a new id when it has none). `record`:
   * false for changes that are not the reader's own steps (undo, redo).
   */
  @discardableResult
  func put(_ a: Annotation, record: Bool = true) throws -> Annotation {
    let (old, saved): (Annotation?, Annotation) = try transaction { db in
      let now = Self.now()
      let old = a.id.isEmpty ? nil : try find(db, a.id)
      var saved = a
      if a.id.isEmpty { saved.id = UUID().uuidString.lowercased() }
      saved.createdAt = old?.createdAt ?? (a.createdAt > 0 ? a.createdAt : now)
      saved.updatedAt = max(now, (old?.updatedAt ?? 0) &+ 1)
      try insert(db, saved, dirty: true)
      return (old, saved)
    }
    // Not under the database's lock: the history has its own, taken first.
    if record { history.record(old, saved) }
    listeners.changed(saved.doc)
    return saved
  }

  func delete(_ id: String) throws {
    guard var a = get(id) else { return }
    a.deleted = true
    try put(a)
  }

  /// The page's bookmark, if any.
  func bookmark(_ doc: String, _ page: Int) -> Annotation? {
    list(doc).first { $0.kind == "bookmark" && $0.page == page }
  }

  /* --- reading progress ------------------------------------------------------------- */

  private static func readProgress(_ r: Row) -> Progress {
    Progress(doc: r.text(0), page: Int(r.int(1)), pageCount: Int(r.int(2)), read: BitSet(bytes: r.blob(3)), updatedAt: r.int(4))
  }

  private func findProgress(_ db: OpaquePointer, _ doc: String) throws -> Progress? {
    try query(db, "SELECT doc, page, pages, read, updated FROM progress WHERE doc = ?", [.text(doc)], Self.readProgress).first
  }

  func progress(_ doc: String) -> Progress? {
    reading(nil) { try findProgress($0, doc) }
  }

  /// Pages read stay read: an open reader does not know those a sync brought meanwhile.
  /// What is to be sent is newer than what it replaces, as with annotations, even when
  /// that came from a device whose clock is ahead.
  func saveProgress(_ p: Progress, dirty: Bool = true) throws {
    try transaction { db in
      var merged = p
      if let old = try findProgress(db, p.doc) {
        merged.read.or(old.read)
        if dirty, old.updatedAt < .max { merged.updatedAt = max(p.updatedAt, old.updatedAt + 1) }
      }
      try writeProgress(db, merged, dirty: dirty)
    }
  }

  private func writeProgress(_ db: OpaquePointer, _ p: Progress, dirty: Bool) throws {
    try run(db, "INSERT OR REPLACE INTO progress (doc, page, pages, read, updated, dirty) VALUES (?, ?, ?, ?, ?, ?)", [
      .text(p.doc), .int(Int64(p.page)), .int(Int64(p.pageCount)), .blob(p.read.toData()), .int(p.updatedAt), .int(dirty ? 1 : 0),
    ])
  }

  /* --- sync --------------------------------------------------------------------------- */

  func meta(_ key: String) -> String? {
    reading(nil) { try query($0, "SELECT value FROM meta WHERE key = ?", [.text(key)]) { $0.text(0) }.first }
  }

  func setMeta(_ key: String, _ value: String) throws {
    try locked { try run(db(), "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", [.text(key), .text(value)]) }
  }

  func removeMeta(_ key: String) throws {
    try locked { try run(db(), "DELETE FROM meta WHERE key = ?", [.text(key)]) }
  }

  /* --- copies the reader made (signed, or with handwriting written in) ---------------- */

  private func originKey(_ output: String) -> String { "copy:" + StoredPath.pack(output) }

  /// Where a copy came from, kept after the app closes: what was put in it, and the way back.
  func setOrigin(_ output: String, action: String, input: String, items: [Annotation], signer: String? = nil, page: Int = -1) throws {
    let o: [String: Any] = [
      "action": action, "input": StoredPath.pack(input), "sent": false, "at": Self.now(),
      "signer": signer ?? "", "page": page, "items": items.map(Self.toJson),
    ]
    try setMeta(originKey(output), Self.jsonText(o))
  }

  /// action, input (a path of today's container), sent, at, signer, page, items; nil for a file not made here.
  func origin(_ output: String) -> [String: Any]? {
    guard let s = meta(originKey(output)), var o = Self.parse(s) as? [String: Any], let input = o["input"] as? String else { return nil }
    o["input"] = StoredPath.unpack(input)
    return o
  }

  func originItems(_ o: [String: Any]) -> [Annotation] {
    (o["items"] as? [[String: Any]] ?? []).compactMap { try? Self.fromJson($0) }
  }

  func forgetOrigin(_ output: String) throws { try removeMeta(originKey(output)) }

  func markOriginSent(_ output: String) throws -> Bool {
    try transaction { _ in
      guard var o = origin(output) else { return false }
      o["sent"] = true
      o["input"] = StoredPath.pack(o["input"] as? String ?? "")
      try setMeta(originKey(output), Self.jsonText(o))
      return true
    }
  }

  /// Changes not sent yet: annotations (tombstones included) and progress.
  func dirty() -> (annotations: [Annotation], progress: [Progress]) {
    reading(([], [])) { try unsent($0) }
  }

  private func unsent(_ db: OpaquePointer) throws -> (annotations: [Annotation], progress: [Progress]) {
    (try query(db, "SELECT \(Self.columns) FROM annotations WHERE dirty = 1", [], Self.read),
     try query(db, "SELECT doc, page, pages, read, updated FROM progress WHERE dirty = 1", [], Self.readProgress))
  }

  private func isDirty(_ db: OpaquePointer, _ id: String) throws -> Bool {
    try query(db, "SELECT dirty FROM annotations WHERE id = ?", [.text(id)]) { $0.int(0) }.first == 1
  }

  private func isProgressDirty(_ db: OpaquePointer, _ doc: String) throws -> Bool {
    try query(db, "SELECT dirty FROM progress WHERE doc = ?", [.text(doc)]) { $0.int(0) }.first == 1
  }

  /// Marks what was sent as clean, unless it changed again meanwhile.
  func markSent(_ annotations: [Annotation], _ progress: [Progress]) throws {
    try transaction { db in
      for a in annotations { try run(db, "UPDATE annotations SET dirty = 0 WHERE id = ? AND updated = ?", [.text(a.id), .int(a.updatedAt)]) }
      for p in progress { try run(db, "UPDATE progress SET dirty = 0 WHERE doc = ? AND updated = ?", [.text(p.doc), .int(p.updatedAt)]) }
    }
  }

  /// Applies changes from elsewhere: the newer `updatedAt` wins, and pages read anywhere stay read.
  /// What is dated in the future was written when the clock was ahead: when it has been sent,
  /// the server's version is not older, whatever the times. Returns how many were taken.
  @discardableResult
  func applyRemote(_ annotations: [Annotation], _ progress: [Progress]) throws -> Int {
    var docs = Set<String>()
    let future = Self.now() + 60_000
    let taken: Int = try transaction { db in
      var taken = 0
      for a in annotations {
        if let local = try find(db, a.id), local.updatedAt >= a.updatedAt {
          if try local.updatedAt <= future || local == a || isDirty(db, a.id) { continue }
        }
        try insert(db, a, dirty: false)
        docs.insert(a.doc)
        taken += 1
      }
      for p in progress {
        let local = try findProgress(db, p.doc)
        var merged = p
        if let local {
          if try local.updatedAt >= p.updatedAt && (local.updatedAt <= future || isProgressDirty(db, p.doc)) { merged = local }
          merged.read = p.read
          merged.read.or(local.read)
          if merged == local { continue }
        }
        // To send: pages the other side lacks, or a newer position not sent yet.
        let unsent = try merged.updatedAt > p.updatedAt && isProgressDirty(db, p.doc)
        try writeProgress(db, merged, dirty: merged.read != p.read || unsent)
        taken += 1
      }
      return taken
    }
    docs.forEach(listeners.changed)
    return taken
  }

  /* --- rows and JSON --------------------------------------------------------------------- */

  private func insert(_ db: OpaquePointer, _ a: Annotation, dirty: Bool) throws {
    try run(db, "INSERT OR REPLACE INTO annotations (\(Self.columns), dirty) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      .text(a.id), .text(a.doc), .int(Int64(a.page)), .text(a.kind), .int(Int64(Int32(bitPattern: a.color))),
      .text(try Self.jsonText(a.rects.map(Self.edges))), .text(a.text), .text(a.note),
      .text(try Self.jsonText(Self.inkMap(a))),
      .real(Self.finite(a.x)), .real(Self.finite(a.y)), .int(a.createdAt), .int(a.updatedAt), .int(a.deleted ? 1 : 0), .int(dirty ? 1 : 0),
    ])
  }

  private static func read(_ r: Row) -> Annotation {
    let ink = parse(r.text(8)) as? [String: Any]
    return Annotation(
      id: r.text(0), doc: r.text(1), page: Int(r.int(2)), kind: r.text(3),
      color: UInt32(truncatingIfNeeded: r.int(4)),
      rects: rects(parse(r.text(5))), text: r.text(6), note: r.text(7),
      strokes: strokes(ink?["strokes"]), inkWidth: float(ink?["width"]) ?? 0.004,
      x: Float(r.real(9)), y: Float(r.real(10)), createdAt: r.int(11), updatedAt: r.int(12), deleted: r.int(13) == 1)
  }

  static let yellow: UInt32 = 0xFFFF_EB3B

  /// JSON has no NaN nor infinity.
  private static func finite(_ f: Float) -> Double { f.isFinite ? Double(f) : 0 }

  /// left, top, right, bottom, as single floats (what they were before CGRect held a width).
  private static func edges(_ r: CGRect) -> [Double] {
    [r.origin.x, r.origin.y, r.origin.x + r.size.width, r.origin.y + r.size.height].map { finite(Float($0)) }
  }

  private static func inkMap(_ a: Annotation, strokes: Bool = true) -> [String: Any] {
    let points: [[Double]] = strokes ? a.strokes.map { $0.map(finite) } : []
    return ["width": finite(a.inkWidth), "strokes": points]
  }

  /// A JSON or JS number (never a boolean, nor NaN).
  static func number(_ v: Any?) -> Double? {
    guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), !n.doubleValue.isNaN else { return nil }
    return n.doubleValue
  }

  private static func float(_ v: Any?) -> Float? {
    guard let d = number(v) else { return nil }
    let f = Float(d)
    return f.isFinite ? f : nil
  }

  static func int64(_ v: Any?) -> Int64? {
    guard let d = number(v) else { return nil }
    if let n = v as? NSNumber, !CFNumberIsFloatType(n) { return n.int64Value }
    return d >= 9.2e18 ? .max : d <= -9.2e18 ? .min : Int64(d)
  }

  static func int(_ v: Any?) -> Int? {
    int64(v).map { Int(Int32(clamping: $0)) }
  }

  static func bool(_ v: Any?) -> Bool {
    guard let n = v as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return false }
    return n.boolValue
  }

  private static func rects(_ v: Any?) -> [CGRect] {
    (v as? [Any] ?? []).compactMap { r in
      let f = (r as? [Any] ?? []).compactMap(float).map { CGFloat($0) }
      return f.count == 4 ? CGRect(x: f[0], y: f[1], width: f[2] - f[0], height: f[3] - f[1]) : nil
    }
  }

  /// A stroke with something else than numbers is left out: its x and y would no longer pair.
  static func strokes(_ v: Any?) -> [[Float]] {
    (v as? [Any] ?? []).compactMap { s in
      guard let a = s as? [Any] else { return nil }
      let f = a.compactMap(float)
      return f.count == a.count ? f : nil
    }
  }

  static func jsonText(_ o: Any) throws -> String {
    guard JSONSerialization.isValidJSONObject(o) else { throw AnnotationError("Not JSON") }
    return String(decoding: try JSONSerialization.data(withJSONObject: o, options: [.withoutEscapingSlashes]), as: UTF8.self)
  }

  private static func parse(_ s: String) -> Any? {
    s.isEmpty ? nil : try? JSONSerialization.jsonObject(with: Data(s.utf8))
  }

  static func colorHex(_ argb: UInt32) -> String { String(format: "#%06X", argb & 0xFFFFFF) }

  private static let colorNames: [String: UInt32] = [
    "black": 0xFF000000, "darkgray": 0xFF444444, "gray": 0xFF888888, "lightgray": 0xFFCCCCCC, "white": 0xFFFFFFFF,
    "red": 0xFFFF0000, "green": 0xFF00FF00, "blue": 0xFF0000FF, "yellow": 0xFFFFFF00, "cyan": 0xFF00FFFF,
    "magenta": 0xFFFF00FF, "aqua": 0xFF00FFFF, "fuchsia": 0xFFFF00FF, "darkgrey": 0xFF444444, "grey": 0xFF888888,
    "lightgrey": 0xFFCCCCCC, "lime": 0xFF00FF00, "maroon": 0xFF800000, "navy": 0xFF000080, "olive": 0xFF808000,
    "purple": 0xFF800080, "silver": 0xFFC0C0C0, "teal": 0xFF008080,
  ]

  /// #RRGGBB, #AARRGGBB, or a name, as android.graphics.Color reads them.
  static func parseColor(_ s: String?, _ fallback: UInt32 = yellow) -> UInt32 {
    guard let s, !s.isEmpty else { return fallback }
    if s.hasPrefix("#") {
      let hex = s.utf8.dropFirst()
      guard hex.count == 6 || hex.count == 8, hex.allSatisfy({ isxdigit(Int32($0)) != 0 }), let v = UInt32(s.dropFirst(), radix: 16) else { return fallback }
      return hex.count == 6 ? v | 0xFF000000 : v
    }
    return colorNames[s.lowercased()] ?? fallback
  }

  /// The shape JS and the server see (NSNull where a value is null). Without
  /// `strokes`, handwriting comes without its points (a signature keeps them):
  /// a list of thousands of strokes is megabytes over the bridge, for a row
  /// that shows none.
  static func toMap(_ a: Annotation, strokes: Bool = true) -> [String: Any] {
    [
      "id": a.id, "doc": a.doc, "page": a.page, "kind": a.kind, "color": colorHex(a.color),
      "rects": a.rects.map(edges), "text": a.text, "note": a.note,
      "ink": a.kind == "ink" ? inkMap(a, strokes: strokes || a.text == "signature") as Any : NSNull(),
      "x": finite(a.x), "y": finite(a.y),
      "createdAt": Double(a.createdAt), "updatedAt": Double(a.updatedAt), "deleted": a.deleted,
    ]
  }

  static func toJson(_ a: Annotation) -> [String: Any] {
    var m = toMap(a)
    m["createdAt"] = a.createdAt
    m["updatedAt"] = a.updatedAt
    return m
  }

  /// From JS or from the server (JSON): the same fields. `doc` and `page` are required.
  static func fromMap(_ m: [String: Any], doc: String? = nil) throws -> Annotation {
    guard let doc = doc ?? m["doc"] as? String, let page = int(m["page"]) else {
      throw AnnotationError("An annotation needs a document and a page")
    }
    let ink = m["ink"] as? [String: Any]
    return Annotation(
      id: m["id"] as? String ?? "", doc: doc, page: page,
      kind: m["kind"] as? String ?? "highlight", color: parseColor(m["color"] as? String),
      rects: rects(m["rects"]), text: m["text"] as? String ?? "", note: m["note"] as? String ?? "",
      strokes: strokes(ink?["strokes"]), inkWidth: float(ink?["width"]) ?? 0.004,
      x: float(m["x"]) ?? 0, y: float(m["y"]) ?? 0,
      createdAt: int64(m["createdAt"]) ?? 0, updatedAt: int64(m["updatedAt"]) ?? 0,
      deleted: bool(m["deleted"]))
  }

  static func fromJson(_ o: [String: Any]) throws -> Annotation { try fromMap(o) }

  /// The JSON object in `data` (nulls are NSNull, which JS sees as null).
  static func jsonToMap(_ data: Data) throws -> [String: Any] {
    guard let o = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw AnnotationError("Not a JSON object") }
    return o
  }

  static func progressToJson(_ p: Progress) -> [String: Any] {
    ["doc": p.doc, "page": p.page, "pageCount": p.pageCount, "read": p.read.toData().base64EncodedString(), "updatedAt": p.updatedAt]
  }

  static func progressFromJson(_ o: [String: Any]) throws -> Progress {
    guard let doc = o["doc"] as? String, let page = int(o["page"]), let updated = int64(o["updatedAt"]) else {
      throw AnnotationError("Reading progress needs a document, a page and a time")
    }
    let read = Data(base64Encoded: o["read"] as? String ?? "", options: .ignoreUnknownCharacters) ?? Data()
    return Progress(doc: doc, page: page, pageCount: int(o["pageCount"]) ?? 0, read: BitSet(bytes: read), updatedAt: updated)
  }
}

/// Callbacks of the store and of the history, called on the main thread.
final class ChangeListeners {
  private let lock = NSLock()
  private var all: [(UUID, (String) -> Void)] = []

  func add(_ l: @escaping (String) -> Void) -> UUID {
    lock.lock()
    defer { lock.unlock() }
    let token = UUID()
    all.append((token, l))
    return token
  }

  func remove(_ token: UUID) {
    lock.lock()
    defer { lock.unlock() }
    all.removeAll { $0.0 == token }
  }

  func changed(_ doc: String) {
    DispatchQueue.main.async { [self] in
      lock.lock()
      let now = all
      lock.unlock()
      for (_, l) in now { l(doc) }
    }
  }
}
