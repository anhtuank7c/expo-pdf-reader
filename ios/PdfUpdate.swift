import CryptoKit
import Foundation

/// An incremental update: a few objects and a cross reference after the bytes
/// of the original, which are copied as they are, a block at a time (a file of
/// hundreds of MB never sits in memory). Written to a side file and renamed
/// when complete, so a full disk or a killed app leaves no broken copy.
final class PdfUpdate {
  private struct Item {
    let num: Int
    let gen: Int
    let bytes: [UInt8]
  }
  private struct Offset {
    let num: Int
    let gen: Int
    let at: Int64
  }

  private let input: String
  private let pdf: PdfFile
  private var items: [Item] = []
  private var next: Int

  init(_ input: String, _ pdf: PdfFile) throws {
    self.input = input
    self.pdf = pdf
    next = try pdf.size()
  }

  func newNumber() -> Int {
    defer { next += 1 }
    return next
  }

  func add(_ num: Int, _ gen: Int, _ body: [UInt8]) {
    items.append(Item(num: num, gen: gen, bytes: Array("\(num) \(gen) obj\n".utf8) + body + Array("\nendobj\n".utf8)))
  }

  func addStream(_ num: Int, _ dict: String, _ data: [UInt8]) throws {
    let d = try pdf.crypt?.stream(data, num, 0) ?? data
    add(num, 0, Array("<<\(dict)/Length \(d.count)>>\nstream\n".utf8) + d + Array("\nendstream".utf8))
  }

  /// A text string in the new object `num`.
  func text(_ num: Int, _ s: String) throws -> [UInt8] { try string(num, PdfFile.textString(s)) }
  /// A string as written in a file, in the new object `num`.
  func string(_ num: Int, _ raw: PdfFile.Raw) throws -> [UInt8] { (try pdf.crypt?.string(raw, num, 0) ?? raw).raw }

  /// Where a signature goes: the hex between the < > of /Contents, and the numbers of /ByteRange.
  struct Hole {
    let num: Int
    let contentsBytes: Int
    let sign: (_ hash: [UInt8]) throws -> [UInt8]
  }

  func write(_ output: String, hole: Hole? = nil, progress: (Float) -> Void = { _ in }) throws {
    let length = pdf.bytes.size
    let head: Int64 = length > 0 && pdf.bytes.at(length - 1) != 0x0A ? 1 : 0
    let base = length + head
    var update: [UInt8] = []
    var offsets: [Offset] = []
    var holeAt = 0
    for i in items {
      if i.num == hole?.num { holeAt = update.count }
      offsets.append(Offset(num: i.num, gen: i.gen, at: base + Int64(update.count)))
      update += i.bytes
    }
    let tail = try xref(offsets, base + Int64(update.count))
    let total = base + Int64(update.count) + Int64(tail.count)
    // PDF signatures count bytes in 32 bits here and in most readers.
    guard total < Int64(Int32.max) else { throw PdfFile.Invalid("The file is too large (2 GB at most)") }
    let dir = (output as NSString).deletingLastPathComponent
    var fs = statvfs()
    guard statvfs(dir.isEmpty ? "." : dir, &fs) == 0 else { throw PdfUpdate.failed("Could not save \(output)") }
    let free = Int64(clamping: UInt64(fs.f_bavail).multipliedReportingOverflow(by: UInt64(fs.f_frsize)).partialValue)
    guard free > total + (32 << 20) else {
      throw PdfFile.Invalid("Not enough free space: the copy needs \(total >> 20) MB, \(free >> 20) MB are free")
    }

    var from: Int64 = -1 // the hole, in the whole file: '<' … '>'
    var to: Int64 = -1
    if let hole {
      guard let c = PdfUpdate.index(of: Array("/Contents<".utf8), in: update, from: holeAt),
            let r = PdfUpdate.index(of: Array("[0 \(PdfUpdate.placeholder)".utf8), in: update, from: holeAt)
      else { throw PdfFile.Invalid("no place for the signature") }
      from = base + Int64(c + "/Contents".utf8.count)
      to = from + Int64(hole.contentsBytes) * 2 + 2
      let range = Array("0 \(PdfUpdate.pad(from)) \(PdfUpdate.pad(to)) \(PdfUpdate.pad(total - to))".utf8)
      update.replaceSubrange(r + 1..<r + 1 + range.count, with: range)
    }

    let part = output + ".part"
    do {
      let out = open(part, O_RDWR | O_CREAT | O_TRUNC | O_CLOEXEC, 0o600)
      guard out >= 0 else { throw PdfUpdate.failed("Could not save \(output)") }
      defer { close(out) }
      let source = open(input, O_RDONLY | O_CLOEXEC)
      guard source >= 0 else { throw PdfUpdate.failed("Cannot read \(input)") }
      defer { close(source) }

      var md = hole == nil ? nil : SHA256()
      var buf = [UInt8](repeating: 0, count: 1 << 18)
      var done: Int64 = 0
      var told = 0
      while true {
        let n = read(source, &buf, buf.count)
        if n < 0 && errno == EINTR { continue }
        guard n >= 0 else { throw PdfUpdate.failed("Cannot read \(input)") }
        if n == 0 { break }
        try buf.withUnsafeBytes {
          let chunk = UnsafeRawBufferPointer(rebasing: $0[0..<n])
          try PdfUpdate.put(out, chunk)
          md?.update(bufferPointer: chunk)
        }
        done += Int64(n)
        let pct = length > 0 ? Int(done * 100 / length) : 100
        if pct >= told + 2 {
          told = pct
          progress(Float(pct) / 100)
        }
      }
      guard done == length else { throw PdfFile.Invalid("The file changed while it was read") }

      let end = (head == 1 ? [0x0A] : []) + update + tail
      try end.withUnsafeBytes { try PdfUpdate.put(out, $0) }
      if let hole, var md {
        md.update(data: end[0..<Int(from - length)])
        md.update(data: end[Int(to - length)..<Int(total - length)])
        let cms = try hole.sign(Array(md.finalize()))
        guard cms.count <= hole.contentsBytes else { throw PdfFile.Invalid("Signature too large (\(cms.count) bytes)") }
        guard lseek(out, off_t(from + 1), SEEK_SET) >= 0 else { throw PdfUpdate.failed("Could not save \(output)") }
        try PdfFile.hex(cms).withUnsafeBytes { try PdfUpdate.put(out, $0) }
      }
      guard fsync(out) == 0 else { throw PdfUpdate.failed("Could not save \(output)") }
      guard rename(part, output) == 0 else { throw PdfUpdate.failed("Could not save \((output as NSString).lastPathComponent)") }
    } catch {
      unlink(part)
      throw error
    }
  }

