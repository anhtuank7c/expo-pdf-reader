import CryptoKit
import ExpoModulesCore
import UIKit

/// What a library shows of a document without opening it: its cover, a color,
/// its key and page count. Made once, kept on disk; encrypted for a sealed
/// book, which has one only if its license allows it (`allowCover`, or
/// screenshots), as a library can be captured. The license is asked again from
/// time to time: a right that is taken back takes the cover away.
enum Covers {
  static let io = DispatchQueue(label: "pdf-covers", qos: .userInitiated)
  private static let width = 420
  /// How long what a license said of a sealed book stands: with a cover, and without.
  private static let day: TimeInterval = 24 * 3600
  private static let soon: TimeInterval = 10 * 60
  private static let memory = Locked(LRU<String, CGImage>(limit: 24 << 20))
  private static let paper = UIColor(red: 0x8D / 255, green: 0x6E / 255, blue: 0x63 / 255, alpha: 1)

  private static func id(_ s: [String: Any]) -> String {
    if let b = s["bookId"] as? String { return String(sha256Hex("book:\(b)").prefix(24)) }
    if let b64 = s["base64"] as? String { return String(sha256Hex("data:\(b64)").prefix(24)) }
    let p = plainPath(s["uri"] as? String ?? "")
    let a = try? FileManager.default.attributesOfItem(atPath: p)
    return String(sha256Hex("\(StoredPath.pack(p))|\(a?[.size] ?? 0)|\((a?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0)").prefix(24))
  }

  /// A random key in the Keychain, of this device only.
  private static func key() throws -> SymmetricKey {
    let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "expo.pdfreader.covers", kSecAttrAccount as String: "key"]
    var out: CFTypeRef?
    if SecItemCopyMatching(q.merging([kSecReturnData as String: true]) { $1 } as CFDictionary, &out) == errSecSuccess, let d = out as? Data { return SymmetricKey(data: d) }
    let k = SymmetricKey(size: .bits256)
    let d = k.withUnsafeBytes { Data($0) }
    guard SecItemAdd(q.merging([kSecValueData as String: d, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 } as CFDictionary, nil) == errSecSuccess else { throw PdfError("Can't keep the covers' key") }
    return k
  }

  /// On `io`.
  static func info(_ source: [String: Any]) throws -> [String: Any] {
    let dir = Folders.cache("covers")
    let name = id(source)
    let sealed = source["bookId"] is String
    let meta = dir.appendingPathComponent("\(name).json")
    let image = dir.appendingPathComponent(sealed ? "\(name).bin" : "\(name).png")
    var o = (try? Data(contentsOf: meta)).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
    if o?["hasCover"] as? Bool == true, !FileManager.default.fileExists(atPath: image.path) { o = nil }
    let written = (try? FileManager.default.attributesOfItem(atPath: meta.path))?[.modificationDate] as? Date
    let age = written.map { Date().timeIntervalSince($0) } ?? -1
    if o == nil || (sealed && !(0...(o?["hasCover"] as? Bool == true ? day : soon)).contains(age)) {
      do {
        let made = try make(source, sealed, image)
        if made["hasCover"] as? Bool != true { forget(name, image) }
        try? JSONSerialization.data(withJSONObject: made).write(to: meta, options: .atomic)
        o = made
      } catch let e as SecureClient.HttpError where e.status == 403 || e.status == 404 {
        // No longer this reader's book.
        forget(name, image)
        try? FileManager.default.removeItem(at: meta)
        throw e
      } catch {
        // Offline: what is known of it.
        if o == nil { throw error }
      }
    }
    var out = o ?? [:]
    out["cover"] = out["hasCover"] as? Bool == true && !sealed ? image.absoluteString : ""
    return out
  }

  private static func forget(_ name: String, _ image: URL) {
    try? FileManager.default.removeItem(at: image)
    memory.with { $0.remove(name) }
  }

