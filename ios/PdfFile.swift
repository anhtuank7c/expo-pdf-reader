import Foundation
import zlib

/// Just enough of a PDF parser to append an incremental update: the cross
/// reference (tables and streams, with their /Prev chain), the trailer, and
/// the objects the update rewrites (catalog, page, AcroForm), including those
/// kept in object streams. Values keep their source text (strings, numbers),
/// so a rewritten object says exactly what it said before, plus our change.
///
/// The file is not trusted: whatever is wrong with it ends in an error.
final class PdfFile {
  /// Bytes by position: the file, a block at a time, or a decoded object stream.
  class Bytes {
    var size: Int64 { 0 }
    /// The byte at `i`, or -1 past the end.
    func at(_ i: Int64) -> Int { -1 }
    func slice(_ from: Int64, _ length: Int) throws -> [UInt8] { throw Invalid("no data") }
    final func text(_ from: Int64, _ to: Int64) throws -> [UInt8] {
      guard from >= 0, to >= from, to - from <= PdfFile.maxToken else { throw Invalid("a value too long at \(from)") }
      return try slice(from, Int(to - from))
    }
  }

  private final class Memory: Bytes {
    let b: [UInt8]
    init(_ b: [UInt8]) { self.b = b }
    override var size: Int64 { Int64(b.count) }
    override func at(_ i: Int64) -> Int { i >= 0 && i < Int64(b.count) ? Int(b[Int(i)]) : -1 }
    override func slice(_ from: Int64, _ length: Int) throws -> [UInt8] {
      guard from >= 0, length >= 0, from <= size, Int64(length) <= size - from else { throw Invalid("reads past the end of an object stream") }
      return Array(b[Int(from)..<Int(from) + length])
    }
  }

  private final class Blocks: Bytes {
    private let fd: Int32
    private let length: Int64
    private var cache: [Int64: (block: [UInt8], used: Int)] = [:]
    private var tick = 0
    private var lastNo: Int64 = -1
    private var last: [UInt8] = []

    init(_ path: String) throws {
      fd = open(path, O_RDONLY | O_CLOEXEC)
      guard fd >= 0 else {
        length = 0
        super.init()
        throw Invalid("Cannot read \(path): \(String(cString: strerror(errno)))")
      }
      var st = stat()
      length = fstat(fd, &st) == 0 ? Int64(st.st_size) : 0
      super.init()
    }
    deinit { if fd >= 0 { Darwin.close(fd) } }

    override var size: Int64 { length }

    private func load(_ no: Int64) -> Bool {
      if no == lastNo { return true }
      tick += 1
      if let hit = cache[no] {
        cache[no] = (hit.block, tick)
        last = hit.block
      } else {
        let from = no << 16
        guard let b = try? read(from, Int(min(65536, length - from))) else { return false }
        if cache.count >= 48, let oldest = cache.min(by: { $0.value.used < $1.value.used })?.key { cache[oldest] = nil }
        cache[no] = (b, tick)
        last = b
      }
      lastNo = no
      return true
    }

    override func at(_ i: Int64) -> Int {
      guard i >= 0, i < length, load(i >> 16) else { return -1 }
      let k = Int(i & 0xFFFF)
      return k < last.count ? Int(last[k]) : -1
    }

    override func slice(_ from: Int64, _ count: Int) throws -> [UInt8] {
      guard from >= 0, count >= 0, from <= length, Int64(count) <= length - from else { throw Invalid("reads past the end of the file") }
      if count == 0 { return [] }
      // Most are tokens, of the block being read.
      if count < 65536, from >> 16 == (from + Int64(count) - 1) >> 16, load(from >> 16) {
        let k = Int(from & 0xFFFF)
        if k + count <= last.count { return Array(last[k..<k + count]) }
      }
      return try read(from, count)
    }

    private func read(_ from: Int64, _ count: Int) throws -> [UInt8] {
      guard count > 0 else { return [] }
      var out = [UInt8](repeating: 0, count: count)
      var done = 0
      while done < count {
        let n = out.withUnsafeMutableBytes { pread(fd, $0.baseAddress.map { $0 + done }, count - done, off_t(from) + off_t(done)) }
        if n < 0 && errno == EINTR { continue }
        guard n > 0 else { throw Invalid("the file could not be read") }
        done += n
      }
      return out
    }
  }

  let bytes: Bytes

  // MARK: - values

