import CoreGraphics
import CoreText
import CryptoKit
import Foundation
import Security
import zlib

/// Signing PDFs on the phone. Both write an incremental update: the original
/// bytes stay as they are, so the signatures already in the document still
/// verify.
///
///  - Handwritten: the reader's ink strokes become vector paths in the page
///    content.
///  - Digital (PAdES, ETSI.CAdES.detached): a signature field with a visible
///    stamp, and a CMS signature made with an identity of the app's keychain
///    or a PKCS #12 file and its password.
enum PdfSigner {
  // MARK: - handwritten

  struct Ink {
    let page: Int
    /// 0xAARRGGBB
    let color: UInt32
    /// A fraction of the page width.
    let width: Float
    /// x, y pairs, normalized to the displayed page.
    let strokes: [[Float]]
  }

  /// Writes ink annotations into the PDF at `input` and saves it as `output`:
  /// each page gets one more content stream with its strokes. Only that is
  /// appended. (PDFium's own incremental save wrote every object again: the
  /// copy was twice the size of the file.)
  static func burnInk(input: String, output: String, inks: [Ink], password: String = "", progress: (Float) -> Void) throws {
    let pdf: PdfFile
    do {
      pdf = try PdfFile(path: input, password: password)
    } catch let e as PdfFile.Refused {
      throw e
    } catch {
      // Damaged in a way only PDFium repairs: through PDFium, if that stays reasonable.
      let size = (try? FileManager.default.attributesOfItem(atPath: input)[.size] as? NSNumber)?.int64Value ?? 0
      guard size < 64 << 20 else { throw PdfFile.Invalid("This PDF is damaged, and too large to repair on the phone") }
      return try burnInkWithPdfium(input, output, inks)
    }
    if pdf.crypt?.canModify == false { throw PdfFile.Refused("The owner of this PDF does not allow changing its pages") }
    let up = try PdfUpdate(input, pdf)
    var pages: [Int] = []
    for i in inks where !pages.contains(i.page) { pages.append(i.page) }
    for index in pages {
      let ref = try pdf.pageRef(index)
      let page = try pdf.dict(ref.num)
      let place = Place(box: try pageBox(pdf, ref), rotate: try rotation(pdf, ref))
      let save = up.newNumber()
      let strokes = up.newNumber()
      // The page's own content between q and Q: what it does to the coordinates ends with it.
      try up.addStream(save, "", Array("q\n".utf8))
      let drawn = inks.filter { $0.page == index }.map { inkContent($0, place) }.joined()
      try up.addStream(strokes, "", Array(("\nQ\n" + drawn).utf8))
      let own: [PdfFile.Value]
      switch page["Contents"] {
      case let a as PdfFile.Arr: own = a.items
      case let r as PdfFile.Ref: own = (try pdf.obj(r.num) as? PdfFile.Arr)?.items ?? [r]
      default: own = []
      }
      page["Contents"] = PdfFile.Arr([PdfFile.Ref(save, 0)] + own + [PdfFile.Ref(strokes, 0)])
      up.add(ref.num, pdf.genOf(ref.num), try pdf.serialize(ref.num, page))
    }
    try up.write(output, progress: progress)
    try check(input, output, 0)
  }

  /// A stroke as the reader draws it: curves through the middles of its points.
  private static func inkContent(_ a: Ink, _ p: Place) -> String {
    func channel(_ shift: UInt32) -> String { n(Float(a.color >> shift & 0xFF) / 255) }
    func at(_ x: Float, _ y: Float) -> String { "\(n(x)) \(n(y))" }
    var s = "q 1 J 1 j \(channel(16)) \(channel(8)) \(channel(0)) RG \(n(a.width * p.displayedWidth)) w\n"
    for stroke in a.strokes {
      let pts = (0..<stroke.count / 2).map { p.map(stroke[$0 * 2], stroke[$0 * 2 + 1]) }
      guard let first = pts.first, let last = pts.last else { continue }
      s += at(first.x, first.y) + " m "
      if pts.count == 1 { s += at(first.x + 0.01, first.y) + " l " }
      var (x, y) = first
      for k in 1..<max(1, pts.count) {
        let (cx, cy) = pts[k - 1]
        let ex = (cx + pts[k].x) / 2
        let ey = (cy + pts[k].y) / 2
        // A quadratic curve, as the cubic PDF has.
        s += at(x + (cx - x) * 2 / 3, y + (cy - y) * 2 / 3) + " "
        s += at(ex + (cx - ex) * 2 / 3, ey + (cy - ey) * 2 / 3) + " "
        s += at(ex, ey) + " c\n"
        x = ex
        y = ey
      }
      if pts.count > 1 { s += at(last.x, last.y) + " l " }
      s += "S\n"
    }
    return s + "Q\n"
  }

