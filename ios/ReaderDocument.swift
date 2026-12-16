import CryptoKit
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// An open document: PDFium's, its source and page sizes. Used on one render thread.
final class ReaderDocument {
  let pdf: PdfiumDocument
  let source: RangeSource?
  /// Over ranges, only the first page's size is read at open: the others
  /// start as that estimate and are read when they come near (resolveSizes).
  /// Read on the main thread for layout, written on the render thread.
  private var sizes: [CGSize]
  private var known: [Bool]
  private let sizesLock = NSLock()
  private var allKnown: Bool
  var allSizesKnown: Bool {
    sizesLock.lock(); defer { sizesLock.unlock() }
    return allKnown
  }
  let pageCount: Int
  let thumbs: ThumbnailStore
  let watermark: String
  let rights: [String: Any]
  let licenseId: String?
  let docKey: String
  /// The local file, when the document is one (or a cached remote copy).
  let path: String?
  /// True when a cached copy was served because the server could not be reached.
  let isStale: Bool
  var signatureCount = 0

  private init(pdf: PdfiumDocument, source: RangeSource?, sizes: [CGSize], known: [Bool], thumbs: ThumbnailStore, watermark: String, rights: [String: Any], licenseId: String?, docKey: String, path: String?, isStale: Bool = false) {
    self.pdf = pdf; self.source = source; self.sizes = sizes; self.known = known; self.allKnown = !known.contains(false); self.pageCount = sizes.count
    self.thumbs = thumbs; self.watermark = watermark
    self.rights = rights; self.licenseId = licenseId; self.docKey = docKey; self.path = path; self.isStale = isStale
  }

  func sizeKnown(_ i: Int) -> Bool {
    sizesLock.lock(); defer { sizesLock.unlock() }
    return !known.indices.contains(i) || known[i]
  }

  /// Reads the real sizes of the pages in from...to not read yet (render
  /// thread). True if one differs from its estimate: the layout must follow.
  /// A page that cannot be read now keeps its estimate and is tried again.
  func resolveSizes(_ from: Int, _ to: Int) -> Bool {
    if allSizesKnown { return false }
    let lo = max(0, from), hi = min(pageCount - 1, to)
    guard lo <= hi else { return false }
    sizesLock.lock()
    let first = (lo...hi).first(where: { !known[$0] }), last = (lo...hi).last(where: { !known[$0] })
    sizesLock.unlock()
    guard let a = first, let b = last else { return false }
    let floats = pdf.pageSizes(from: a, count: b - a + 1).withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
    sizesLock.lock(); defer { sizesLock.unlock() }
    var changed = false
    for k in 0..<floats.count / 2 where !known[a + k] {
      let s = CGSize(width: CGFloat(floats[k * 2]), height: CGFloat(floats[k * 2 + 1]))
      guard s.width > 0, s.height > 0 else { continue }
      if abs(s.width - sizes[a + k].width) > 0.5 || abs(s.height - sizes[a + k].height) > 0.5 { changed = true }
      sizes[a + k] = s
      known[a + k] = true
    }
    allKnown = !known.contains(false)
    return changed
  }
  func aspect(_ i: Int) -> CGFloat {
    sizesLock.lock(); defer { sizesLock.unlock() }
    guard sizes.indices.contains(i), sizes[i].width > 0, sizes[i].height > 0 else { return 1.414 }
    return min(max(sizes[i].height / sizes[i].width, 0.01), 100)
  }
  lazy var mark: UIImage? = licenseId.flatMap { $0.isEmpty ? nil : ForensicMark.tile($0) }

  var length: UInt64 {
    source?.length ?? ((try? FileManager.default.attributesOfItem(atPath: path ?? ""))?[.size] as? NSNumber)?.uint64Value ?? 0
  }
  func read(_ position: UInt64, _ count: Int) throws -> Data {
    try (source ?? FileRangeSource(path: path ?? "")).data(position, count)
  }

