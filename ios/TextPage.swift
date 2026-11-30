import CoreGraphics
import Foundation

/* --- text as UTF-16 units ---------------------------------------------------------
   PDFium's character indexes are UTF-16 units, so the text code works on them.
   Never Swift's Characters, whose equality and counting join combining marks:
   ":" followed by one is not ":" any more, and a scheme check would miss it. */

extension UInt16 {
  init(_ c: Unicode.Scalar) { self = UInt16(truncatingIfNeeded: c.value) }

  private var category: Unicode.GeneralCategory? { Unicode.Scalar(self)?.properties.generalCategory }

  /// Lu, Ll, Lt, Lm, Lo (Character.isLetter of one char: never a surrogate).
  var isLetter: Bool {
    if self < 0x80 { return (0x41...0x5A).contains(self) || (0x61...0x7A).contains(self) }
    switch category {
    case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter: return true
    default: return false
    }
  }

  var isDigit: Bool { self < 0x80 ? (0x30...0x39).contains(self) : category == .decimalNumber }
  var isLowerCase: Bool { Unicode.Scalar(self)?.properties.isLowercase ?? false }

  /// The value of a decimal digit of any script.
  var digitValue: Int? {
    if self < 0x80 { return isDigit ? Int(self) - 0x30 : nil }
    guard isDigit, let v = Unicode.Scalar(self)?.properties.numericValue else { return nil }
    return Int(v)
  }

  /// Kotlin's Char.isWhitespace (no-break spaces included).
  var isSpace: Bool {
    switch self {
    case 0x09...0x0D, 0x1C...0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000: return true
    default: return false
    }
  }
}

extension Array where Element == UInt16 {
  /// Half of a surrogate pair becomes one U+FFFD.
  var string: String { String(decoding: self, as: UTF16.self) }

  func dropFirstWhile(_ p: (UInt16) -> Bool) -> [UInt16] { Array(self[(firstIndex { !p($0) } ?? endIndex)...]) }
  func dropLastWhile(_ p: (UInt16) -> Bool) -> [UInt16] { Array(self[..<((lastIndex { !p($0) } ?? -1) + 1)]) }
  var trimmed: [UInt16] { dropFirstWhile(\.isSpace).dropLastWhile(\.isSpace) }

  func before(_ c: Unicode.Scalar, else other: [UInt16]? = nil) -> [UInt16] {
    firstIndex(of: UInt16(c)).map { Array(self[..<$0]) } ?? other ?? self
  }
  func after(_ c: Unicode.Scalar, else other: [UInt16]? = nil) -> [UInt16] {
    firstIndex(of: UInt16(c)).map { Array(self[($0 + 1)...]) } ?? other ?? self
  }
  func beforeLast(_ c: Unicode.Scalar, else other: [UInt16]? = nil) -> [UInt16] {
    lastIndex(of: UInt16(c)).map { Array(self[..<$0]) } ?? other ?? self
  }
  func afterLast(_ c: Unicode.Scalar, else other: [UInt16]? = nil) -> [UInt16] {
    lastIndex(of: UInt16(c)).map { Array(self[($0 + 1)...]) } ?? other ?? self
  }
  func parts(_ c: Unicode.Scalar) -> [[UInt16]] {
    split(separator: UInt16(c), omittingEmptySubsequences: false).map { Array($0) }
  }
  func starts(with s: String) -> Bool { starts(with: s.utf16) }
  func has(_ c: Unicode.Scalar) -> Bool { contains(UInt16(c)) }
}

/// A regular expression (ICU, as on Android) over UTF-16 text.
final class Rx {
  struct Match {
    /// Group 0 is the whole match; a group that took no part is empty.
    let ranges: [Range<Int>]
    let groups: [[UInt16]]
    var range: Range<Int> { ranges[0] }
    var text: [UInt16] { groups[0] }
  }

  private let re: NSRegularExpression?
  private let full: NSRegularExpression?

  init(_ pattern: String) {
    re = try? NSRegularExpression(pattern: pattern)
    full = try? NSRegularExpression(pattern: "\\A(?:\(pattern))\\z")
    assert(re != nil && full != nil, pattern)
  }

