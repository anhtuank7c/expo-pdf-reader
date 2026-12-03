import CryptoKit
import Foundation

/// The bytes of a sealed book for PDFium. Sealed chunks are kept on disk as
/// they arrived (AES-256-GCM ciphertext) and decrypted in memory only.
final class SealedRangeSource: ChunkedSource {
  private let client: SecureClient
  private let bookId: String
  private let licenseId: String
  private let chunkSize: Int
  private let sealedSize: Int
  private let chunkCount: Int
  private let size: UInt64
  private let prefix: Data
  let key: SymmetricKey
  private let file: FileHandle
  private let presentFile: URL
  private var present: Set<Int>
  private let lock = NSRecursiveLock()
  private let plain = Locked(LRU<Int, Data>(limit: 16))
  private(set) var revoked = false
  private(set) var networkChunks = 0
  private(set) var diskChunks = 0
  let cachedChunksAtOpen: Int
  private var closed = false

  override var length: UInt64 { size }
  override var chunkBytes: Int { chunkSize }

  init(_ client: SecureClient, _ l: [String: Any]) throws {
    func int(_ k: String) -> Int { (l[k] as? NSNumber)?.intValue ?? 0 }
    self.client = client
    bookId = l["bookId"] as? String ?? ""
    licenseId = l["licenseId"] as? String ?? ""
    chunkSize = int("chunkSize")
    sealedSize = int("sealedChunkSize")
    chunkCount = int("chunkCount")
    let n = int("fileSize")
    size = UInt64(max(0, n))
    prefix = Data(base64Encoded: l["noncePrefix"] as? String ?? "") ?? Data()
    let (body, overflow) = max(0, chunkCount - 1).multipliedReportingOverflow(by: chunkSize)
    guard chunkSize > 0, sealedSize > chunkSize, chunkCount > 0, prefix.count == 4, !overflow, n > body, n - body <= chunkSize,
          let wrapped = Data(base64Encoded: l["wrappedKey"] as? String ?? "") else { throw PdfError("The license of this book can't be read") }
    key = try DeviceKeys.unwrap(wrapped)
    let dir = Folders.cache("books")
    let path = dir.appendingPathComponent("\(Self.safe(bookId)).sealed")
    presentFile = dir.appendingPathComponent("\(Self.safe(bookId)).present")
    if !FileManager.default.fileExists(atPath: path.path) {
      FileManager.default.createFile(atPath: path.path, contents: nil)
      try? FileManager.default.removeItem(at: presentFile)
    }
    file = try FileHandle(forUpdating: path)
    let bits = (try? Data(contentsOf: presentFile)).map { [UInt8]($0) } ?? []
    var set = Set<Int>()
    for i in 0..<min(chunkCount, bits.count * 8) where bits[i >> 3] >> UInt8(i & 7) & 1 == 1 { set.insert(i) }
    present = set
    cachedChunksAtOpen = set.count
  }

  /// A book's id as a file name: it comes from the server.
  /**
   * A book id goes into file names and the server's URLs, and comes from
   * JavaScript (a deep link, a list): only the ids a server makes pass,
   * letters, digits, "-" and "_" (as on Android, BookId.kt).
   */
  static func isBookId(_ id: String) -> Bool {
    !id.isEmpty && id.utf8.count <= 64 && id.unicodeScalars.allSatisfy { $0.isASCII && (CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_") }
  }

  static func safe(_ id: String) -> String {
    let ok = !id.isEmpty && id.utf8.count <= 80 && !id.hasPrefix(".") && id.unicodeScalars.allSatisfy { $0.isASCII && ($0.properties.isAlphabetic || $0.properties.numericType != nil || "-_.".unicodeScalars.contains($0)) }
    return ok ? id : sha256Hex(id)
  }

  private func sealedLength(_ i: Int) -> Int {
    i == chunkCount - 1 ? Int(size) - (chunkCount - 1) * chunkSize + (sealedSize - chunkSize) : sealedSize
  }

  private func decrypt(_ i: Int, _ sealed: Data) throws -> Data {
    var nonce = prefix
    withUnsafeBytes(of: UInt64(i).bigEndian) { nonce.append(contentsOf: $0) }
    let d = Data(sealed)
    let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: nonce), ciphertext: d.dropLast(16), tag: d.suffix(16))
    return try AES.GCM.open(box, using: key, authenticating: Data("\(bookId):\(i)".utf8))
  }

  private func fetch(_ from: Int) throws {
    var count = 1
    while count < 4, from + count < chunkCount, !present.contains(from + count) { count += 1 }
    let sealed: Data
    do { sealed = try client.sealedChunks(bookId, licenseId, from, count) } catch let e as SecureClient.HttpError {
      if e.status == 403 { revoked = true }
      throw e
    }
    let expected = (from..<from + count).reduce(0) { $0 + sealedLength($1) }
    guard sealed.count == expected else { throw PdfError("The book server sent an incomplete answer") }
    requests.with { $0 += 1 }
    bytesRead.with { $0 += Int64(sealed.count) }
    try file.seek(toOffset: UInt64(from) * UInt64(sealedSize))
    try file.write(contentsOf: sealed)
    for i in from..<from + count { present.insert(i) }
    networkChunks += count
  }

  override func chunk(_ i: Int) throws -> Data {
    if let d = plain.with({ $0.get(i) }) { return d }
    lock.lock(); defer { lock.unlock() }
    guard i >= 0, i < chunkCount, !closed else { throw PdfError("Outside the book") }
    if present.contains(i) { diskChunks += 1 } else { try fetch(i) }
    try file.seek(toOffset: UInt64(i) * UInt64(sealedSize))
    let sealed = try file.read(upToCount: sealedLength(i)) ?? Data()
    do {
      guard sealed.count == sealedLength(i) else { throw PdfError("Short chunk") }
      let d = try decrypt(i, sealed)
      plain.with { $0.put(i, d) }
      return d
    } catch {
      // Damaged on disk: downloaded again next time.
      present.remove(i)
      throw error
    }
  }

  override func close() {
    lock.lock(); defer { lock.unlock() }
    guard !closed else { return }
    closed = true
    var bits = [UInt8](repeating: 0, count: (chunkCount + 7) / 8)
    for i in present { bits[i >> 3] |= 1 << UInt8(i & 7) }
    try? Data(bits).write(to: presentFile, options: .atomic)
    try? file.close()
    if revoked {
      Self.clearBook(bookId)
      client.forgetLicense(bookId)
    }
  }

  static func clearBook(_ id: String) {
    let books = Folders.cache("books")
    for e in ["sealed", "present"] { try? FileManager.default.removeItem(at: books.appendingPathComponent("\(safe(id)).\(e)")) }
    try? FileManager.default.removeItem(at: Folders.cache("thumbs").appendingPathComponent(safe(id)))
  }
  static func clearCache() {
    try? FileManager.default.removeItem(at: Folders.cache("books"))
    try? FileManager.default.removeItem(at: Folders.cache("thumbs"))
  }
}