  /// PDF has no exponents: 1.0E-4 is not a number there.
  private static func n(_ v: Float) -> String {
    v.isFinite ? String(format: "%.3f", locale: Locale(identifier: "en_US_POSIX"), Double(v)) : "0.000"
  }

  private static func burnInkWithPdfium(_ input: String, _ output: String, _ inks: [Ink]) throws {
    guard let doc = PdfiumDocument.openPath(input, password: nil) else {
      throw PdfFile.Invalid("PDFium could not open the document (error \(PdfiumDocument.lastError()))")
    }
    defer { doc.close() }
    for a in inks {
      let strokes = a.strokes.filter { $0.count >= 2 }
      let points = strokes.flatMap { $0.prefix($0.count / 2 * 2) }
      let counts = strokes.map { Int32(clamping: $0.count / 2) }
      let ok = doc.addInk(
        a.page, points: points.withUnsafeBytes { Data($0) }, counts: counts.withUnsafeBytes { Data($0) }, argb: a.color, width: a.width)
      guard ok else { throw PdfFile.Invalid("Could not draw on page \(a.page + 1)") }
    }
    guard doc.saveIncremental(output) else { throw PdfFile.Invalid("Could not save \(output)") }
  }

  /// The copy opens, with the same pages and `more` signatures than the original; or it is deleted.
  private static func check(_ input: String, _ output: String, _ more: Int) throws {
    func look(_ path: String) -> (pages: Int, signatures: Int)? {
      guard let d = PdfiumDocument.openPath(path, password: nil) else { return nil }
      defer { d.close() }
      return (d.pageCount, d.signatureCount)
    }
    let a = look(input)
    let b = look(output)
    guard let a, let b, a.pages == b.pages, a.signatures + more == b.signatures else {
      unlink(output)
      throw PdfFile.Invalid("The copy did not come out right, and was deleted; the original is untouched")
    }
  }

  // MARK: - digital

  struct Identity {
    let key: SecKey
    /// The signer's certificate first.
    let chain: [SecCertificate]
  }

  /// Long-term-validation material to embed as a PDF Document Security Store:
  /// the certificates of every chain (the signer's own, the CA, the TSA) and
  /// the CRLs covering them, as DER. With it the signature verifies offline
  /// after the short-lived signing cert expires (PAdES-LT).
  struct Dss {
    let certs: [[UInt8]]
    let crls: [[UInt8]]
  }