  /// The text is a PDF's: a match that takes too long is given up.
  private static func run(_ re: NSRegularExpression?, _ s: [UInt16], _ limit: Int) -> [Match] {
    guard let re else { return [] }
    let text = s.withUnsafeBufferPointer { b in b.baseAddress.map { NSString(characters: $0, length: b.count) } ?? "" }
    let deadline = DispatchTime.now() + 2
    var out: [Match] = []
    re.enumerateMatches(in: text as String, options: .reportProgress, range: NSRange(location: 0, length: s.count)) { m, _, stop in
      if let m {
        let ranges = (0..<m.numberOfRanges).map { k -> Range<Int> in
          let r = m.range(at: k)
          return r.location == NSNotFound || r.location < 0 || r.location + r.length > s.count ? 0..<0 : r.location..<(r.location + r.length)
        }
        if !ranges.isEmpty { out.append(Match(ranges: ranges, groups: ranges.map { Array(s[$0]) })) }
        if out.count >= limit { stop.pointee = true }
      } else if DispatchTime.now() > deadline {
        stop.pointee = true
      }
    }
    return out
  }

  func all(_ s: [UInt16]) -> [Match] { Self.run(re, s, .max) }
  func first(_ s: [UInt16]) -> Match? { Self.run(re, s, 1).first }
  func found(_ s: [UInt16]) -> Bool { first(s) != nil }
  func matches(_ s: [UInt16]) -> Bool { !Self.run(full, s, 1).isEmpty }

  func replace(_ s: [UInt16], _ with: String) -> [UInt16] {
    var out: [UInt16] = []
    var at = 0
    for m in all(s) {
      out += s[at..<m.range.lowerBound]
      out += with.utf16
      at = m.range.upperBound
    }
    return out + s[at...]
  }
}

/**
 * The text layer of one page, from PDFium: character i of `text` has its box
 * in `boxes` (normalized to the displayed page, 0..1 from the top left). Used
 * to select text, and to reflow it for the reading mode.
 */
final class TextPage {
  let text: String
  /// Character i of the page.
  let units: [UInt16]
  private let boxes: [Float]

  init(text: String, boxes: [Float]) {
    self.text = text
    units = Array(text.utf16)
    self.boxes = boxes
    letterCount = 0
    isScan = true
    isGarbled = false
    // Computed once here: a page is shared between threads.
    var letters = 0, seen = 0, plain = 0, odd = 0
    for (i, c) in units.enumerated() {
      if visible(i) {
        seen += 1
        if c.isLetter { letters += 1 }
      }
      if c == 0xFFFD || c.isLetter {
        plain += 1
        if c == 0xFFFD || (0x250...0x2AF).contains(c) || (0x370...0x52F).contains(c) || (0xE000...0xF8FF).contains(c) { odd += 1 }
      }
    }
    letterCount = letters
    isScan = seen < 8
    isGarbled = plain > 20 && odd * 25 > plain
  }

  /// `chars` as PdfiumDocument.pageChars gives it.
  convenience init(text: String?, chars: Data?) {
    var boxes = [Float](repeating: 0, count: (chars?.count ?? 0) / MemoryLayout<Float>.size)
    if let chars { _ = boxes.withUnsafeMutableBytes { chars.copyBytes(to: $0) } }
    self.init(text: text ?? "", boxes: boxes)
  }

  var count: Int { units.count }

  private func value(_ i: Int, _ k: Int) -> Float {
    let at = i * 6 + k
    return i >= 0 && at < boxes.count && boxes[at].isFinite ? boxes[at] : 0
  }

  func left(_ i: Int) -> Float { value(i, 0) }
  func top(_ i: Int) -> Float { value(i, 1) }
  func right(_ i: Int) -> Float { value(i, 2) }
  func bottom(_ i: Int) -> Float { value(i, 3) }
  func fontSize(_ i: Int) -> Float { value(i, 4) }
  private func flags(_ i: Int) -> Int { Int(exactly: value(i, 5)) ?? 0 }
  func generated(_ i: Int) -> Bool { flags(i) & 1 != 0 }
  func hyphen(_ i: Int) -> Bool { flags(i) & 2 != 0 }

  /// A character with a box (generated spaces and line breaks have none).
  private func visible(_ i: Int) -> Bool {
    !generated(i) && right(i) > left(i) && bottom(i) > top(i) && !units[i].isSpace
  }

