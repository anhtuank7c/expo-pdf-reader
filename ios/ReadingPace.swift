import Foundation

/**
 * How fast this reader reads, learned while they read, for auto scrolling
 * and auto page turning.
 *
 *  - Pages with text: words per minute, for every document (a person's
 *    reading speed hardly depends on the book). A page then takes its own
 *    number of words at that speed: a dense page scrolls slower than a page
 *    with a picture and a caption.
 *  - Scans (no text layer): seconds per page, per document, since pages of
 *    one book are alike and books differ.
 *
 * Learned from pages read one after the other (not skipped, not left open):
 * the time spent on each, smoothed (each sample counts for a fifth). Faster
 * or slower in auto mode tunes the same numbers, so the next book starts at
 * the reader's own pace.
 */
final class ReadingPace {
  static let defaultWpm: Float = 200
  static let defaultScanSeconds: Float = 45
  /// Below this many words a page counts as a picture page: scan pace.
  static let minWords = 30
  private static let weight: Float = 0.2

  private weak var store: AnnotationStore?
  private let lock = NSRecursiveLock()
  /// Set by the reader (faster, slower): any pace is meant. Learned ones cannot be absurd.
  private var chosen: Bool
  private var speed: Float
  private var count: Int
  private var scan: [String: Float] = [:]

  init(_ store: AnnotationStore) {
    self.store = store
    chosen = store.meta("pace:chosen") != nil
    let w = Self.number(store.meta("pace:wpm")) ?? Self.defaultWpm
    speed = chosen ? w : max(w, 120)
    count = store.meta("pace:samples").flatMap { Int($0) } ?? 0
  }

  private static func number(_ s: String?) -> Float? {
    guard let s, let f = Float(s), f.isFinite, f > 0 else { return nil }
    return f
  }

  private func locked<T>(_ block: () -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return block()
  }

  var wpm: Float { locked { speed } }
  var samples: Int { locked { count } }

  func scanSeconds(_ doc: String) -> Float {
    locked {
      if let s = scan[doc] { return s }
      let v = Self.number(store?.meta("pace:scan:\(doc)")) ?? Self.defaultScanSeconds
      let s = chosen ? v : min(v, 60)
      scan[doc] = s
      return s
    }
  }

  /// Seconds a page should take: by its words, or the document's scan pace.
  func secondsFor(_ doc: String, _ words: Int?) -> Float {
    if let words, words >= Self.minWords { return min(max(Float(words) / wpm * 60, 6), 900) }
    return scanSeconds(doc)
  }

  /// A page read from start to end in `seconds`.
  func learn(_ doc: String, _ words: Int?, _ seconds: Float) {
    locked {
      // Skimmed, or left open: several times the usual is a phone put down, not slow reading.
      guard seconds >= 4, seconds <= secondsFor(doc, words) * 3 else { return }
      if let words, words >= Self.minWords {
        let sample = min(max(Float(words) / (seconds / 60), 60), 900)
        speed = speed * (1 - Self.weight) + sample * Self.weight
        try? store?.setMeta("pace:wpm", String(speed))
      } else {
        let v = scanSeconds(doc) * (1 - Self.weight) + seconds * Self.weight
        scan[doc] = v
        try? store?.setMeta("pace:scan:\(doc)", String(v))
      }
      count += 1
      try? store?.setMeta("pace:samples", String(count))
    }
  }

  /// The reader asked for faster (factor > 1) or slower.
  func adjust(_ doc: String, _ factor: Float) {
    guard factor.isFinite, factor > 0 else { return }
    locked {
      chosen = true
      speed = min(max(speed * factor, 60), 900)
      scan[doc] = min(max(scanSeconds(doc) / factor, 5), 900)
    }
  }

  /// Writes the pace down (off the main thread).
  func save(_ doc: String) {
    let (w, s) = locked { (speed, scanSeconds(doc)) }
    try? store?.setMeta("pace:chosen", "1")
    try? store?.setMeta("pace:wpm", String(w))
    try? store?.setMeta("pace:scan:\(doc)", String(s))
  }

  func toMap(_ doc: String) -> [String: Any] {
    ["wordsPerMinute": Double(wpm), "scanSecondsPerPage": Double(scanSeconds(doc)), "samples": samples]
  }
}