  /// What is kept of sealed books other than these goes: they are no longer the reader's.
  static func keepOnly(_ books: [String]) {
    io.async {
      let keep = Set(books.map { id(["bookId": $0]) })
      let dir = Folders.cache("covers")
      for f in (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [] {
        let name = f.deletingPathExtension().lastPathComponent
        if keep.contains(name) { continue }
        let sealed: Bool
        switch f.pathExtension {
        case "bin": sealed = true
        case "json":
          let o = (try? Data(contentsOf: f)).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
          sealed = (o?["key"] as? String)?.hasPrefix("book:") == true
        default: sealed = false
        }
        if sealed { forget(name, f) }
      }
    }
  }

  private static func make(_ source: [String: Any], _ sealed: Bool, _ file: URL) throws -> [String: Any] {
    let doc = try ReaderDocument.open(source)
    defer { doc.close() }
    let aspect = min(max(doc.aspect(0), 0.5), 2.2)
    var color = paper
    var done = false
    // A library can be captured: a page of a sealed book only if its license says so.
    let shown = !sealed || doc.rights["allowCover"] as? Bool == true || doc.rights["allowScreenshots"] as? Bool == true
    if doc.pageCount > 0, shown, let page = try? doc.render(0, width: width, height: Int((CGFloat(width) * aspect).rounded())) {
      color = dominant(page)
      if let png = asCover(page).pngData() {
        let bytes = sealed ? try AES.GCM.seal(png, using: key()).combined : png
        done = (try? bytes?.write(to: file, options: .atomic)) != nil
      }
    }
    var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0
    color.getRed(&r, green: &g, blue: &b, alpha: nil)
    return ["key": doc.docKey, "pageCount": doc.pageCount, "aspect": Double(aspect), "color": String(format: "#%02X%02X%02X", Int((r * 255).rounded()), Int((g * 255).rounded()), Int((b * 255).rounded())),
            "hasCover": done, "signatures": sealed ? 0 : doc.pdf.signatureCount]
  }

  /// The page as a book: rounded, darker along the spine.
  private static func asCover(_ page: CGImage) -> UIImage {
    let size = CGSize(width: page.width, height: page.height)
    let f = UIGraphicsImageRendererFormat()
    f.scale = 1
    return UIGraphicsImageRenderer(size: size, format: f).image { x in
      let c = x.cgContext
      let w = size.width, h = size.height
      let p = UIBezierPath()
      p.move(to: CGPoint(x: 6, y: 0))
      p.addArc(withCenter: CGPoint(x: w - 16, y: 16), radius: 16, startAngle: -.pi / 2, endAngle: 0, clockwise: true)
      p.addArc(withCenter: CGPoint(x: w - 16, y: h - 16), radius: 16, startAngle: 0, endAngle: .pi / 2, clockwise: true)
      p.addArc(withCenter: CGPoint(x: 6, y: h - 6), radius: 6, startAngle: .pi / 2, endAngle: .pi, clockwise: true)
      p.addArc(withCenter: CGPoint(x: 6, y: 6), radius: 6, startAngle: .pi, endAngle: .pi * 1.5, clockwise: true)
      p.close()
      p.addClip()
      UIImage(cgImage: page).draw(in: CGRect(origin: .zero, size: size))
      let colors = [UIColor(white: 0, alpha: 70 / 255), UIColor(white: 0, alpha: 12 / 255), UIColor(white: 1, alpha: 50 / 255), UIColor(white: 0, alpha: 34 / 255), UIColor(white: 0, alpha: 0)].map(\.cgColor)
      if let g = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray, locations: [0, 0.28, 0.4, 0.55, 1]) {
        c.drawLinearGradient(g, start: .zero, end: CGPoint(x: w * 0.1, y: 0), options: [])
      }
    }
  }

  private static func dominant(_ page: CGImage) -> UIColor {
    guard let small = Images.scaled(page, 24, 24), let data = small.dataProvider?.data, let p = CFDataGetBytePtr(data), CFDataGetLength(data) >= small.bytesPerRow * 24 else { return paper }
    var r = 0.0, g = 0.0, b = 0.0, sum = 0.0
    for y in 0..<24 { for x in 0..<24 {
      let o = y * small.bytesPerRow + x * 4
      let B = Double(p[o]), G = Double(p[o + 1]), R = Double(p[o + 2])
      let w = 0.001 + pow((max(R, G, B) - min(R, G, B)) / 255, 2)  // (saturation × value)²
      r += R * w; g += G * w; b += B * w; sum += w
    } }
    var h: CGFloat = 0, s: CGFloat = 0, v: CGFloat = 0
    UIColor(red: r / sum / 255, green: g / sum / 255, blue: b / sum / 255, alpha: 1).getHue(&h, saturation: &s, brightness: &v, alpha: nil)
    return s < 0.12 ? paper : UIColor(hue: h, saturation: min(max(s, 0.3), 0.75), brightness: min(max(v, 0.45), 0.8), alpha: 1)
  }

  /// On `io`.
  static func image(_ source: [String: Any]) -> CGImage? {
    let name = id(source)
    guard (try? info(source))?["hasCover"] as? Bool == true else { return nil }
    if let i = memory.with({ $0.get(name) }) { return i }
    let sealed = source["bookId"] is String
    let dir = Folders.cache("covers")
    if let d = try? Data(contentsOf: dir.appendingPathComponent(sealed ? "\(name).bin" : "\(name).png")),
       let png = sealed ? try? AES.GCM.open(AES.GCM.SealedBox(combined: d), using: key()) : d, let i = Images.decode(png) {
      memory.with { $0.put(name, i, cost: i.width * i.height * 4) }
      return i
    }
    try? FileManager.default.removeItem(at: dir.appendingPathComponent("\(name).json"))
    return nil
  }
  static func cached(_ source: [String: Any]) -> CGImage? { memory.with { $0.get(id(source)) } }
}

/// The cover of a document, fading in; nothing while it loads or without one.
final class PdfCover: ExpoView {
  let onShown = EventDispatcher()
  private var source: [String: Any]?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    layer.contentsGravity = .resize
    isUserInteractionEnabled = false
  }
  func setSource(_ s: [String: Any]?) {
    if let a = s, let b = source, NSDictionary(dictionary: a).isEqual(to: b) { return }
    source = s
    layer.contents = nil
    load()
  }
  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { layer.contents = nil } else if layer.contents == nil { load() }
  }
  private func load() {
    guard let s = source, window != nil else { return }
    if let i = Covers.cached(s) {
      layer.contents = i
      return onShown([:])
    }
    Covers.io.async {
      let i = Covers.image(s)
      DispatchQueue.main.async { [weak self] in
        guard let self = self, let i = i, self.window != nil, let now = self.source, NSDictionary(dictionary: now).isEqual(to: s) else { return }
        self.layer.contents = i
        let a = CABasicAnimation(keyPath: "opacity")
        a.fromValue = 0
        a.toValue = 1
        a.duration = 0.22
        self.layer.add(a, forKey: "fade")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.22) { [weak self] in self?.onShown([:]) }
      }
    }
  }
}