  /// Letters with a box on the page.
  private(set) var letterCount: Int

  /**
   * Little text for a page: a scan with a line printed over it (a URL in the
   * footer), a cover, a picture. Its content is in the image.
   */
  var isSparse: Bool { letterCount < 400 }

  /// True when the page has no real text: a scan without OCR.
  private(set) var isScan: Bool

  /**
   * True when the text layer cannot be read: fonts embedded without a
   * Unicode mapping (common in Vietnamese PDFs made with legacy fonts or old
   * Word exports) give glyph numbers instead of letters, which come out as
   * Cyrillic, IPA or replacement characters among Latin text. Acrobat copies
   * the same garbage; the page itself displays fine.
   */
  private(set) var isGarbled: Bool

  /**
   * The character at (x, y), or the nearest on the line under the point,
   * within `slop` (normalized). -1 if nothing is close.
   */
  func charAt(_ x: Float, _ y: Float, _ slop: Float = 0.02) -> Int {
    var best = -1
    var bestScore = Float.greatestFiniteMagnitude
    for i in 0..<count where visible(i) {
      let dx = x < left(i) ? left(i) - x : x > right(i) ? x - right(i) : 0
      let dy = y < top(i) ? top(i) - y : y > bottom(i) ? y - bottom(i) : 0
      if dx == 0 && dy == 0 { return i }
      // Prefer the same line: vertical distance weighs more.
      let score = dx + dy * 4
      if score < bestScore && dx < slop * 4 && dy < slop {
        bestScore = score
        best = i
      }
    }
    return best
  }

  /// The word around character i (letters and digits, Vietnamese included); nil outside the text.
  func wordAt(_ i: Int) -> ClosedRange<Int>? {
    guard i >= 0, i < count else { return nil }
    let isWord = { (c: UInt16) in c.isLetter || c.isDigit || c == 0x27 || c == 0x2019 }
    if !isWord(units[i]) { return i...i }
    var a = i
    var b = i
    while a > 0, isWord(units[a - 1]), !generated(a - 1) { a -= 1 }
    while b < count - 1, isWord(units[b + 1]), !generated(b + 1) { b += 1 }
    return a...b
  }

  /// The characters from a to b, either way around, that exist.
  private func span(_ a: Int, _ b: Int) -> Range<Int> {
    let from = max(0, min(a, b)), to = min(count - 1, max(a, b))
    return from <= to ? from..<(to + 1) : 0..<0
  }

  /// Like android.graphics.RectF: single floats, edges rather than a size.
  struct Box {
    var left: Float, top: Float, right: Float, bottom: Float
    var width: Float { right - left }
    var height: Float { bottom - top }
    var rect: CGRect { CGRect(x: CGFloat(left), y: CGFloat(top), width: CGFloat(right) - CGFloat(left), height: CGFloat(bottom) - CGFloat(top)) }

    mutating func union(_ o: Box) {
      guard o.left < o.right, o.top < o.bottom else { return }
      if left < right, top < bottom {
        self = Box(left: min(left, o.left), top: min(top, o.top), right: max(right, o.right), bottom: max(bottom, o.bottom))
      } else {
        self = o
      }
    }
  }

  private func box(_ i: Int) -> Box { Box(left: left(i), top: top(i), right: right(i), bottom: bottom(i)) }

  /// Boxes of the characters a..b, merged into one rectangle per line.
  func rects(_ a: Int, _ b: Int) -> [CGRect] {
    var out: [Box] = []
    for i in span(a, b) {
      if !visible(i) && !(units[i] == 0x20 && right(i) > left(i)) { continue }
      let r = box(i)
      if let c = out.last, r.left >= c.left - c.height, min(c.bottom, r.bottom) - max(c.top, r.top) > 0.5 * min(c.height, r.height) {
        out[out.count - 1].union(r)
      } else {
        out.append(r)
      }
    }
    return out.map(\.rect)
  }

  /// The text of a..b as a reader would copy it: lines joined, hyphens at line ends removed.
  func textOf(_ a: Int, _ b: Int) -> String { unitsOf(a, b).string }

