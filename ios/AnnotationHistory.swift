import Foundation

/**
 * Undo and redo, per document, for what the reader does: highlights, notes,
 * handwriting (stroke by stroke: each stroke is a new version of the page's
 * ink annotation), bookmarks, and signing.
 *
 * Annotations are never deleted outright (a deletion is a newer version
 * marked deleted), so undoing restores the version before, with a new
 * `updatedAt`: it syncs like any other change.
 *
 * Signing is a step on files: the signed copy is a draft until the app says
 * it was sent (`markSent`). Undoing a draft deletes it (overwritten first),
 * gives the handwriting written into it back, and tells the app to reopen the
 * file it was made from. Once sent, signing cannot be undone here: the other
 * side has the signed copy, and withdrawing consent is a matter for the
 * parties, not for a button. Signing again makes a new signature, with its
 * own time; a file step is never redone.
 *
 * The history lives as long as the app runs (like an editor's).
 */
final class AnnotationHistory {
  class Step {}
  final class Change: Step {
    let before: AnnotationStore.Annotation?
    let after: AnnotationStore.Annotation
    init(_ before: AnnotationStore.Annotation?, _ after: AnnotationStore.Annotation) {
      self.before = before
      self.after = after
    }
  }
  final class Group: Step {
    let changes: [Change]
    init(_ changes: [Change]) { self.changes = changes }
  }
  final class FileStep: Step {
    let action: String
    let input: String
    let output: String
    /// Annotations to put back when undone (the handwriting written into the file).
    let restore: [AnnotationStore.Annotation]
    fileprivate(set) var sent = false
    init(action: String, input: String, output: String, restore: [AnnotationStore.Annotation]) {
      self.action = action
      self.input = StoredPath.current(input)
      self.output = StoredPath.current(output)
      self.restore = restore
    }
  }

  private struct Stacks {
    var undo: [Step] = []
    var redo: [Step] = []
  }

  /// Set by the store that owns this history.
  weak var store: AnnotationStore?
  private var docs: [String: Stacks] = [:]
  private let limit = 200
  private var grouping: [Change]?
  private let lock = NSRecursiveLock()

  private let listeners = ChangeListeners()
  /// Called on the main thread with the document whose history changed. Keep the token to remove it.
  @discardableResult
  func addListener(_ l: @escaping (String) -> Void) -> UUID { listeners.add(l) }
  func removeListener(_ token: UUID) { listeners.remove(token) }

  private func locked<T>(_ block: () throws -> T) rethrows -> T {
    lock.lock()
    defer { lock.unlock() }
    return try block()
  }

  private func push(_ doc: String, _ step: Step) {
    var s = docs[doc] ?? Stacks()
    s.undo.append(step)
    if s.undo.count > limit { s.undo.removeFirst(s.undo.count - limit) }
    s.redo.removeAll()
    docs[doc] = s
    listeners.changed(doc)
  }

  /// Called by the store for every change made on the phone.
  func record(_ before: AnnotationStore.Annotation?, _ after: AnnotationStore.Annotation) {
    locked {
      if grouping != nil { grouping?.append(Change(before, after)) } else { push(after.doc, Change(before, after)) }
    }
  }

  /// Several changes undone as one (deleting a list, for instance).
  func group<T>(_ doc: String, _ block: () throws -> T) rethrows -> T {
    try locked {
      let outer = grouping
      grouping = []
      defer {
        let mine = grouping ?? []
        grouping = outer
        if !mine.isEmpty {
          if outer != nil { grouping?.append(contentsOf: mine) } else { push(doc, Group(mine)) }
        }
      }
      return try block()
    }
  }

  func pushFile(_ doc: String, _ step: FileStep) {
    locked { push(doc, step) }
  }

  private func owner() throws -> AnnotationStore {
    guard let store else { throw AnnotationError("The annotations are closed") }
    return store
  }

  /// The signed copy at `path` was sent: its signing can no longer be undone.
  @discardableResult
  func markSent(_ path: String) throws -> Bool {
    try locked {
      let path = StoredPath.current(path)
      var found = try owner().markOriginSent(path)
      for (doc, s) in docs {
        for case let step as FileStep in s.undo where step.output == path {
          step.sent = true
          found = true
          listeners.changed(doc)
        }
      }
      return found
    }
  }

  /**
   * The same as undoing the step that made `path`, at any time later (the
   * history ends with the app; where a copy came from is kept). Returns the
   * file to go back to.
   */
  @discardableResult
  func revertFile(_ path: String) throws -> String {
    try locked {
      let store = try owner()
      let path = StoredPath.current(path)
      guard let o = store.origin(path), let input = o["input"] as? String else { throw AnnotationError("This file was not signed here") }
      if AnnotationStore.bool(o["sent"]) { throw AnnotationError("The signed copy was sent: signing cannot be undone") }
      try requireInput(input)
      Self.wipe(path, from: Self.length(input))
      for a in store.originItems(o) { try store.put(a, record: false) }
      try store.forgetOrigin(path)
      for (doc, s) in docs {
        let kept = s.undo.filter { ($0 as? FileStep)?.output != path }
        if kept.count != s.undo.count {
          docs[doc]?.undo = kept
          listeners.changed(doc)
        }
      }
      return input
    }
  }

