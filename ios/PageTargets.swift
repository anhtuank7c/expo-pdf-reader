import CoreGraphics
import Foundation
import Vision

/**
 * What can be tapped on a page, beyond annotations:
 *
 *  - the document's own links (link annotations): to another page, or out;
 *  - addresses, emails, phone numbers and dates found in its text;
 *  - QR codes and barcodes printed on it, read from the rendered page.
 *
 * Boxes are normalized to the page. Anything that leaves the app goes
 * through LinkSafety (and the server's check) before it opens.
 */
enum PageTargets {
  struct Target: Equatable {
    /// uri | page | email | phone | address | date | launch | remote | code
    let kind: String
    /// The URL, page index, address, number, ISO date, or the code's content.
    let value: String
    /// The text it was found in (what the page shows).
    let text: String
    let rects: [CGRect]
    /// link (the document's), text (found in the text), code (QR, barcode)
    let source: String
    /// For codes: QR_CODE, EAN_13…; what the content is (url, payment, wifi, text…).
    var format: String?
    var contentType: String?

    func contains(_ x: CGFloat, _ y: CGFloat, _ slop: CGFloat) -> Bool {
      rects.contains {
        x >= $0.origin.x - slop && x < $0.origin.x + $0.size.width + slop && y >= $0.origin.y - slop && y < $0.origin.y + $0.size.height + slop
      }
    }
  }

  /* --- links of the document ------------------------------------------------------------ */

  /// `raw` as PdfiumDocument.pageLinks gives it.
  static func links(_ raw: String?, _ text: TextPage?) -> [Target] {
    Array((raw ?? "").utf16).split(whereSeparator: { $0 == 0x0A || $0 == 0x0D }).compactMap { line in
      let f = Array(line).parts("\t")
      guard f.count >= 6 else { return nil }
      let n = f[1...4].compactMap { Float($0.string) }.filter(\.isFinite)
      guard n.count == 4 else { return nil }
      // What the link covers on the page: the text a reader believes they tap.
      var shown = ""
      if let t = text {
        var first: Int?
        var last = 0
        for i in 0..<t.count {
          let x = (t.left(i) + t.right(i)) / 2, y = (t.top(i) + t.bottom(i)) / 2
          guard x >= n[0], x < n[2], y >= n[1], y < n[3] else { continue }
          if first == nil { first = i }
          last = i
        }
        if let first { shown = t.textOf(first, last) }
      }
      let box = TextPage.Box(left: n[0], top: n[1], right: n[2], bottom: n[3])
      return Target(kind: f[0].string, value: f[5].string, text: shown, rects: [box.rect], source: "link")
    }
  }

  /* --- found in the text ------------------------------------------------------------------- */

  /// Addresses, emails, numbers and dates of the page's text (the rules are in TextPatterns).
  static func inText(_ t: TextPage) -> [Target] {
    if t.isScan || t.isGarbled { return [] }
    return TextPatterns.find(t.units).map {
      Target(kind: $0.kind, value: $0.value, text: Array(t.units[$0.start..<$0.end]).string, rects: t.rects($0.start, $0.end - 1), source: "text")
    }
  }

  /* --- QR codes and barcodes ------------------------------------------------------------------ */

  /// With the names ZXing gives them on Android. Not Codabar, UPC-E, EAN-8: too little to
  /// check, lines of text pass for them.
  private static let formats: [VNBarcodeSymbology: String] = [
    .qr: "QR_CODE", .dataMatrix: "DATA_MATRIX", .aztec: "AZTEC", .pdf417: "PDF_417",
    .ean13: "EAN_13", .code128: "CODE_128", .code39: "CODE_39", .itf14: "ITF", .i2of5: "ITF",
  ]
  private static let linear: Set<String> = ["EAN_13", "UPC_A", "CODE_128", "CODE_39", "ITF"]