  func unitsOf(_ a: Int, _ b: Int) -> [UInt16] {
    var out: [UInt16] = []
    for i in span(a, b) {
      let c = units[i]
      switch c {
      case _ where hyphen(i): break
      case 0x0D: break
      case 0x0A: if let l = out.last, l != 0x20 { out.append(0x20) }
      case 0xFFFE, 0x02: break // soft hyphens as PDFium reports them
      case 0x20, 0x09: if out.last != 0x20 { out.append(0x20) }
      default: out.append(c)
      }
    }
    return out.trimmed
  }

  /* --- reflow ------------------------------------------------------------------- */

  struct Line {
    let start: Int
    let end: Int
    let box: Box
    let size: Float
  }

  /// Lines of text in reading order, as PDFium orders the characters.
  func lines() -> [Line] {
    var out: [Line] = []
    var start = -1
    var line: Box?
    var sizes: Float = 0
    var n = 0
    func flush(_ end: Int) {
      if start >= 0, let b = line, n > 0 { out.append(Line(start: start, end: end, box: b, size: sizes / Float(n))) }
      start = -1
      line = nil
      sizes = 0
      n = 0
    }
    for i in 0..<count {
      let c = units[i]
      if c == 0x0A || c == 0x0D {
        flush(i - 1)
        continue
      }
      if !visible(i) {
        if start < 0 { start = i }
        continue
      }
      let r = box(i)
      if let b = line {
        let overlap = min(b.bottom, r.bottom) - max(b.top, r.top)
        if overlap < 0.3 * min(b.height, r.height) || r.left < b.left - b.height { flush(i - 1) }
      }
      if start < 0 { start = i }
      if line == nil { line = r } else { line?.union(r) }
      sizes += fontSize(i)
      n += 1
    }
    flush(count - 1)
    return out
  }

  private static let spaces = Rx("\\s+")
  private static let sentenceEnds = Set(".!?:;…”\"".utf16)

  /**
   * Paragraphs and headings for the reading mode. A new block starts where
   * the gap between lines is clearly larger than the spacing of the text,
   * where a line is indented, after a short line that ends a sentence, or
   * where the font size changes; larger text is a heading.
   */
  func blocks() -> [[String: Any]] {
    let lines = self.lines().map { ($0, unitsOf($0.start, $0.end)) }.filter { !$0.1.isEmpty }
    guard !lines.isEmpty else { return [] }
    let sizes = lines.map { $0.0.size }.sorted()
    let middle = sizes[sizes.count / 2]
    let body: Float = middle > 0 ? middle : 1
    let gaps = zip(lines, lines.dropFirst()).map { $1.0.box.top - $0.0.box.bottom }.filter { $0 > 0 }.sorted()
    let usualGap = gaps.isEmpty ? 0 : gaps[gaps.count / 2]
    let colLeft = lines.map { $0.0.box.left }.min() ?? 0
    let colRight = lines.map { $0.0.box.right }.max() ?? 0
    let colWidth = colRight - colLeft

    var blocks: [[String: Any]] = []
    var sb: [UInt16] = []
    var kind = ""
    var size = body
    func flush() {
      let t = Self.spaces.replace(sb, " ").trimmed
      if !t.isEmpty { blocks.append(["type": kind, "text": t.string, "scale": Double(size / body)]) }
      sb = []
    }
    var prev: (Line, [UInt16])?
    for (line, t) in lines {
      let lineKind = line.size >= body * 1.25 ? "heading" : "paragraph"
      var startsBlock = true
      if let (p, text) = prev {
        startsBlock = lineKind != kind
          || abs(line.size - p.size) > body * 0.2
          || line.box.top - p.box.bottom > max(usualGap * 1.8, line.box.height * 0.6)
          || line.box.left - colLeft > colWidth * 0.04 && p.box.left - colLeft < colWidth * 0.04
          || p.box.right < colRight - colWidth * 0.2 && text.last.map(Self.sentenceEnds.contains) == true
      }
      if startsBlock {
        flush()
        kind = lineKind
        size = line.size
      }
      if let last = sb.last {
        if let (p, _) = prev, hyphen(p.end) {
          // Joined without a space.
        } else if last == 0x2D, t.first?.isLowerCase == true {
          sb.removeLast()
        } else {
          sb.append(0x20)
        }
      }
      sb += t
      prev = (line, t)
    }
    flush()
    return blocks
  }
}