  private func requireInput(_ input: String) throws {
    if !FileManager.default.fileExists(atPath: input) {
      throw AnnotationError("The file it was made from is gone: \((input as NSString).lastPathComponent)")
    }
  }

  /// HistoryState (NSNull where there is no step).
  func state(_ doc: String) -> [String: Any] {
    locked {
      let u = docs[doc]?.undo.last
      let r = docs[doc]?.redo.last
      return [
        "doc": doc,
        "canUndo": u != nil && (u as? FileStep)?.sent != true,
        "canRedo": r != nil,
        "undo": u.map { describe($0) as Any } ?? NSNull(),
        "redo": r.map { describe($0) as Any } ?? NSNull(),
      ]
    }
  }

  /// Undoes the last step. Returns what was undone (and a file to reopen), or nil.
  @discardableResult
  func undo(_ doc: String) throws -> [String: Any]? {
    try locked {
      let store = try owner()
      guard let step = docs[doc]?.undo.last else { return nil }
      if let f = step as? FileStep, f.sent { throw AnnotationError("The signed copy was sent: signing cannot be undone") }
      var result = describe(step)
      if let c = step as? Change {
        try store.put(Self.before(c), record: false)
      } else if let g = step as? Group {
        for c in g.changes.reversed() { try store.put(Self.before(c), record: false) }
      } else if let f = step as? FileStep {
        // Without the file to go back to, the copy is all there is.
        try requireInput(f.input)
        Self.wipe(f.output, from: Self.length(f.input))
        for a in f.restore { try store.put(a, record: false) }
        try store.forgetOrigin(f.output)
        result["reopen"] = f.input
        result["removed"] = f.output
      }
      docs[doc]?.undo.removeLast()
      if !(step is FileStep) { docs[doc]?.redo.append(step) }
      listeners.changed(doc)
      return result
    }
  }

  @discardableResult
  func redo(_ doc: String) throws -> [String: Any]? {
    try locked {
      let store = try owner()
      guard let step = docs[doc]?.redo.last else { return nil }
      if let c = step as? Change {
        try store.put(c.after, record: false)
      } else if let g = step as? Group {
        for c in g.changes { try store.put(c.after, record: false) }
      }
      docs[doc]?.redo.removeLast()
      docs[doc]?.undo.append(step)
      listeners.changed(doc)
      return describe(step)
    }
  }

  /// The version to put back, as a new change (it syncs).
  private static func before(_ c: Change) -> AnnotationStore.Annotation {
    if let b = c.before { return b }
    var a = c.after
    a.deleted = true
    return a
  }

  private func describe(_ step: Step) -> [String: Any] {
    if let c = step as? Change {
      let a = c.after
      let action: String
      if let b = c.before, !(b.deleted && !a.deleted) {
        action = a.deleted ? "delete" : a.kind == "ink" && a.strokes.count > b.strokes.count ? "stroke" : "edit"
      } else {
        action = "add"
      }
      return ["action": action, "kind": a.kind, "page": a.page, "id": a.id]
    }
    if let g = step as? Group {
      let kinds = Set(g.changes.map { $0.after.kind })
      return ["action": "group", "kind": (kinds.count == 1 ? kinds.first : nil) ?? "mixed", "count": g.changes.count]
    }
    if let f = step as? FileStep {
      return ["action": f.action, "kind": "file", "file": f.output, "sent": f.sent]
    }
    return [:]
  }

  private static func length(_ path: String) -> Int64 {
    AnnotationStore.int64((try? FileManager.default.attributesOfItem(atPath: path))?[.size]) ?? 0
  }

  /// Overwrites, then deletes: a signed draft should not linger in the free space of the app's files.
  private static func wipe(_ path: String, from: Int64) {
    guard FileManager.default.fileExists(atPath: path) else { return }
    let fd = open(path, O_WRONLY)
    if fd >= 0 {
      let zeros = [UInt8](repeating: 0, count: 65536)
      let end = lseek(fd, 0, SEEK_END)
      // The bytes before are the original's, which stays: hundreds of MB in a large file.
      var at = min(max(from, 0), max(end, 0))
      while at < end {
        let n = pwrite(fd, zeros, Int(min(end - at, Int64(zeros.count))), at)
        // Deleting still matters.
        if n <= 0 { break }
        at += Int64(n)
      }
      fsync(fd)
      close(fd)
    }
    try? FileManager.default.removeItem(atPath: path)
  }
}