  private static func put(_ fd: Int32, _ b: UnsafeRawBufferPointer) throws {
    var done = 0
    while done < b.count {
      let n = Darwin.write(fd, b.baseAddress.map { $0 + done }, b.count - done)
      if n < 0 && errno == EINTR { continue }
      guard n > 0 else { throw failed("Could not write the copy") }
      done += n
    }
  }

  private static func failed(_ what: String) -> PdfFile.Invalid { PdfFile.Invalid("\(what): \(String(cString: strerror(errno)))") }

  private static func index(of word: [UInt8], in b: [UInt8], from: Int) -> Int? {
    guard from >= 0, b.count >= word.count, from <= b.count - word.count else { return nil }
    for i in from...(b.count - word.count) where b[i] == word[0] && b[i..<i + word.count].elementsEqual(word) { return i }
    return nil
  }

  /// The cross reference of the update: a table, or a stream when the file uses streams.
  private func xref(_ offsets: [Offset], _ at: Int64) throws -> [UInt8] {
    let trailer = PdfFile.Dict()
    for k in ["Root", "Info", "Encrypt"] { if let v = pdf.trailer[k] { trailer[k] = v } }
    if let id = pdf.trailer["ID"] {
      trailer["ID"] = id
    } else {
      let id = PdfFile.Raw("<" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased() + ">")
      trailer["ID"] = PdfFile.Arr([id, id])
    }
    trailer["Prev"] = PdfFile.Raw(String(pdf.startXref))
    var out: [UInt8] = []
    func text(_ s: String) { out += Array(s.utf8) }
    if !pdf.lastXrefIsStream {
      let sorted = offsets.sorted { $0.num < $1.num }
      text("xref\n")
      for (start, count) in runs(sorted.map(\.num)) {
        text("\(start) \(count)\n")
        for o in sorted where o.num >= start && o.num < start + count {
          text("\(PdfUpdate.zeros(o.at, 10)) \(PdfUpdate.zeros(Int64(o.gen), 5)) n\r\n")
        }
      }
      trailer["Size"] = PdfFile.Raw(String(next))
      text("trailer\n")
      out += PdfFile.write(trailer)
      text("\nstartxref\n\(at)\n%%EOF\n")
      return out
    }
    let num = next
    let all = (offsets + [Offset(num: num, gen: 0, at: at)]).sorted { $0.num < $1.num }
    var data: [UInt8] = []
    for o in all {
      data.append(1)
      for shift in [24, 16, 8, 0] as [Int64] { data.append(UInt8(truncatingIfNeeded: o.at >> shift)) }
      data.append(UInt8(truncatingIfNeeded: o.gen >> 8))
      data.append(UInt8(truncatingIfNeeded: o.gen))
    }
    func ints(_ v: [Int]) -> PdfFile.Arr { PdfFile.Arr(v.map { PdfFile.Raw(String($0)) }) }
    trailer["Type"] = PdfFile.Name("XRef")
    trailer["Size"] = PdfFile.Raw(String(num + 1))
    trailer["W"] = ints([1, 4, 2])
    trailer["Index"] = ints(runs(all.map(\.num)).flatMap { [$0.0, $0.1] })
    trailer["Length"] = PdfFile.Raw(String(data.count))
    text("\(num) 0 obj\n")
    out += PdfFile.write(trailer)
    text("\nstream\n")
    out += data
    text("\nendstream\nendobj\nstartxref\n\(at)\n%%EOF\n")
    return out
  }

  private func runs(_ nums: [Int]) -> [(Int, Int)] {
    var out: [(Int, Int)] = []
    for n in nums.sorted() {
      if let last = out.last, last.0 + last.1 == n { out[out.count - 1] = (last.0, last.1 + 1) }
      else { out.append((n, 1)) }
    }
    return out
  }

  static let placeholder = "**********"
  /// A number left-aligned in the 10-character placeholder.
  private static func pad(_ n: Int64) -> String {
    String(n).padding(toLength: placeholder.count, withPad: " ", startingAt: 0)
  }
  private static func zeros(_ n: Int64, _ width: Int) -> String {
    let s = String(n)
    return String(repeating: "0", count: max(0, width - s.count)) + s
  }
}