  class Value {
    fileprivate func write(_ out: inout [UInt8]) {}
    final var name: String? { (self as? Name)?.value }
    final var text: String? { (self as? Raw).map { Der.latin1($0.raw) } }
    final var int: Int? { text.flatMap { Int32($0) }.map { Int($0) } }
    final var long: Int64? { text.flatMap { Int64($0) } }
  }
  final class Ref: Value, CustomStringConvertible {
    let num: Int
    let gen: Int
    init(_ num: Int, _ gen: Int) { self.num = num; self.gen = gen }
    var description: String { "\(num) \(gen) R" }
    override func write(_ out: inout [UInt8]) { out += Array(description.utf8) }
  }
  final class Name: Value {
    /// Latin-1, as written in the file (its #xx escapes too).
    let value: String
    init(_ value: String) { self.value = value }
    override func write(_ out: inout [UInt8]) { out.append(0x2F); out += PdfFile.latin1(value) }
  }
  /// A number, string, boolean or null, as written in the file.
  final class Raw: Value {
    let raw: [UInt8]
    init(_ raw: [UInt8]) { self.raw = raw }
    convenience init(_ text: String) { self.init(PdfFile.latin1(text)) }
    override func write(_ out: inout [UInt8]) { out += raw }
  }
  final class Dict: Value {
    private(set) var keys: [String] = []
    private var map: [String: Value] = [:]
    subscript(_ k: String) -> Value? {
      get { map[k] }
      set {
        if let newValue {
          if map.updateValue(newValue, forKey: k) == nil { keys.append(k) }
        } else if map.removeValue(forKey: k) != nil {
          keys.removeAll { $0 == k }
        }
      }
    }
    override func write(_ out: inout [UInt8]) {
      out += [0x3C, 0x3C]
      for k in keys {
        out.append(0x2F)
        out += PdfFile.latin1(k)
        out.append(0x20)
        map[k]?.write(&out)
        out.append(0x20)
      }
      out += [0x3E, 0x3E]
    }
  }
  final class Arr: Value {
    var items: [Value]
    init(_ items: [Value] = []) { self.items = items }
    override func write(_ out: inout [UInt8]) {
      out.append(0x5B)
      for (i, x) in items.enumerated() {
        if i > 0 { out.append(0x20) }
        x.write(&out)
      }
      out.append(0x5D)
    }
  }
  final class Stream: Value {
    let dict: Dict
    let dataStart: Int64
    let num: Int
    let gen: Int
    init(_ dict: Dict, _ dataStart: Int64, _ num: Int, _ gen: Int) {
      self.dict = dict; self.dataStart = dataStart; self.num = num; self.gen = gen
    }
  }

  private enum Entry {
    case offset(Int64, Int)
    case inStream(Int, Int)
    case free
  }

  private var xref: [Int: Entry] = [:]
  private var objStmCache: [Int: (Bytes, [Int64])] = [:]
  private var objStmBytes: Int64 = 0
  private var resolving = 0
  /// The newest trailer (for an xref stream: its dictionary).
  private(set) var trailer = Dict()
  private(set) var startXref: Int64 = 0
  private(set) var lastXrefIsStream = false
  /// Set for encrypted files (that open without a password).
  private(set) var crypt: PdfCrypt?

