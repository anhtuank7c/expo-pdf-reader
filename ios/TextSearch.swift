import Foundation

/**
 * Finds words in the text layer of a page, the way a reader types them:
 *
 *  - case never matters;
 *  - accents matter only if the query has some: "thue" finds "thuế", "Thuế"
 *    and "thue"; "thuế" finds only "thuế" (and "THUẾ"). đ counts as d;
 *  - spaces, line breaks and a hyphen at the end of a line count as one space,
 *    so a phrase broken over two lines is still found.
 */
enum TextSearch {
  private static let spaces = Rx("\\s+")

  /// The query as the page text will be folded.
  private static func foldQuery(_ q: [UInt16], _ keepAccents: Bool) -> [UInt16] {
    fold(spaces.replace(q.trimmed, " "), keepAccents)
  }

  private static func fold(_ s: [UInt16], _ keepAccents: Bool) -> [UInt16] {
    // Lower case of the root locale: letter by letter, whatever the phone's language.
    let lower = s.string.unicodeScalars.map(\.properties.lowercaseMapping).joined()
    if keepAccents { return Array(lower.precomposedStringWithCanonicalMapping.utf16) }
    var out: [UInt16] = []
    for c in lower.decomposedStringWithCanonicalMapping.unicodeScalars where c.properties.generalCategory != .nonspacingMark {
      out += String(c == "đ" ? "d" : c).utf16
    }
    return out
  }

  private static func hasAccents(_ q: [UInt16]) -> Bool { fold(q, false) != fold(q, true) }
  static func hasAccents(_ q: String) -> Bool { hasAccents(Array(q.utf16)) }

  private static let maxCluster = 32

  /// A combining mark, or a Hangul vowel or final that joins the letter before it.
  private static func joins(_ c: UInt16) -> Bool {
    (0x1160...0x11FF).contains(c) || Unicode.Scalar(c)?.properties.generalCategory == .nonspacingMark
  }

  /// The hits on the page, as ranges of character indexes.
  static func find(_ page: TextPage, _ query: String) -> [ClosedRange<Int>] {
    let query = Array(query.utf16)
    let keep = hasAccents(query)
    let q = foldQuery(query, keep)
    if q.isEmpty || page.count == 0 { return [] }
    // The page folded, with the index of the character each folded unit comes from.
    var hay: [UInt16] = []
    var from: [Int] = []
    var to: [Int] = []
    hay.reserveCapacity(page.count)
    from.reserveCapacity(page.count)
    var known: [UInt16: [UInt16]] = [:]
    let units = page.units
    var next = 0
    while next < units.count {
      let i = next
      let c = units[i]
      next += 1
      if page.hyphen(i) || c == 0x02 || c == 0xFFFE { continue }
      if c.isSpace || page.generated(i) {
        if let l = hay.last, l != 0x20 {
          hay.append(0x20)
          from.append(i)
          to.append(i)
        }
        continue
      }
      // Half of a surrogate pair stays as it is.
      let isHalf = Unicode.Scalar(c) == nil
      // With the accents written after it, if they are apart: e, ^ and ´ are one ế.
      while !isHalf, next < units.count, next - i < maxCluster, joins(units[next]), !page.generated(next) { next += 1 }
      let f: [UInt16]
      if next - i > 1 {
        f = fold(Array(units[i..<next]), keep)
      } else {
        f = known[c] ?? (isHalf ? [c] : fold([c], keep))
        known[c] = f
      }
      for u in f {
        hay.append(u)
        from.append(i)
        to.append(next - 1)
      }
    }
    var out: [ClosedRange<Int>] = []
    var at = 0
    while at + q.count <= hay.count, out.count < 500 {
      if hay[at] == q[0], hay[at..<(at + q.count)].elementsEqual(q) {
        out.append(from[at]...to[at + q.count - 1])
        at += q.count
      } else {
        at += 1
      }
    }
    return out
  }

  /// The hit with some words around it, for a list of results.
  static func snippet(_ page: TextPage, _ hit: ClosedRange<Int>) -> [String: String] {
    let first = hit.lowerBound, last = hit.upperBound
    let before = first <= 0 ? [] : page.unitsOf(max(0, first - 50), first - 1)
    let after = last >= page.count - 1 ? [] : page.unitsOf(last + 1, min(page.count - 1, last + 60))
    return [
      "before": Array(before.after(" ").suffix(40)).string,
      "match": page.textOf(first, last),
      "after": Array(after.beforeLast(" ").prefix(50)).string,
    ]
  }
}