  /// `pixels` wide and high, from (x, y) of the page drawn `full`.
  func render(_ page: Int, width: Int, height: Int, x: Int = 0, y: Int = 0, full: (Int, Int)? = nil) throws -> CGImage {
    guard width > 0, height > 0, width <= 16384, height <= 16384,
          let c = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue), let data = c.data else { throw PdfError("Not enough memory for this page") }
    source?.lastError.set(nil)
    let code = pdf.renderPage(page, pixels: data, width: width, height: height, stride: c.bytesPerRow, x: x, y: y, pageWidth: full?.0 ?? width, pageHeight: full?.1 ?? height)
    if let e = source?.lastError.get { throw e }
    guard code == 0, let image = c.makeImage() else { throw PdfError("PDFium could not render the page (error \(code))") }
    return image
  }

  func close() {
    pdf.close()
    source?.close()
  }

  /// PDFium may keep a part it failed to read as broken: a fresh document on the same source reads it again.
  func reopened() -> ReaderDocument? {
    guard let s = source else { return nil }
    s.lastError.set(nil)
    guard let p = Self.open(s) else { return nil }
    pdf.close()
    sizesLock.lock()
    let (sz, kn) = (sizes, known)
    sizesLock.unlock()
    let d = ReaderDocument(pdf: p, source: s, sizes: sz, known: kn, thumbs: thumbs, watermark: watermark, rights: rights, licenseId: licenseId, docKey: docKey, path: path, isStale: isStale)
    d.signatureCount = signatureCount
    return d
  }

  static func open(_ s: RangeSource, _ password: String? = nil) -> PdfiumDocument? {
    PdfiumDocument.openLength(s.length, password: password) { pos, buf, n in s.readAt(pos, buf, Int(n)) }
  }

  static func open(_ source: [String: Any]) throws -> ReaderDocument {
    let book = source["bookId"] as? String
    if let b = book, !SealedRangeSource.isBookId(b) { throw PdfError("Not a book id") }
    let uri = source["uri"] as? String
    let headers = (source["headers"] as? [String: String]) ?? [:]
    let cache = (source["cache"] as? String).flatMap { $0 == "session" || $0 == "persistent" ? $0 : nil }
    var license: [String: Any]?
    var range: RangeSource?
    var cachedPath: String?
    var isStale = false
    if let b = book {
      guard let c = SecureClient.shared.get else { throw PdfError("Call secureLogin before opening a sealed book") }
      do { license = try c.license(b) } catch let e as SecureClient.HttpError {
        if e.status == 403 || e.status == 404 {
          SealedRangeSource.clearBook(b)
          c.forgetLicense(b)
        }
        throw e
      }
      range = try SealedRangeSource(c, license ?? [:])
    } else if let u = uri {
      if u.hasPrefix("http") {
        if let cache = cache {
          let maxAge = (source["maxAgeMs"] as? NSNumber)?.doubleValue
          let r = try PdfCache.shared.ensure(url: u, headers: headers, cache: cache, maxAgeMs: maxAge, cacheKey: source["cacheKey"] as? String)
          cachedPath = r.path
          isStale = r.isStale
        } else {
          range = try HttpRangeSource(url: u, headers: headers)
        }
      }
    } else if let b64 = source["base64"] as? String {
      guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters), !data.isEmpty else { throw PdfError("source base64 is not valid PDF bytes") }
      range = DataRangeSource(data)
    } else { throw PdfError("source needs a bookId, a uri, or base64") }
    let password = source["password"] as? String
    let path = range != nil ? nil : (cachedPath ?? plainPath(uri ?? ""))
    guard let pdf = range.map({ open($0, password) }) ?? PdfiumDocument.openPath(path ?? "", password: password) else {
      let e = range?.lastError.get
      let needsPassword = e == nil && PdfiumDocument.lastError() == 4
      range?.close()
      if let e = e { throw e }
      throw needsPassword
        ? PdfError("This PDF needs a password", code: "password")
        : PdfError("PDFium could not open the document (error \(PdfiumDocument.lastError()))")
    }
    let sizes: [CGSize]
    let known: [Bool]
    if range == nil {
      let floats = pdf.pageSizes().withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
      sizes = (0..<floats.count / 2).map { CGSize(width: CGFloat(floats[$0 * 2]), height: CGFloat(floats[$0 * 2 + 1])) }
      known = Array(repeating: true, count: sizes.count)
    } else {
      // Every page's size would read every page object: in many files they
      // lie spread over the whole file. The first page's stands for all until
      // they come near.
      let n = pdf.pageCount
      let first = pdf.pageSizes(from: 0, count: 1).withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
      let s0 = first.count == 2 && first[0] > 0 && first[1] > 0 ? CGSize(width: CGFloat(first[0]), height: CGFloat(first[1])) : CGSize(width: 612, height: 792)
      sizes = Array(repeating: s0, count: n)
      known = (0..<n).map { $0 == 0 && first.count == 2 && first[0] > 0 }
    }
    // A cached remote copy keys its thumbnails on the URL, not the cache file,
    // so they survive the file being re-downloaded.
    let name = cachedPath != nil ? (uri ?? "") : (path ?? uri ?? "")
    let contentKey = (range as? DataRangeSource)?.contentKey
    let thumbs = (range as? SealedRangeSource).map { ThumbnailStore(SealedRangeSource.safe(book ?? ""), $0.key) } ?? ThumbnailStore(String((contentKey ?? sha256Hex(thumbKey(name))).prefix(16)), nil)
    var rights: [String: Any] = [:]
    if let r = license?["rights"] as? [String: Any] {
      rights = ["kind": r["kind"] as? String ?? "", "rentalEndsAt": r["rentalEndsAt"] as? NSNumber ?? 0, "canPrint": r["canPrint"] as? Bool ?? false, "canCopy": r["canCopy"] as? Bool ?? false,
                "allowScreenshots": r["allowScreenshots"] as? Bool ?? true, "allowCover": r["allowCover"] as? Bool ?? false, "allowAI": r["allowAI"] as? Bool ?? false, "licenseExpiresAt": license?["expiresAt"] as? NSNumber ?? 0]
    }
    let id = pdf.fileId()
    let key = book.map { "book:\($0)" }
      ?? (!id.isEmpty ? "pdf:" + id.map { String(format: "%02x", $0) }.joined()
        : contentKey.map { "data:" + $0.prefix(32) } ?? "file:" + sha256Hex(StoredPath.pack(name)).prefix(32))
    return ReaderDocument(pdf: pdf, source: range, sizes: sizes, known: known, thumbs: thumbs, watermark: license?["watermark"] as? String ?? "", rights: rights, licenseId: license?["licenseId"] as? String, docKey: key, path: path, isStale: isStale)
  }

  /// A file written again at the same path has other thumbnails.
  private static func thumbKey(_ name: String) -> String {
    guard let a = try? FileManager.default.attributesOfItem(atPath: name) else { return name }
    return "\(StoredPath.pack(name))|\(a[.size] ?? 0)|\((a[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0)"
  }
}