  /// Not a damaged file: one that must not, or cannot, be changed.
  struct Refused: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
  }
  /// A damaged file, or anything else that went wrong.
  struct Invalid: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
  }

  /// An object to be written again under its number.
  func serialize(_ num: Int, _ v: Value?) throws -> [UInt8] {
    if let c = crypt, let v, case .inStream? = xref[num] { return PdfFile.write(try c.strings(v, num, 0)) }
    return PdfFile.write(v)
  }

  init(path: String, password: String = "") throws {
    bytes = try Blocks(path)
    let tail = try bytes.text(max(0, bytes.size - 2048), bytes.size)
    let word = Array("startxref".utf8)
    guard let at = PdfFile.lastIndex(of: word, in: tail) else { throw Invalid("no startxref") }
    var i = at + word.count
    while i < tail.count, [0x20, 0x09, 0x0A, 0x0B, 0x0C, 0x0D].contains(tail[i]) { i += 1 }
    var digits = ""
    while i < tail.count, i > at + word.count, (0x30...0x39).contains(tail[i]) {
      digits.unicodeScalars.append(Unicode.Scalar(tail[i]))
      i += 1
    }
    guard let start = Int64(digits) else { throw Invalid("no startxref") }
    startXref = start
    var t: Dict?
    var pos: Int64? = start
    var seen = Set<Int64>()
    while let p = pos, seen.insert(p).inserted {
      let (tr, stream) = try readXrefSection(p)
      if t == nil {
        t = tr
        lastXrefIsStream = stream
      }
      // Hybrid files: the table's trailer points to an xref stream too.
      if let x = tr["XRefStm"]?.long, seen.insert(x).inserted { _ = try readXrefSection(x) }
      pos = tr["Prev"]?.long
    }
    guard let t else { throw Invalid("no trailer") }
    trailer = t
    do {
      if let e = try resolve(trailer["Encrypt"]) as? Dict {
        let first = (try resolve(trailer["ID"]) as? Arr)?.items.first as? Raw
        crypt = try PdfCrypt(e, id: first.map { PdfCrypt.decodeString($0.raw) } ?? [], password: Array(password.utf8), resolve: { try self.resolve($0) })
      }
    } catch {
      throw Refused((error as? LocalizedError)?.errorDescription ?? "This PDF cannot be changed")
    }
  }

  /// A compressed cross reference can claim millions of objects in a small file.
  private func put(_ num: Int, _ e: Entry) throws {
    guard xref.count < PdfFile.maxObjects else { throw Invalid("too many objects") }
    xref[num] = e
  }

  private func readXrefSection(_ offset: Int64) throws -> (Dict, Bool) {
    let lx = try Lexer(offset, bytes)
    lx.skipSpace()
    if lx.peekKeyword("xref") {
      lx.pos += 4
      while true {
        lx.skipSpace()
        if lx.peekKeyword("trailer") {
          lx.pos += 7
          guard let d = try lx.value() as? Dict else { throw Invalid("bad trailer") }
          return (d, false)
        }
        let start = try lx.int()
        let count = try lx.int()
        var k = 0
        while k < count {
          let off = try lx.long()
          let gen = try lx.int()
          let type = try lx.token()
          let num = start + k
          if xref[num] == nil { try put(num, type == [0x6E] ? .offset(off, gen) : .free) }
          k += 1
        }
      }
    }
    // An xref stream: "n g obj << /Type /XRef … >> stream".
    guard let s = try parseIndirect(at: offset).1 as? Stream else { throw Invalid("bad xref at \(offset)") }
    let d = s.dict
    func ints(_ a: Arr) throws -> [Int] { try a.items.map { v in try v.int.orThrow("bad xref stream") } }
    guard let wArr = d["W"] as? Arr else { throw Invalid("bad xref stream") }
    let w = try ints(wArr)
    let size = try (d["Size"]?.int).orThrow("bad xref stream")
    let index = try (d["Index"] as? Arr).map(ints) ?? [0, size]
    guard w.count >= 3, w.allSatisfy({ $0 >= 0 && $0 <= 64 }), w[0] + w[1] + w[2] > 0, index.count % 2 == 0 else { throw Invalid("bad xref stream") }
    let data = try streamData(s)
    var p = 0
    func field(_ n: Int, _ or: Int64) throws -> Int64 {
      if n == 0 { return or }
      guard n <= data.count - p else { throw Invalid("the xref stream is too short") }
      var v: Int64 = 0
      for _ in 0..<n {
        v = (v << 8) | Int64(data[p])
        p += 1
      }
      return v
    }
    for k in stride(from: 0, to: index.count, by: 2) {
      var j = 0
      while j < index[k + 1] {
        let type = Int32(truncatingIfNeeded: try field(w[0], 1))
        let a = try field(w[1], 0)
        let b = try field(w[2], 0)
        let num = index[k] + j
        j += 1
        if xref[num] != nil { continue }
        switch type {
        case 1: try put(num, .offset(a, Int(Int32(truncatingIfNeeded: b))))
        case 2: try put(num, .inStream(Int(Int32(truncatingIfNeeded: a)), Int(Int32(truncatingIfNeeded: b))))
        default: try put(num, .free)
        }
      }
    }
    return (d, true)
  }

  // MARK: - objects

  func genOf(_ num: Int) -> Int {
    if case let .offset(_, gen)? = xref[num] { return gen }
    return 0
  }

  /// The value of object `num` (a Stream for a stream), or nil.
  func obj(_ num: Int) throws -> Value? {
    // A crafted file may have objects that need themselves (an object stream in itself).
    guard resolving < 24 else { throw Invalid("objects nested too deep") }
    resolving += 1
    defer { resolving -= 1 }
    switch xref[num] {
    case let .offset(offset, _)?:
      return try parseIndirect(at: offset).1
    case let .inStream(stream, index)?:
      let (data, offsets) = try objectStream(stream)
      guard index >= 0, index < offsets.count else { throw Invalid("no object \(num) in its object stream") }
      return try Lexer(offsets[index], data).value()
    default:
      return nil
    }
  }

  private func objectStream(_ num: Int) throws -> (Bytes, [Int64]) {
    if let hit = objStmCache[num] { return hit }
    guard let s = try obj(num) as? Stream, let n = s.dict["N"]?.int, let first = s.dict["First"]?.int, n >= 0 else { throw Invalid("bad object stream \(num)") }
    let data = Memory(try streamData(s))
    guard Int64(n) <= data.size else { throw Invalid("bad object stream \(num)") }
    let lx = try Lexer(0, data)
    var offsets: [Int64] = []
    for _ in 0..<n {
      _ = try lx.token()
      offsets.append(Int64(first) + Int64(try lx.int()))
    }
    if objStmBytes + data.size > Int64(PdfFile.maxStream) {
      objStmCache.removeAll()
      objStmBytes = 0
    }
    objStmCache[num] = (data, offsets)
    objStmBytes += data.size
    return (data, offsets)
  }

  func resolve(_ v: Value?) throws -> Value? {
    if let r = v as? Ref { return try obj(r.num) }
    return v
  }

  private func parseIndirect(at offset: Int64) throws -> (Ref, Value) {
    let lx = try Lexer(offset, bytes)
    let num = try lx.int()
    let gen = try lx.int()
    guard try lx.token() == Array("obj".utf8) else { throw Invalid("no object at \(offset)") }
    let v = try lx.value()
    lx.skipSpace()
    if let d = v as? Dict, lx.peekKeyword("stream") {
      lx.pos += 6
      if lx.data.at(lx.pos) == 0x0D { lx.pos += 1 }
      if lx.data.at(lx.pos) == 0x0A { lx.pos += 1 }
      return (Ref(num, gen), Stream(d, lx.pos, num, gen))
    }
    return (Ref(num, gen), v)
  }

  /// Decoded data of a stream (no filter or FlateDecode, PNG/TIFF predictors).
  func streamData(_ s: Stream) throws -> [UInt8] {
    guard let len = try resolve(s.dict["Length"])?.int else { throw Invalid("a stream without a length") }
    guard len >= 0, len <= PdfFile.maxStream else { throw Invalid("a cross reference or object stream too large") }
    let stored = try bytes.slice(s.dataStart, len)
    let raw = s.dict["Type"]?.name == "XRef" ? stored : try crypt?.decryptStream(stored, s.num, s.gen) ?? stored
    func firstOf(_ v: Value?) -> Value? { (v as? Arr).map { $0.items.first } ?? v }
    guard let filter = firstOf(s.dict["Filter"])?.name else { return raw }
    guard filter == "FlateDecode" else { throw Invalid("unsupported filter \(filter)") }
    let out = try PdfFile.inflate(raw)
    let params = firstOf(try resolve(s.dict["DecodeParms"])) as? Dict
    func param(_ k: String) throws -> Int {
      guard let r = params?[k] as? Raw else { return 1 }
      return try r.int.orThrow("bad predictor")
    }
    if try param("Predictor") < 10 { return out }
    return try PdfFile.unpredictPng(out, try param("Columns"))
  }

  private static func inflate(_ data: [UInt8]) throws -> [UInt8] {
    var z = z_stream()
    guard inflateInit_(&z, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else { throw Invalid("zlib") }
    defer { inflateEnd(&z) }
    var out: [UInt8] = []
    var buf = [UInt8](repeating: 0, count: 65536)
    var input = data
    let count = input.count
    try input.withUnsafeMutableBufferPointer { src in
      z.next_in = src.baseAddress
      z.avail_in = UInt32(count)
      while true {
        let (rc, n) = buf.withUnsafeMutableBufferPointer { dst -> (Int32, Int) in
          z.next_out = dst.baseAddress
          z.avail_out = UInt32(dst.count)
          let rc = zlib.inflate(&z, Z_NO_FLUSH)
          return (rc, dst.count - Int(z.avail_out))
        }
        out += buf[0..<n]
        guard out.count <= maxStream else { throw Invalid("a cross reference or object stream too large") }
        // A truncated stream gives what it has.
        if rc == Z_STREAM_END || rc == Z_NEED_DICT || rc == Z_BUF_ERROR || (rc == Z_OK && n == 0 && z.avail_in == 0) { break }
        guard rc == Z_OK else { throw Invalid("a damaged compressed stream") }
      }
    }
    return out
  }

  private static func unpredictPng(_ data: [UInt8], _ columns: Int) throws -> [UInt8] {
    guard columns > 0 else { throw Invalid("bad predictor") }
    let rowLen = columns + 1
    let rows = data.count / rowLen
    if rows == 0 { return [] }
    var out = [UInt8](repeating: 0, count: rows * columns)
    for r in 0..<rows {
      let type = data[r * rowLen]
      let row = r * columns
      for c in 0..<columns {
        let x = Int(data[r * rowLen + 1 + c])
        let a = c > 0 ? Int(out[row + c - 1]) : 0
        let b = r > 0 ? Int(out[row - columns + c]) : 0
        let cc = c > 0 && r > 0 ? Int(out[row - columns + c - 1]) : 0
        let v: Int
        switch type {
        case 1: v = x + a
        case 2: v = x + b
        case 3: v = x + (a + b) / 2
        case 4:
          let p = a + b - cc
          let pa = abs(p - a), pb = abs(p - b), pc = abs(p - cc)
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : cc)
        default: v = x
        }
        out[row + c] = UInt8(truncatingIfNeeded: v)
      }
    }
    return out
  }

  // MARK: - documents

  func rootRef() throws -> Ref { try (trailer["Root"] as? Ref).orThrow("no catalog") }
  func size() throws -> Int {
    // Room for the numbers an update adds.
    guard let n = trailer["Size"]?.int, n > 0, n < Int(Int32.max) - 4096 else { throw Invalid("bad /Size") }
    return n
  }
  func dict(_ num: Int) throws -> Dict { try (obj(num) as? Dict).orThrow("object \(num) is not a dictionary") }

  /// The object of page `index` (0-based), walking the page tree.
  func pageRef(_ index: Int) throws -> Ref {
    guard index >= 0 else { throw Invalid("no page \(index)") }
    let catalog = try dict(rootRef().num)
    var node = try (catalog["Pages"] as? Ref).orThrow("no page tree")
    var i = index
    var depth = 0
    while true {
      guard depth < 64 else { throw Invalid("the page tree loops") }
      depth += 1
      let d = try dict(node.num)
      guard let kids = try resolve(d["Kids"]) as? Arr else { throw Invalid("a page tree node without kids") }
      var next: Ref?
      for item in kids.items {
        let kid = try (item as? Ref).orThrow("bad page tree")
        let k = try dict(kid.num)
        if k["Type"]?.name == "Pages" || k["Kids"] != nil {
          let count = try (k["Count"]?.int).orThrow("bad page count")
          if i < count {
            next = kid
            break
          }
          i -= count
        } else {
          if i == 0 { return kid }
          i -= 1
        }
      }
      node = try next.orThrow("no page \(index)")
    }
  }

  // MARK: - lexer

  final class Lexer {
    var pos: Int64
    let data: Bytes
    private var depth = 0

    init(_ pos: Int64, _ data: Bytes) throws {
      guard pos >= 0, pos <= data.size else { throw Invalid("an offset outside the file: \(pos)") }
      self.pos = pos
      self.data = data
    }

    private func isSpace(_ b: Int) -> Bool { b == 0x20 || b == 0x0A || b == 0x0D || b == 0x09 || b == 0x0C || b == 0x00 }
    private func isDelim(_ b: Int) -> Bool {
      switch b {
      case 0x28, 0x29, 0x3C, 0x3E, 0x5B, 0x5D, 0x7B, 0x7D, 0x2F, 0x25: return true
      default: return false
      }
    }
    private func at(_ i: Int64) -> Int { data.at(i) }

    func skipSpace() {
      while pos < data.size {
        let b = at(pos)
        if isSpace(b) { pos += 1 }
        else if b == 0x25 { while pos < data.size && at(pos) != 0x0A && at(pos) != 0x0D { pos += 1 } }
        else { break }
      }
    }

    func peekKeyword(_ k: StaticString) -> Bool {
      for i in 0..<k.utf8CodeUnitCount where at(pos + Int64(i)) != Int(k.utf8Start[i]) { return false }
      let after = at(pos + Int64(k.utf8CodeUnitCount))
      return after == -1 || isSpace(after) || isDelim(after)
    }

    private func regular() throws -> [UInt8] {
      let start = pos
      while pos < data.size && !isSpace(at(pos)) && !isDelim(at(pos)) { pos += 1 }
      return try data.text(start, pos)
    }

    /// A regular token (number or keyword).
    func token() throws -> [UInt8] {
      skipSpace()
      return try regular()
    }
    func int() throws -> Int { Int(try Int32(Der.latin1(token())).orThrow("not a number, before \(pos)")) }
    func long() throws -> Int64 { try Int64(Der.latin1(token())).orThrow("not a number, before \(pos)") }

    /// A damaged or crafted file ends in an error, not in a loop.
    func value() throws -> Value {
      guard depth < 100 else { throw Invalid("values nested too deep") }
      depth += 1
      defer { depth -= 1 }
      return try read()
    }

    private func read() throws -> Value {
      skipSpace()
      guard pos < data.size else { throw Invalid("the file ends in the middle of a value") }
      let b = at(pos)
      if b == 0x2F {
        pos += 1
        return Name(Der.latin1(try regular()))
      }
      if b == 0x3C && at(pos + 1) == 0x3C {
        pos += 2
        let d = Dict()
        while true {
          skipSpace()
          if at(pos) == 0x3E && at(pos + 1) == 0x3E {
            pos += 2
            return d
          }
          guard let k = try value() as? Name else { throw Invalid("a dictionary key that is not a name, before \(pos)") }
          d[k.value] = try value()
        }
      }
      if b == 0x3C {
        let start = pos
        while at(pos) != 0x3E && at(pos) != -1 { pos += 1 }
        pos += 1
        return Raw(try data.text(start, pos))
      }
      if b == 0x28 {
        let start = pos
        var open = 0
        repeat {
          switch at(pos) {
          case 0x5C: pos += 1
          case 0x28: open += 1
          case 0x29: open -= 1
          default: break
          }
          pos += 1
        } while open > 0 && pos < data.size
        return Raw(try data.text(start, pos))
      }
      if b == 0x5B {
        pos += 1
        let a = Arr()
        while true {
          skipSpace()
          if at(pos) == 0x5D {
            pos += 1
            return a
          }
          a.items.append(try value())
        }
      }
      let t = try token()
      guard !t.isEmpty else { throw Invalid("unexpected character at \(pos)") }
      // "n g R": a reference.
      func digits(_ x: [UInt8]) -> Bool { !x.isEmpty && x.allSatisfy { $0 >= 0x30 && $0 <= 0x39 } }
      if digits(t) {
        let save = pos
        let g = try token()
        if digits(g), try token() == [0x52] {
          guard let num = Int32(Der.latin1(t)), let gen = Int32(Der.latin1(g)) else { throw Invalid("bad reference before \(pos)") }
          return Ref(Int(num), Int(gen))
        }
        pos = save
      }
      return Raw(t)
    }
  }

  fileprivate static let maxToken: Int64 = 16 << 20
  private static let maxStream = 64 << 20
  private static let maxObjects = 1 << 22

  /// Serializes a value the way it was read (strings and numbers verbatim).
  static func write(_ v: Value?) -> [UInt8] {
    var out: [UInt8] = []
    if let v { v.write(&out) } else { out += Array("null".utf8) }
    return out
  }

  /// A text string for PDF: UTF-16BE with its BOM, as hex.
  static func textString(_ s: String) -> Raw {
    Raw(hexString([0xFE, 0xFF] + s.utf16.flatMap { [UInt8($0 >> 8), UInt8($0 & 0xFF)] }))
  }

  /// <hex>
  static func hexString(_ b: [UInt8]) -> [UInt8] { [0x3C] + hex(b) + [0x3E] }
  static func hex(_ b: [UInt8]) -> [UInt8] {
    let digits = Array("0123456789ABCDEF".utf8)
    return b.flatMap { [digits[Int($0 >> 4)], digits[Int($0 & 15)]] }
  }

  static func latin1(_ s: String) -> [UInt8] { s.unicodeScalars.map { UInt8(exactly: $0.value) ?? 0x3F } }

  private static func lastIndex(of word: [UInt8], in b: [UInt8]) -> Int? {
    guard b.count >= word.count else { return nil }
    for i in stride(from: b.count - word.count, through: 0, by: -1) where b[i..<i + word.count].elementsEqual(word) { return i }
    return nil
  }
}

extension Optional {
  fileprivate func orThrow(_ message: @autoclosure () -> String) throws -> Wrapped {
    guard let self else { throw PdfFile.Invalid(message()) }
    return self
  }
}