  /// Codes on a rendered page (several per page). Not on the main thread.
  static func codes(_ image: CGImage) -> [Target] {
    func detect(_ revision: Int?) -> [VNBarcodeObservation]? {
      let request = VNDetectBarcodesRequest()
      if let revision { request.revision = revision }
      let supported = Set((try? request.supportedSymbologies()) ?? [])
      request.symbologies = formats.keys.filter(supported.contains)
      guard (try? VNImageRequestHandler(cgImage: image).perform([request])) != nil else { return nil }
      return request.results ?? []
    }
    // The newer detectors cannot run everywhere (some simulators).
    #if targetEnvironment(simulator)
    let found = detect(VNDetectBarcodesRequestRevision1) ?? detect(nil) ?? []
    #else
    let found = detect(nil) ?? []
    #endif
    let w = CGFloat(max(image.width, 1)), h = CGFloat(max(image.height, 1))
    var seen = Set<String>()
    return found.compactMap { o in
      guard var format = formats[o.symbology], var content = o.payloadStringValue, !content.isEmpty else { return nil }
      // Vision has no UPC-A: it is the EAN-13 that begins with 0.
      if format == "EAN_13", content.utf16.count == 13, content.hasPrefix("0") {
        format = "UPC_A"
        content.removeFirst()
      }
      if format == "ITF" && content.utf16.count != 14 || format == "CODE_39" && content.utf16.count < 4 { return nil }
      guard seen.insert(content + format).inserted else { return nil }
      // From the bottom left, around the code; Android's box of bars is a little wider.
      let b = o.boundingBox
      var rect = CGRect(x: b.minX, y: 1 - b.maxY, width: b.width, height: b.height)
      if linear.contains(format) { rect = rect.insetBy(dx: -8 / w, dy: -8 / h) }
      return Target(kind: "code", value: content, text: content, rects: [rect], source: "code", format: format, contentType: contentType(content))
    }
  }

  private static let web = Rx("(?i)^(https?://|www\\.)")
  private static let scheme = Rx("^[a-zA-Z][a-zA-Z0-9+.-]*:")

  /// What a code holds: a link, a payment (VietQR / EMVCo), Wi-Fi, a contact, or text.
  static func contentType(_ s: String) -> String {
    let u = Array(s.utf16)
    let head = Array(u.prefix(12)).string.uppercased().utf16
    func begins(_ p: String) -> Bool { head.starts(with: p.utf16) }
    if web.found(u) { return "url" }
    if u.starts(with: "000201") { return "payment" }
    if begins("WIFI:") { return "wifi" }
    if begins("BEGIN:VCARD") || begins("MECARD:") { return "contact" }
    if begins("MAILTO:") || begins("MATMSG:") { return "email" }
    if begins("TEL:") || begins("SMSTO:") { return "phone" }
    if scheme.found(u) { return "scheme" }
    return "text"
  }

  /**
   * The readable fields of an EMVCo payment code (VietQR): merchant or
   * account name (59), city (60), amount (54), currency (53), purpose (62/08),
   * and for VietQR the bank BIN and account (38/01/00, 38/01/01).
   */
  static func payment(_ s: String) -> [String: String] {
    func tlv(_ x: [UInt16]) -> [String: [UInt16]] {
      var out: [String: [UInt16]] = [:]
      var i = 0
      while i + 4 <= x.count {
        guard x[i + 2] < 0x80, x[i + 3] < 0x80, let a = x[i + 2].digitValue, let b = x[i + 3].digitValue else { break }
        let end = i + 4 + a * 10 + b
        if end > x.count { break }
        out[Array(x[i..<(i + 2)]).string] = Array(x[(i + 4)..<end])
        i = end
      }
      return out
    }
    let top = tlv(Array(s.utf16))
    var out: [String: String] = [:]
    out["name"] = top["59"]?.string
    out["city"] = top["60"]?.string
    out["amount"] = top["54"]?.string
    out["currency"] = top["53"].map { $0.string == "704" ? "VND" : $0.string }
    out["purpose"] = top["62"].flatMap { tlv($0)["08"] }?.string
    let vietqr = tlv(top["38"] ?? [])
    if vietqr["00"]?.string == "A000000727", let account = vietqr["01"].map(tlv) {
      out["bank"] = account["00"]?.string
      out["account"] = account["01"]?.string
    }
    return out
  }

  /// The shape JS sees (NSNull where a value is null).
  static func toMap(_ t: Target, _ safety: LinkSafety.Verdict?) -> [String: Any] {
    func orNull(_ v: Any?) -> Any { v ?? NSNull() }
    return [
      "kind": t.kind, "value": t.value, "text": t.text, "source": t.source, "format": orNull(t.format),
      "contentType": orNull(t.contentType),
      "rects": t.rects.map { [Double($0.origin.x), Double($0.origin.y), Double($0.origin.x + $0.size.width), Double($0.origin.y + $0.size.height)] },
      "safety": orNull(safety.map(LinkSafety.toMap)),
      "payment": orNull(t.contentType == "payment" ? payment(t.value) : nil),
    ]
  }
}