  /// An identity of the keychain: `label` is its persistent reference, in base64. Not on the main thread.
  static func fromKeychain(label: String) throws -> Identity {
    guard let ref = Data(base64Encoded: label) else { throw PdfFile.Invalid("No access to the key \"\(label)\"") }
    var item: CFTypeRef?
    let status = SecItemCopyMatching([kSecValuePersistentRef: ref, kSecReturnRef: true] as [CFString: Any] as CFDictionary, &item)
    guard status == errSecSuccess, let item, CFGetTypeID(item) == SecIdentityGetTypeID() else {
      throw PdfFile.Invalid("No access to the key \"\(label)\" (\(status))")
    }
    let (key, leaf) = try parts(item as! SecIdentity) // its type was checked just above
    // The issuers, as far as the keychain has them.
    var trust: SecTrust?
    var chain: [SecCertificate] = []
    if SecTrustCreateWithCertificates(leaf, SecPolicyCreateBasicX509(), &trust) == errSecSuccess, let trust {
      SecTrustSetNetworkFetchAllowed(trust, false)
      _ = SecTrustEvaluateWithError(trust, nil)
      chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate] ?? []
    }
    return Identity(key: key, chain: leafFirst(leaf, chain))
  }

  /// A PKCS #12 (.p12, .pfx) file: the first key in it.
  static func fromPkcs12(path: String, password: String) throws -> Identity {
    let data = try Data(contentsOf: URL(fileURLWithPath: path))
    var options: [CFString: Any] = [kSecImportExportPassphrase: password]
    #if os(macOS)
    // iOS never puts it in the keychain by itself; macOS (tests) would.
    if #available(macOS 15, *) { options[kSecImportToMemoryOnly] = true }
    #endif
    var items: CFArray?
    let status = SecPKCS12Import(data as CFData, options as CFDictionary, &items)
    if status == errSecAuthFailed || status == errSecPkcs12VerifyFailure { throw PdfFile.Invalid("Wrong password, or a damaged file") }
    guard status == errSecSuccess else {
      throw PdfFile.Invalid("Cannot read \(path): \(SecCopyErrorMessageString(status, nil) as String? ?? "error") (\(status))")
    }
    for item in items as? [[String: Any]] ?? [] {
      guard let any = item[kSecImportItemIdentity as String] as CFTypeRef?, CFGetTypeID(any) == SecIdentityGetTypeID() else { continue }
      let (key, leaf) = try parts(any as! SecIdentity) // its type was checked just above
      return Identity(key: key, chain: leafFirst(leaf, item[kSecImportItemCertChain as String] as? [SecCertificate] ?? []))
    }
    throw PdfFile.Invalid("No key in \(path)")
  }

  /// Certificates from PEM (the server-issued signing cert first, then the CA chain).
  static func parseChain(_ pem: [String]) throws -> [SecCertificate] {
    try pem.map { p in
      let body = p.replacingOccurrences(of: "-----BEGIN CERTIFICATE-----", with: "")
        .replacingOccurrences(of: "-----END CERTIFICATE-----", with: "")
        .components(separatedBy: .whitespacesAndNewlines).joined()
      guard let der = Data(base64Encoded: body), let cert = SecCertificateCreateWithData(nil, der as CFData) else {
        throw PdfFile.Invalid("A certificate in the chain could not be read")
      }
      return cert
    }
  }

  private static func parts(_ id: SecIdentity) throws -> (SecKey, SecCertificate) {
    var key: SecKey?
    var cert: SecCertificate?
    guard SecIdentityCopyPrivateKey(id, &key) == errSecSuccess, let key else { throw PdfFile.Invalid("No access to the private key") }
    guard SecIdentityCopyCertificate(id, &cert) == errSecSuccess, let cert else { throw PdfFile.Invalid("No certificate for the key") }
    return (key, cert)
  }

  private static func leafFirst(_ leaf: SecCertificate, _ chain: [SecCertificate]) -> [SecCertificate] {
    let der = SecCertificateCopyData(leaf) as Data
    return [leaf] + chain.filter { SecCertificateCopyData($0) as Data != der }
  }

  struct Options {
    var page: Int
    /// Where the stamp goes, normalized to the displayed page; nil for an invisible signature.
    var rect: CGRect?
    var reason = ""
    var location = ""
    var contact = ""
    /// The stamp's words: signedBy {name}, date {date}, reason {reason}, and dateFormat.
    var stamp: [String: String] = [:]
  }

  /// The stamp's words when the app gives none (Vietnamese, like the certificates it was made for).
  static let stampWords = ["signedBy": "Ký bởi: {name}", "date": "Ngày ký: {date}", "reason": "Lý do: {reason}", "dateFormat": "dd/MM/yyyy HH:mm"]

  private static let contentsBytes = 16384

  /// A timestamp was asked for but the TSA did not answer: the caller keeps the
  /// output it already has (a PAdES-LT document, say) instead of failing.
  struct NoTimestamp: Error {}

  /// Signs `input` into `output`. Returns the signer's name. `timestamp`, given
  /// the SHA-256 of the signature value, may return an RFC-3161 token to embed
  /// (PAdES-T); without one the signature is CAdES-BES. With `archival` and a
  /// working `timestamp`, a document timestamp is then appended in a second
  /// incremental update (PAdES-LTA); if the TSA does not answer, the PAdES-LT
  /// document is kept.
  static func signDigital(input: String, output: String, identity: Identity, options o: Options, dss: Dss? = nil, archival: Bool = false, password: String = "", timestamp: @escaping ([UInt8]) -> [UInt8]? = { _ in nil }, progress: (Float) -> Void) throws -> String {
    guard let signer = identity.chain.first else { throw PdfFile.Invalid("No certificate") }
    let subject = try PdfSignatures.names(signer)
    let name = subject["CN"] ?? subject["O"] ?? "?"
    let now = Date()
    let pdf = try PdfFile(path: input, password: password)
    if pdf.crypt?.canSign == false { throw PdfFile.Refused("The owner of this PDF does not allow adding signatures") }
    let up = try PdfUpdate(input, pdf)
    let pageRef = try pdf.pageRef(o.page)
    let page = try pdf.dict(pageRef.num)
    let rotate = try rotation(pdf, pageRef)
    let place = Place(box: try pageBox(pdf, pageRef), rotate: rotate)
    let sigNum = up.newNumber()
    let widgetNum = up.newNumber()

    // 1. The signature dictionary, with room for the CMS blob.
    let hole = PdfUpdate.placeholder
    var sig = Array("<</Type/Sig/Filter/Adobe.PPKLite/SubFilter/ETSI.CAdES.detached/ByteRange[0 \(hole) \(hole) \(hole)]/Contents<".utf8)
    sig += [UInt8](repeating: 0x30, count: contentsBytes * 2)
    sig += Array(">/M".utf8) + (try up.string(sigNum, PdfFile.Raw("(" + PdfSignatures.pdfDate(now) + ")")))
    sig += Array("/Name".utf8) + (try up.text(sigNum, name))
    if !o.reason.isEmpty { sig += Array("/Reason".utf8) + (try up.text(sigNum, o.reason)) }
    if !o.location.isEmpty { sig += Array("/Location".utf8) + (try up.text(sigNum, o.location)) }
    if !o.contact.isEmpty { sig += Array("/ContactInfo".utf8) + (try up.text(sigNum, o.contact)) }
    up.add(sigNum, 0, sig + Array(">>".utf8))

    // 2. The visible stamp: drawn by iOS (Vietnamese text included) and
    // embedded as an image in the widget's appearance.
    let rect = o.rect.map { place.rect($0) }
    var apNum = -1
    if let rect {
      apNum = up.newNumber()
      let imageNum = up.newNumber()
      let maskNum = up.newNumber()
      let w = rect.width
      let h = rect.height
      // As seen on the displayed (rotated) page.
      let sideways = rotate == 90 || rotate == 270
      let (dw, dh) = sideways ? (h, w) : (w, h)
      func pixels(_ v: Float, _ low: Float, _ high: Float) -> Int { Int(v.isFinite ? min(max(v * 3, low), high) : low) }
      let stamp = try drawStamp(name, subject["O"], subject["UID"], now, o.reason, stampWords.merging(o.stamp) { $1 }, pixels(dw, 60, 1800), pixels(dh, 30, 900))
      try addImage(up, stamp, imageNum, maskNum)
      // The appearance shows the page upright: undo the page rotation.
      let matrix: String
      switch rotate {
      case 90: matrix = "0 1 -1 0 \(n(w)) 0 cm "
      case 180: matrix = "-1 0 0 -1 \(n(w)) \(n(h)) cm "
      case 270: matrix = "0 -1 1 0 0 \(n(h)) cm "
      default: matrix = ""
      }
      try up.addStream(
        apNum, "/Type/XObject/Subtype/Form/BBox[0 0 \(n(w)) \(n(h))]/Resources<</XObject<</Im0 \(imageNum) 0 R>>>>",
        Array("q \(matrix)\(n(dw)) 0 0 \(n(dh)) 0 0 cm /Im0 Do Q".utf8))
    }

    // 3. The signature field, as a widget on the page.
    let r = rect ?? Box(left: 0, top: 0, right: 0, bottom: 0)
    var widget = Array("<</Type/Annot/Subtype/Widget/FT/Sig/F 132/T".utf8)
    widget += try up.text(widgetNum, "Signature\(Int64(now.timeIntervalSince1970 * 1000) % 100000)")
    widget += Array("/V \(sigNum) 0 R/P \(pageRef)/Rect[\(n(r.left)) \(n(r.top)) \(n(r.right)) \(n(r.bottom))]".utf8)
    if apNum > 0 { widget += Array("/AP<</N \(apNum) 0 R>>".utf8) }
    up.add(widgetNum, 0, widget + Array(">>".utf8))

    // 4. The page lists the widget among its annotations.
    let widgetRef = PdfFile.Ref(widgetNum, 0)
    if let annots = page["Annots"] as? PdfFile.Ref {
      guard let arr = try pdf.obj(annots.num) as? PdfFile.Arr else { throw PdfFile.Invalid("the annotations of the page are not a list") }
      arr.items.append(widgetRef)
      up.add(annots.num, pdf.genOf(annots.num), try pdf.serialize(annots.num, arr))
    } else {
      let arr = page["Annots"] as? PdfFile.Arr ?? PdfFile.Arr()
      arr.items.append(widgetRef)
      page["Annots"] = arr
      up.add(pageRef.num, pdf.genOf(pageRef.num), try pdf.serialize(pageRef.num, page))
    }

    // 5. The form lists the field, and says the document is signed.
    let root = try pdf.rootRef()
    let catalog = try pdf.dict(root.num)
    func addField(_ form: PdfFile.Dict) throws {
      form["SigFlags"] = PdfFile.Raw("3")
      switch form["Fields"] {
      case let f as PdfFile.Ref:
        guard let arr = try pdf.obj(f.num) as? PdfFile.Arr else { throw PdfFile.Invalid("the fields of the form are not a list") }
        arr.items.append(widgetRef)
        up.add(f.num, pdf.genOf(f.num), try pdf.serialize(f.num, arr))
      case let f as PdfFile.Arr: f.items.append(widgetRef)
      default: form["Fields"] = PdfFile.Arr([widgetRef])
      }
    }
    var catalogDirty = false
    if let form = catalog["AcroForm"] as? PdfFile.Ref {
      let d = try pdf.dict(form.num)
      try addField(d)
      up.add(form.num, pdf.genOf(form.num), try pdf.serialize(form.num, d))
    } else {
      let d = catalog["AcroForm"] as? PdfFile.Dict ?? PdfFile.Dict()
      try addField(d)
      catalog["AcroForm"] = d
      catalogDirty = true
    }

    // 6. Long-term validation (PAdES-LT): a Document Security Store holding the
    // certificates and CRLs the signature needs, so it verifies offline after
    // the short-lived signing cert expires. The DSS is part of this same
    // update, so the signature covers (and thus protects) it.
    if let dss, !dss.certs.isEmpty || !dss.crls.isEmpty {
      func streams(_ items: [[UInt8]]) throws -> [PdfFile.Ref] {
        try items.map { der in
          let num = up.newNumber()
          try up.addStream(num, "", der)
          return PdfFile.Ref(num, 0)
        }
      }
      let securityStore = PdfFile.Dict()
      let certRefs = try streams(dss.certs)
      if !certRefs.isEmpty { securityStore["Certs"] = PdfFile.Arr(certRefs) }
      let crlRefs = try streams(dss.crls)
      if !crlRefs.isEmpty { securityStore["CRLs"] = PdfFile.Arr(crlRefs) }
      catalog["DSS"] = securityStore
      catalogDirty = true
    }

    if catalogDirty { up.add(root.num, pdf.genOf(root.num), try pdf.serialize(root.num, catalog)) }
    let place16k = PdfUpdate.Hole(num: sigNum, contentsBytes: contentsBytes) { try Cms.sign($0, identity.key, identity.chain, timestamp) }
    // With archival, write the PAdES-LT revision to a side file, then append a
    // document timestamp over it into `output`. A TSA that will not answer
    // leaves the PAdES-LT revision as the final output.
    let work = archival ? output + ".lt" : output
    try up.write(work, hole: place16k, progress: progress)
    try check(input, work, 1)
    if archival {
      do {
        try addDocTimestamp(input: work, output: output, timestamp: timestamp, progress: { _ in })
        unlink(work)
      } catch is NoTimestamp {
        guard rename(work, output) == 0 else { unlink(work); throw PdfFile.Invalid("Could not finalize the signature") }
      } catch {
        unlink(work)
        throw error
      }
    }
    return name
  }

  /// Appends a document timestamp (PAdES-LTA): a `/DocTimeStamp` signature
  /// whose `/Contents` is an RFC-3161 token over the whole document so far (the
  /// signature and its DSS included), in its own incremental update. The token
  /// imprints the SHA-256 of the signed byte ranges, so a verifier anchors the
  /// signature in time. `timestamp` returning nil (TSA unreachable) throws
  /// NoTimestamp, so the caller can keep the un-timestamped document.
  ///
  /// `dss` carries fresh validation material to add in the same update, before
  /// the timestamp (so the timestamp covers it): archive-timestamp **renewal**
  /// passes the current CRL (proving the previous timestamp's TSA certificate
  /// was not revoked), which the new timestamp then protects. Existing DSS
  /// entries are kept; the fresh CRLs are appended, and certificates only when
  /// the document had none.
  static func addDocTimestamp(input: String, output: String, timestamp: @escaping ([UInt8]) -> [UInt8]?, dss: Dss? = nil, password: String = "", progress: (Float) -> Void) throws {
    let pdf = try PdfFile(path: input, password: password)
    if pdf.crypt?.canSign == false { throw PdfFile.Refused("The owner of this PDF does not allow adding signatures") }
    let up = try PdfUpdate(input, pdf)
    let pageRef = try pdf.pageRef(0)
    let page = try pdf.dict(pageRef.num)
    let sigNum = up.newNumber()
    let widgetNum = up.newNumber()

    // The DocTimeStamp dictionary, with room for the RFC-3161 token.
    let hole = PdfUpdate.placeholder
    var sig = Array("<</Type/DocTimeStamp/Filter/Adobe.PPKLite/SubFilter/ETSI.RFC3161/ByteRange[0 \(hole) \(hole) \(hole)]/Contents<".utf8)
    sig += [UInt8](repeating: 0x30, count: contentsBytes * 2)
    up.add(sigNum, 0, sig + Array(">>>".utf8))

    // An invisible signature field holds it (how a verifier finds a timestamp).
    var widget = Array("<</Type/Annot/Subtype/Widget/FT/Sig/F 132/T".utf8)
    widget += try up.text(widgetNum, "Timestamp\(Int64(Date().timeIntervalSince1970 * 1000) % 100000)")
    widget += Array("/V \(sigNum) 0 R/P \(pageRef)/Rect[0 0 0 0]".utf8)
    up.add(widgetNum, 0, widget + Array(">>".utf8))

    let widgetRef = PdfFile.Ref(widgetNum, 0)
    if let annots = page["Annots"] as? PdfFile.Ref {
      guard let arr = try pdf.obj(annots.num) as? PdfFile.Arr else { throw PdfFile.Invalid("the annotations of the page are not a list") }
      arr.items.append(widgetRef)
      up.add(annots.num, pdf.genOf(annots.num), try pdf.serialize(annots.num, arr))
    } else {
      let arr = page["Annots"] as? PdfFile.Arr ?? PdfFile.Arr()
      arr.items.append(widgetRef)
      page["Annots"] = arr
      up.add(pageRef.num, pdf.genOf(pageRef.num), try pdf.serialize(pageRef.num, page))
    }

    let root = try pdf.rootRef()
    let catalog = try pdf.dict(root.num)
    func addField(_ form: PdfFile.Dict) throws {
      form["SigFlags"] = PdfFile.Raw("3")
      switch form["Fields"] {
      case let f as PdfFile.Ref:
        guard let arr = try pdf.obj(f.num) as? PdfFile.Arr else { throw PdfFile.Invalid("the fields of the form are not a list") }
        arr.items.append(widgetRef)
        up.add(f.num, pdf.genOf(f.num), try pdf.serialize(f.num, arr))
      case let f as PdfFile.Arr: f.items.append(widgetRef)
      default: form["Fields"] = PdfFile.Arr([widgetRef])
      }
    }
    var catalogDirty = false
    if let form = catalog["AcroForm"] as? PdfFile.Ref {
      let d = try pdf.dict(form.num)
      try addField(d)
      up.add(form.num, pdf.genOf(form.num), try pdf.serialize(form.num, d))
    } else {
      let d = catalog["AcroForm"] as? PdfFile.Dict ?? PdfFile.Dict()
      try addField(d)
      catalog["AcroForm"] = d
      catalogDirty = true
    }

    // Fresh validation material (renewal): extend the Document Security Store,
    // keeping what is already there, so the previous timestamp's certificates
    // keep their revocation data under the new timestamp.
    if let dss, !dss.certs.isEmpty || !dss.crls.isEmpty {
      func streams(_ items: [[UInt8]]) throws -> [PdfFile.Value] {
        try items.map { der in
          let num = up.newNumber()
          try up.addStream(num, "", der)
          return PdfFile.Ref(num, 0)
        }
      }
      var certRefs: [PdfFile.Value] = []
      var crlRefs: [PdfFile.Value] = []
      if let existing = try pdf.resolve(catalog["DSS"]) as? PdfFile.Dict {
        certRefs = (try pdf.resolve(existing["Certs"]) as? PdfFile.Arr)?.items ?? []
        crlRefs = (try pdf.resolve(existing["CRLs"]) as? PdfFile.Arr)?.items ?? []
      }
      if certRefs.isEmpty { certRefs = try streams(dss.certs) } // seed only when none were embedded
      crlRefs += try streams(dss.crls)
      let store = PdfFile.Dict()
      if !certRefs.isEmpty { store["Certs"] = PdfFile.Arr(certRefs) }
      if !crlRefs.isEmpty { store["CRLs"] = PdfFile.Arr(crlRefs) }
      catalog["DSS"] = store
      catalogDirty = true
    }

    if catalogDirty { up.add(root.num, pdf.genOf(root.num), try pdf.serialize(root.num, catalog)) }

    // The /Contents is the bare RFC-3161 token over the byte-range digest.
    let fill = PdfUpdate.Hole(num: sigNum, contentsBytes: contentsBytes) { hash in
      guard let token = timestamp(hash) else { throw NoTimestamp() }
      return token
    }
    try up.write(output, hole: fill, progress: progress)
    try check(input, output, 1)
  }

  // MARK: - geometry

  /// A value of the page, or of the nearest ancestor that has it.
  private static func inherited(_ pdf: PdfFile, _ ref: PdfFile.Ref, _ key: String) throws -> PdfFile.Value? {
    var d = try pdf.obj(ref.num) as? PdfFile.Dict
    var depth = 0
    while let node = d, depth < 32 {
      depth += 1
      if let v = node[key] { return try pdf.resolve(v) }
      d = try (node["Parent"] as? PdfFile.Ref).flatMap { try pdf.obj($0.num) as? PdfFile.Dict }
    }
    return nil
  }

  private static func rotation(_ pdf: PdfFile, _ ref: PdfFile.Ref) throws -> Int {
    (try inherited(pdf, ref, "Rotate")?.int).map { (($0 % 360) + 360) % 360 } ?? 0
  }

  /// In PDF user space: y goes up, a box's top is its lower edge.
  private struct Box {
    var left: Float
    var top: Float
    var right: Float
    var bottom: Float
    var width: Float { right - left }
    var height: Float { bottom - top }
  }

  /// What is displayed of the page: its crop box within its media box.
  private static func pageBox(_ pdf: PdfFile, _ ref: PdfFile.Ref) throws -> Box {
    func box(_ key: String) throws -> Box? {
      guard let items = (try inherited(pdf, ref, key) as? PdfFile.Arr)?.items, items.count >= 4 else { return nil }
      var v: [Float] = []
      for i in items {
        guard let f = (try pdf.resolve(i)?.text).flatMap({ Float($0) }), f.isFinite else { return nil }
        v.append(f)
      }
      let b = Box(left: min(v[0], v[2]), top: min(v[1], v[3]), right: max(v[0], v[2]), bottom: max(v[1], v[3]))
      return b.width > 0 && b.height > 0 ? b : nil
    }
    let media = try box("MediaBox") ?? Box(left: 0, top: 0, right: 612, bottom: 792)
    guard let crop = try box("CropBox") else { return media }
    guard crop.left < media.right, media.left < crop.right, crop.top < media.bottom, media.top < crop.bottom else { return media }
    return Box(left: max(crop.left, media.left), top: max(crop.top, media.top), right: min(crop.right, media.right), bottom: min(crop.bottom, media.bottom))
  }

  /// From the displayed page (0..1 from its top left) to PDF user space.
  private struct Place {
    let box: Box
    let rotate: Int
    var displayedWidth: Float { rotate == 90 || rotate == 270 ? box.height : box.width }
    func map(_ x: Float, _ y: Float) -> (x: Float, y: Float) {
      let w = box.width
      let h = box.height
      switch rotate {
      case 90: return (box.left + y * w, box.top + x * h)
      case 180: return (box.right - x * w, box.top + y * h)
      case 270: return (box.right - y * w, box.bottom - x * h)
      default: return (box.left + x * w, box.bottom - y * h)
      }
    }
    func rect(_ n: CGRect) -> Box {
      let a = map(Float(n.minX), Float(n.minY))
      let b = map(Float(n.maxX), Float(n.maxY))
      return Box(left: min(a.x, b.x), top: min(a.y, b.y), right: max(a.x, b.x), bottom: max(a.y, b.y))
    }
  }

  // MARK: - stamp

  private struct Pixels {
    let width: Int
    let height: Int
    /// RGBA, premultiplied.
    let rgba: [UInt8]
  }

  /// Core Graphics and Core Text only: no main thread needed.
  private static func drawStamp(_ name: String, _ org: String?, _ uid: String?, _ at: Date, _ reason: String, _ words: [String: String], _ w: Int, _ h: Int) throws -> Pixels {
    var pixels = [UInt8](repeating: 0, count: w * h * 4)
    let drawn = pixels.withUnsafeMutableBytes { mem -> Bool in
      guard let space = CGColorSpace(name: CGColorSpace.sRGB),
            let c = CGContext(data: mem.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
            let red = CGColor(colorSpace: space, components: [200 / 255, 30 / 255, 30 / 255, 1])
      else { return false }
      let W = CGFloat(w), H = CGFloat(h)
      let stroke = H / 40 + 1
      let frame = CGRect(x: 0, y: 0, width: W, height: H).insetBy(dx: stroke, dy: stroke)
      let radius = min(H / 14, frame.width / 2, frame.height / 2)
      c.setStrokeColor(red)
      c.setLineWidth(stroke)
      c.addPath(CGPath(roundedRect: frame, cornerWidth: radius, cornerHeight: radius, transform: nil))
      c.strokePath()
      var lines = [words["signedBy", default: ""].replacingOccurrences(of: "{name}", with: name)]
      if let org, org != name { lines.append(org) }
      if let uid { lines.append(uid) }
      lines.append(words["date", default: ""].replacingOccurrences(of: "{date}", with: PdfSignatures.formatter(words["dateFormat", default: "dd/MM/yyyy HH:mm"]).string(from: at)))
      if !reason.isEmpty { lines.append(words["reason", default: ""].replacingOccurrences(of: "{reason}", with: reason)) }
      func line(_ s: String, _ size: CGFloat) -> CTLine {
        let font = CTFontCreateUIFontForLanguage(.emphasizedSystem, size, nil) ?? CTFontCreateWithName("Helvetica-Bold" as CFString, size, nil)
        let attributes = [kCTFontAttributeName: font, kCTForegroundColorAttributeName: red] as [CFString: Any]
        return CTLineCreateWithAttributedString(CFAttributedStringCreate(nil, s as CFString, attributes as CFDictionary))
      }
      // The largest size that fits every line.
      let count = CGFloat(lines.count)
      var size = H / (count * 1.35 + 0.6)
      let widest = lines.map { CGFloat(CTLineGetTypographicBounds(line($0, size), nil, nil, nil)) }.max() ?? 0
      if widest > W * 0.92 { size *= W * 0.92 / widest }
      var y = (H - count * size * 1.35) / 2 + size
      for l in lines {
        c.textPosition = CGPoint(x: W * 0.05, y: H - y)
        CTLineDraw(line(l, size), c)
        y += size * 1.35
      }
      return true
    }
    guard drawn else { throw PdfFile.Invalid("Could not draw the stamp") }
    return Pixels(width: w, height: h, rgba: pixels)
  }

  /// An image: RGB, and alpha as a soft mask, deflated.
  private static func addImage(_ up: PdfUpdate, _ image: Pixels, _ imageNum: Int, _ maskNum: Int) throws {
    let count = image.width * image.height
    var rgb = [UInt8](repeating: 0, count: count * 3)
    var alpha = [UInt8](repeating: 0, count: count)
    for i in 0..<count {
      let a = Int(image.rgba[i * 4 + 3])
      alpha[i] = UInt8(a)
      if a == 0 { continue }
      // Un-premultiplied: the color as is.
      for k in 0..<3 { rgb[i * 3 + k] = UInt8(min(255, (Int(image.rgba[i * 4 + k]) * 255 + a / 2) / a)) }
    }
    func deflate(_ b: [UInt8]) throws -> [UInt8] {
      var size = compressBound(uLong(b.count))
      var out = [UInt8](repeating: 0, count: Int(size))
      guard compress2(&out, &size, b, uLong(b.count), Z_BEST_COMPRESSION) == Z_OK else { throw PdfFile.Invalid("zlib") }
      return Array(out[0..<Int(size)])
    }
    let common = "/Type/XObject/Subtype/Image/Width \(image.width)/Height \(image.height)/BitsPerComponent 8/Filter/FlateDecode"
    try up.addStream(imageNum, "\(common)/ColorSpace/DeviceRGB/SMask \(maskNum) 0 R", try deflate(rgb))
    try up.addStream(maskNum, "\(common)/ColorSpace/DeviceGray", try deflate(alpha))
  }

  // MARK: - CMS

  /// CMS SignedData for PAdES (CAdES-BES, or -T with a timestamp): what goes into /Contents.
  private enum Cms {
    /// id-aa-timeStampToken: the RFC-3161 token, as an unsigned attribute (PAdES-T).
    static let timestampToken = "1.2.840.113549.1.9.16.2.14"

    static func sign(_ documentHash: [UInt8], _ key: SecKey, _ chain: [SecCertificate], _ timestamp: ([UInt8]) -> [UInt8]? = { _ in nil }) throws -> [UInt8] {
      let ders = chain.map { [UInt8](SecCertificateCopyData($0) as Data) }
      guard let first = ders.first else { throw PdfFile.Invalid("No certificate") }
      let signer = try PdfSignatures.Cert(first)
      let digestAlg = Der.seq(Der.oid("2.16.840.1.101.3.4.2.1"))
      // Signed as a SET, embedded as [0] IMPLICIT.
      let attrsSet = Der.set(
        // contentType: data
        Der.seq(Der.oid("1.2.840.113549.1.9.3"), Der.set(Der.oid("1.2.840.113549.1.7.1"))),
        // messageDigest: the hash of the signed byte ranges
        Der.seq(Der.oid("1.2.840.113549.1.9.4"), Der.set(Der.octets(documentHash))),
        // signingCertificateV2: binds the signer's certificate (required by CAdES)
        Der.seq(
          Der.oid("1.2.840.113549.1.9.16.2.47"),
          Der.set(Der.seq(Der.seq(Der.seq(
            Der.octets(Array(SHA256.hash(data: first))),
            Der.seq(Der.seq(Der.explicit(4, signer.issuer.raw)), Der.integer(signer.serial))))))))
      var error: Unmanaged<CFError>?
      let algorithm: SecKeyAlgorithm = signer.isEc ? .ecdsaSignatureMessageX962SHA256 : .rsaSignatureMessagePKCS1v15SHA256
      guard let signature = SecKeyCreateSignature(key, algorithm, Data(attrsSet) as CFData, &error) as Data? else {
        throw (error?.takeRetainedValue() as Error?) ?? PdfFile.Invalid("The key could not sign")
      }
      let sigAlg = signer.isEc ? Der.seq(Der.oid("1.2.840.10045.4.3.2")) : Der.seq(Der.oid("1.2.840.113549.1.1.11"), Der.nul())
      var signedAttrs = attrsSet
      signedAttrs[0] = 0xA0
      // A trusted timestamp over the signature value, when the TSA answers: the
      // signature then verifies even after its short-lived certificate expires.
      var parts: [[UInt8]] = [
        Der.integer([1]),
        Der.seq(signer.issuer.raw, Der.integer(signer.serial)),
        digestAlg,
        signedAttrs,
        sigAlg,
        Der.octets([UInt8](signature)),
      ]
      if let token = timestamp([UInt8](SHA256.hash(data: signature))) {
        parts.append(Der.implicitSet(1, [Der.seq(Der.oid(timestampToken), Der.set(token))]))
      }
      let signerInfo = Der.tlv(Der.sequence, Array(parts.joined()))
      let signedData = Der.seq(
        Der.integer([1]),
        Der.set(digestAlg),
        Der.seq(Der.oid("1.2.840.113549.1.7.1")),
        Der.implicitSet(0, ders),
        Der.set(signerInfo))
      return Der.seq(Der.oid("1.2.840.113549.1.7.2"), Der.explicit(0, signedData))
    }
  }
}