enum Images {
  static func encode(_ image: CGImage, _ type: UTType, quality: Double = 1) -> Data? {
    let d = NSMutableData()
    guard let dst = CGImageDestinationCreateWithData(d, type.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(dst, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
    return CGImageDestinationFinalize(dst) ? d as Data : nil
  }
  /// Decoded now, not on the frame that first draws it.
  static func decode(_ data: Data) -> CGImage? {
    guard let s = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    return CGImageSourceCreateImageAtIndex(s, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
  }
  static func scaled(_ image: CGImage, _ w: Int, _ h: Int) -> CGImage? {
    guard let c = CGContext(data: nil, width: max(1, w), height: max(1, h), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return nil }
    c.interpolationQuality = .medium
    c.draw(image, in: CGRect(x: 0, y: 0, width: max(1, w), height: max(1, h)))
    return c.makeImage()
  }
}

/// Small JPEG of every page rendered once; encrypted with the book's key for a sealed book.
final class ThumbnailStore {
  static let width = 270
  private let id: String
  private let key: SymmetricKey?
  private let dir: URL
  init(_ id: String, _ key: SymmetricKey?) {
    self.id = id
    self.key = key
    dir = Folders.cache("thumbs").appendingPathComponent(id)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  }
  private func file(_ p: Int) -> URL { dir.appendingPathComponent(key == nil ? "\(p).jpg" : "\(p).bin") }
  private func aad(_ p: Int) -> Data { Data("thumb:\(id):\(p)".utf8) }
  func has(_ p: Int) -> Bool { FileManager.default.fileExists(atPath: file(p).path) }

  func save(_ p: Int, _ image: CGImage) {
    guard let jpeg = Images.encode(image, .jpeg, quality: 0.72) else { return }
    guard let k = key else { try? jpeg.write(to: file(p), options: .atomic); return }
    try? AES.GCM.seal(jpeg, using: k, authenticating: aad(p)).combined?.write(to: file(p), options: .atomic)
  }
  func load(_ p: Int) -> CGImage? {
    guard let d = try? Data(contentsOf: file(p)) else { return nil }
    let jpeg = key.map { k in try? AES.GCM.open(AES.GCM.SealedBox(combined: d), using: k, authenticating: aad(p)) } ?? d
    if let j = jpeg, let i = Images.decode(j) { return i }
    try? FileManager.default.removeItem(at: file(p))
    return nil
  }
}

/// The invisible mark that names the license (server/src/watermark.js): a 48
/// device-pixel tile, so its UIImage has the scale of the screen it is drawn on.
enum ForensicMark {
  static func tile(_ licenseId: String) -> UIImage? {
    let digest = Array(SHA256.hash(data: Data("wm:\(licenseId)".utf8)).prefix(4))
    let crc = crc32(digest)
    let bytes = digest + [UInt8(crc >> 24), UInt8(crc >> 16 & 255), UInt8(crc >> 8 & 255), UInt8(crc & 255)]
    // Black at alpha 6.
    var px = [UInt8](repeating: 0, count: 48 * 48 * 4)
    for i in 0..<64 where bytes[i >> 3] >> UInt8(7 - (i & 7)) & 1 == 1 {
      for dy in 0..<2 { for dx in 0..<2 { px[(((i >> 3) * 6 + 2 + dy) * 48 + (i & 7) * 6 + 2 + dx) * 4 + 3] = 6 } }
    }
    guard let p = CGDataProvider(data: Data(px) as CFData),
          let image = CGImage(width: 48, height: 48, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: 192, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: p, decode: nil, shouldInterpolate: false, intent: .defaultIntent) else { return nil }
    return UIImage(cgImage: image, scale: UIScreen.main.scale, orientation: .up)
  }
  static func crc32(_ b: [UInt8]) -> UInt32 {
    var c: UInt32 = 0xFFFF_FFFF
    for x in b {
      c ^= UInt32(x)
      for _ in 0..<8 { c = c & 1 == 1 ? (c >> 1) ^ 0xEDB8_8320 : c >> 1 }
    }
    return ~c
  }
}
