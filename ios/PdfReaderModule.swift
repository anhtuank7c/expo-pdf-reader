import EventKit
import EventKitUI
import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

private func coded(_ code: String, _ message: String) -> Exception { Exception(name: code, description: message, code: code) }

private struct SyncAdapter: SyncClient {
  let c: SecureClient
  var serverUrl: String { c.server }
  var userKey: String { c.userHash }
  func request(_ method: String, _ path: String, json: [String: Any]?) throws -> (status: Int, body: Data) {
    let r: SecureClient.Response = try c.request(method, path, json: json, signed: false)
    return (r.status, r.body)
  }
}

public class PdfReaderModule: Module {
  private let heavyQueue = DispatchQueue(label: "pdf-files", qos: .userInitiated)
  private let netQueue = DispatchQueue(label: "pdf-net", qos: .userInitiated, attributes: .concurrent)
  private var historyToken: UUID?
  private var editor: CalendarDelegate?
  private var store: AnnotationStore { AnnotationStore.shared }

  /// Blocking work off the queue every module's async functions share.
  private func run(_ q: DispatchQueue, _ p: Promise, _ code: String = "ERR_PDF", _ work: @escaping () throws -> Any?) {
    q.async {
      do { p.resolve(try work()) } catch let e as Exception { p.reject(e) } catch { p.reject(code, error.localizedDescription) }
    }
  }
  private func client() throws -> SecureClient {
    guard let c = SecureClient.shared.get else { throw PdfError("Call secureLogin first") }
    return c
  }
  private static func settle(_ p: Promise, _ code: String) -> (Any?, Error?) -> Void {
    { v, e in if let e = e { p.reject(code, e.localizedDescription) } else { p.resolve(v) } }
  }
  /// Keeps an Exception's own code (invalid-argument, not-permitted, not-supported) instead of a generic one.
  private static func settleErr(_ p: Promise) -> (Any?, Error?) -> Void {
    { v, e in if let e = e { p.reject(e) } else { p.resolve(v) } }
  }

  public func definition() -> ModuleDefinition {
    Name("ExpoPdfReader")
    Events("onHistoryChange", "onFileProgress", "onCacheProgress")
    OnStartObserving("onHistoryChange") {
      guard self.historyToken == nil else { return }
      self.historyToken = self.store.history.addListener { [weak self] doc in self?.sendEvent("onHistoryChange", AnnotationStore.shared.history.state(doc)) }
    }
    OnStopObserving("onHistoryChange") {
      if let t = self.historyToken { self.store.history.removeListener(t) }
      self.historyToken = nil
    }

    AsyncFunction("historyState") { (doc: String) -> [String: Any] in self.store.history.state(doc) }
    AsyncFunction("undo") { (doc: String, p: Promise) in self.run(self.heavyQueue, p) { try self.store.history.undo(doc) } }
    AsyncFunction("redo") { (doc: String, p: Promise) in self.run(self.heavyQueue, p) { try self.store.history.redo(doc) } }
    AsyncFunction("markSent") { (path: String) -> Bool in try self.store.history.markSent(plainPath(path)) }
    AsyncFunction("revertFile") { (path: String, p: Promise) in self.run(self.heavyQueue, p) { try self.store.history.revertFile(plainPath(path)) } }
    AsyncFunction("benchmark") { (source: String, options: [String: Any], p: Promise) in self.run(self.heavyQueue, p) { try Self.benchmark(source, options, nil) } }

    // --- secure server
    AsyncFunction("secureLogin") { (server: String, email: String, password: String, options: [String: Any]?, p: Promise) in
      self.run(self.netQueue, p) {
        let c = try SecureClient(server: server, pins: Set(options?["pins"] as? [String] ?? []), licenseKey: options?["licenseKey"] as? String)
        try c.login(email, password)
        SecureClient.shared.set(c)
        return ["deviceId": c.deviceId ?? "", "offline": c.offline]
      }
    }
    AsyncFunction("secureBooks") { (p: Promise) in
      self.run(self.netQueue, p) {
        let list = try self.client().books()
        Covers.keepOnly(list.compactMap { $0["id"] as? String })
        return list.map { b in b.filter { ["id", "title", "fileSize", "chunkCount"].contains($0.key) } }
      }
    }
    AsyncFunction("secureSubscription") { (p: Promise) in
      self.run(self.netQueue, p) {
        let s = try self.client().subscription()
        let f = s["features"] as? [String: Any] ?? [:]
        return [
          "tier": s["tier"] as? String ?? "free",
          "features": ["drm": (f["drm"] as? Bool) ?? false, "signing": (f["signing"] as? Bool) ?? false],
          "expiresAt": (s["expiresAt"] as? NSNumber)?.int64Value ?? 0,
          "subscriptionEndsAt": (s["subscriptionEndsAt"] as? NSNumber)?.int64Value ?? 0,
        ]
      }
    }

    AsyncFunction("secureBenchmark") { (book: String, options: [String: Any], p: Promise) in
      self.run(self.heavyQueue, p) {
        let c = try self.client()
        var t = CACurrentMediaTime()
        func ms() -> Double { defer { t = CACurrentMediaTime() }; return (CACurrentMediaTime() - t) * 1000 }
        let l = try c.license(book)
        let licenseMs = ms()
        let s = try SealedRangeSource(c, l)
        let unwrapMs = ms()
        let r = try Self.benchmark("secure:\(book)", options, s)
        return r.merging(["licenseMs": licenseMs, "unwrapMs": unwrapMs, "licenseExpiresAt": l["expiresAt"] ?? 0, "cachedChunksAtOpen": s.cachedChunksAtOpen, "chunksFromNetwork": s.networkChunks, "chunksFromDisk": s.diskChunks]) { $1 }
      }
    }
    Function("secureClearCache") { SealedRangeSource.clearCache() }

    // --- annotations
    // light: handwriting without its strokes (signatures keep theirs), for lists.
    AsyncFunction("annotationsList") { (doc: String, light: Bool?) -> [[String: Any]] in
      let strokes: Bool = light != true
      return self.store.list(doc).map { (a: AnnotationStore.Annotation) -> [String: Any] in AnnotationStore.toMap(a, strokes: strokes) }
    }
    AsyncFunction("annotationsPut") { (a: [String: Any]) -> [String: Any] in AnnotationStore.toMap(try self.store.put(try AnnotationStore.fromMap(a))) }
    AsyncFunction("annotationsDeleted") { (doc: String, light: Bool?) -> [[String: Any]] in
      let strokes: Bool = light != true
      let gone = self.store.list(doc, includeDeleted: true).filter(\.deleted).sorted { $0.updatedAt > $1.updatedAt }
      return gone.map { (a: AnnotationStore.Annotation) -> [String: Any] in AnnotationStore.toMap(a, strokes: strokes) }
    }
    AsyncFunction("annotationsRestore") { (id: String) -> [String: Any]? in
      guard var a = self.store.get(id), a.deleted else { return nil }
      a.deleted = false
      return AnnotationStore.toMap(try self.store.put(a))
    }
    AsyncFunction("annotationsDelete") { (id: String) in try self.store.delete(id) }
    AsyncFunction("annotationsDeleteAll") { (doc: String, ids: [String]) in try self.store.history.group(doc) { for i in ids { try self.store.delete(i) } } }
    Function("detectText") { (text: String) -> [[String: Any]] in TextPatterns.find(text).map { ["kind": $0.kind, "value": $0.value, "start": $0.start, "end": $0.end] } }
    AsyncFunction("toggleBookmark") { (doc: String, page: Int, title: String?) -> Bool in
      if let b = self.store.bookmark(doc, page) { try self.store.delete(b.id); return false }
      try self.store.put(AnnotationStore.Annotation(id: "", doc: doc, page: page, kind: "bookmark", color: 0xFFE5_3935, note: title ?? ""))
      return true
    }
    AsyncFunction("readingProgress") { (doc: String) -> [String: Any]? in
      self.store.progress(doc).map { ["page": $0.page, "pageCount": $0.pageCount, "readPages": $0.read.cardinality, "updatedAt": Double($0.updatedAt)] }
    }
    AsyncFunction("documentCover") { (source: [String: Any], p: Promise) in self.run(Covers.io, p, "ERR_COVER") { try Covers.info(source) } }

    // Offline cache of whole remote PDFs (PdfCache in src/index.ts).
    AsyncFunction("cacheDownload") { (source: [String: Any], id: String, p: Promise) in
      self.run(self.netQueue, p, "ERR_CACHE") {
        guard let url = source["uri"] as? String, url.hasPrefix("http") else { throw PdfError("cache source needs an http(s) uri") }
        let headers = (source["headers"] as? [String: String]) ?? [:]
        let cache = (source["cache"] as? String).flatMap { $0 == "session" || $0 == "persistent" ? $0 : nil } ?? "persistent"
        let maxAge = (source["maxAgeMs"] as? NSNumber)?.doubleValue
        return try PdfCache.shared.download(url: url, headers: headers, cache: cache, maxAgeMs: maxAge, cacheKey: source["cacheKey"] as? String, id: id) { loaded, total in
          self.sendEvent("onCacheProgress", ["id": id, "loaded": loaded, "total": max(total, 0)])
        }
      }
    }
    Function("cacheCancel") { (id: String) in PdfCache.shared.cancel(id) }
    AsyncFunction("cacheEvict") { (source: [String: Any]) in
      guard let url = source["uri"] as? String else { throw PdfError("cache source needs a uri") }
      PdfCache.shared.evict(url: url, headers: (source["headers"] as? [String: String]) ?? [:], cacheKey: source["cacheKey"] as? String)
    }
    Function("cacheClear") { PdfCache.shared.clear() }
    AsyncFunction("annotationsSync") { (p: Promise) in self.run(self.netQueue, p) { try AnnotationSync.sync(client: SyncAdapter(c: try self.client()), store: self.store) } }
    AsyncFunction("annotationsExport") { () -> [String: Any] in
      let d = self.store.dirty()
      return ["annotations": d.annotations.map { AnnotationStore.toMap($0) }, "progress": d.progress.map(AnnotationStore.progressToJson)]
    }
    AsyncFunction("annotationsMarkExported") { (ids: [String]) in
      let d = self.store.dirty(), s = Set(ids)
      try self.store.markSent(d.annotations.filter { s.contains($0.id) }, d.progress.filter { s.contains("progress:" + $0.doc) })
    }
    AsyncFunction("annotationsImport") { (items: [[String: Any]]) -> Int in try self.store.applyRemote(try items.map { try AnnotationStore.fromMap($0) }, []) }

    // --- signatures kept on the phone
    AsyncFunction("signaturesList") { () -> [[String: Any]] in try SignatureStore().list() }
    AsyncFunction("signaturesSave") { (s: [String: Any]) -> [String: Any] in try SignatureStore().save(s) }
    AsyncFunction("signaturesRemove") { (id: String) in try SignatureStore().remove(id) }
    AsyncFunction("fileOrigin") { (path: String) -> [[String: Any]] in
      var out: [[String: Any]] = []
      var p = plainPath(path)
      while out.count < 20, let o = self.store.origin(p), let input = o["input"] as? String {
        let action = o["action"] as? String ?? ""
        let page = AnnotationStore.int(o["page"]) ?? -1
        out.append(["path": p, "action": action, "input": input, "inputExists": FileManager.default.fileExists(atPath: input), "sent": AnnotationStore.bool(o["sent"]), "signer": o["signer"] as? String ?? "",
                    "at": AnnotationStore.number(o["at"]) ?? 0, "pages": action == "sign" ? (page >= 0 ? [page] : []) : self.store.originItems(o).map(\.page)])
        p = input
      }
      return out
    }

    // --- links
    Function("analyzeLink") { (url: String, shown: String?) -> [String: Any] in LinkSafety.toMap(LinkSafety.analyze(url, shown)) }
    AsyncFunction("checkLink") { (url: String, p: Promise) in
      self.run(self.netQueue, p) {
        guard let c = SecureClient.shared.get else { return ["verdict": "unknown", "source": "offline"] }
        do {
          let r: SecureClient.Response = try c.request("POST", "/v1/links/check", json: ["url": LinkSafety.normalize(url)], signed: false)
          return r.status == 200 ? r.json : ["verdict": "unknown", "source": "error", "status": r.status]
        } catch is URLError { return ["verdict": "unknown", "source": "offline"] }
      }
    }
    AsyncFunction("openTarget") { (kind: String, value: String, force: Bool?, p: Promise) in
      func open(_ s: String) {
        guard let u = URL(string: s) else { return p.reject("ERR_UNSAFE_LINK", "Not a link") }
        UIApplication.shared.open(u) { $0 ? p.resolve(nil) : p.reject("ERR_NO_APP", "No app on this phone can open it") }
      }
      switch kind {
      case "uri", "email":
        let url = kind == "email" && !value.lowercased().hasPrefix("mailto:") ? "mailto:\(value)" : LinkSafety.normalize(value)
        let v = LinkSafety.analyze(url)
        // What will really be opened, as iOS reads it, must be what was checked.
        guard ["http", "https", "mailto", "tel"].contains(v.scheme), URL(string: url)?.scheme?.lowercased() == v.scheme else { return p.reject("ERR_UNSAFE_LINK", "“\(v.scheme):” links are never opened") }
        if v.level == "danger", force != true { return p.reject("ERR_UNSAFE_LINK", v.reasons.map(\.text).joined(separator: "; ")) }
        open(LinkSafety.forOpening(url))
      case "phone": open("tel:" + value.filter { $0.isASCII && $0.isNumber || $0 == "+" })
      case "address": open("https://maps.apple.com/?q=" + (value.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""))
      case "date":
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        guard let day = f.date(from: value) else { return p.reject("ERR_TARGET", "Not a date: \(value)") }
        guard let top = self.appContext?.utilities?.currentViewController() else { return p.reject("ERR_TARGET", "No screen") }
        let c = EKEventEditViewController()
        let s = EKEventStore()
        let e = EKEvent(eventStore: s)
        e.startDate = day
        e.endDate = day
        e.isAllDay = true
        c.eventStore = s
        c.event = e
        let d = CalendarDelegate { self.editor = nil }
        self.editor = d
        c.editViewDelegate = d
        top.present(c, animated: true) { p.resolve(nil) }
      default: p.reject("ERR_TARGET", "Cannot open a \(kind)")
      }
    }.runOnQueue(.main)
    AsyncFunction("aiAsk") { (body: [String: Any], p: Promise) in
      self.run(self.netQueue, p) {
        guard let c = SecureClient.shared.get else { throw coded("ERR_NOT_SIGNED_IN", "Not signed in to the server (it may have been off when the app started)") }
        let r: SecureClient.Response
        do { r = try c.request("POST", "/v1/ai/ask", json: body.filter { !($0.value is NSNull) }, signed: false) } catch is URLError { throw coded("ERR_OFFLINE", "Cannot reach the server: it may be off, or this phone is offline") }
        if r.status != 200 { throw coded("ERR_AI_\(r.status)", r.json["message"] as? String ?? r.json["error"] as? String ?? "AI request failed (HTTP \(r.status))") }
        return r.json
      }
    }

    // --- the app around the reader
    AsyncFunction("setImmersive") { (_: Bool) in }  // src/index.ts hides the status bar
    Function("systemInsets") { () -> [String: Double] in
      let get = { () -> [String: Double] in
        let i = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.safeAreaInsets ?? .zero
        return ["top": Double(i.top), "bottom": Double(i.bottom)]
      }
      return Thread.isMainThread ? get() : DispatchQueue.main.sync(execute: get)
    }
    Function("systemNightMode") { () -> String in
      let get = { UIScreen.main.traitCollection.userInterfaceStyle == .dark ? "dark" : "light" }
      return Thread.isMainThread ? get() : DispatchQueue.main.sync(execute: get)
    }
    AsyncFunction("setNavigationBar") { (_: String, _: Bool) in }  // iOS has none
    Function("getPreferences") { () -> String? in UserDefaults.standard.string(forKey: "expo-pdf-reader.preferences") }
    Function("setPreferences") { (json: String) in UserDefaults.standard.set(json, forKey: "expo-pdf-reader.preferences") }
    // On this device only: not handed to the user's other devices (Universal Clipboard).
    Function("copyText") { (text: String) in UIPasteboard.general.setItems([[UTType.plainText.identifier: text]], options: [.localOnly: true]) }
    AsyncFunction("localPdfs") { () -> [[String: Any]] in
      let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
      let own = docs.appendingPathComponent("documents")
      try? FileManager.default.createDirectory(at: own, withIntermediateDirectories: true)
      return [docs, own].flatMap { d in (try? FileManager.default.contentsOfDirectory(at: d, includingPropertiesForKeys: [.isRegularFileKey])) ?? [] }
        .filter { $0.pathExtension.lowercased() == "pdf" }
        .compactMap { u -> (Double, [String: Any])? in
          guard let a = try? FileManager.default.attributesOfItem(atPath: u.path), a[.type] as? FileAttributeType == .typeRegular else { return nil }
          let t = (((a[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0) * 1000).rounded()
          return (t, ["path": u.path, "name": u.lastPathComponent, "bytes": (a[.size] as? NSNumber)?.doubleValue ?? 0, "modifiedAt": t])
        }.sorted { $0.0 > $1.0 }.map { $0.1 }
    }

    // --- signing
    /// Only certificates in this app's Keychain: iOS keeps those of the system to itself.
    AsyncFunction("chooseCertificate") { (p: Promise) in
      var out: CFTypeRef?
      let q: [String: Any] = [kSecClass as String: kSecClassIdentity, kSecReturnRef as String: true, kSecReturnPersistentRef as String: true, kSecMatchLimit as String: kSecMatchLimitAll]
      guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let list = out as? [[String: Any]], !list.isEmpty, let top = self.appContext?.utilities?.currentViewController() else { return p.resolve(nil) }
      let a = UIAlertController(title: "Sign with", message: nil, preferredStyle: .alert)
      for i in list {
        guard let ref = i[kSecValuePersistentRef as String] as? Data, let v = i[kSecValueRef as String], CFGetTypeID(v as CFTypeRef) == SecIdentityGetTypeID() else { continue }
        var c: SecCertificate?
        SecIdentityCopyCertificate(v as! SecIdentity, &c)
        a.addAction(UIAlertAction(title: c.flatMap { SecCertificateCopySubjectSummary($0) as String? } ?? "Certificate", style: .default) { _ in p.resolve(ref.base64EncodedString()) })
      }
      a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in p.resolve(nil) })
      top.present(a, animated: true)
    }.runOnQueue(.main)
    AsyncFunction("writeInkToPdf") { (input: String, output: String, doc: String, ids: [String]?, options: [String: Any]?, p: Promise) in
      self.run(self.heavyQueue, p, "ERR_FILE") {
        let i = plainPath(input), o = plainPath(output)
        try requireNewFile(i, o)
        let inks = self.store.list(doc).filter { a in a.kind == "ink" && (ids.map { $0.contains(a.id) } ?? true) }
        guard !inks.isEmpty else { throw PdfError("Nothing written by hand on this document") }
        try PdfSigner.burnInk(input: i, output: o, inks: inks.map { PdfSigner.Ink(page: $0.page, color: $0.color, width: $0.inkWidth, strokes: $0.strokes) }, password: options?["documentPassword"] as? String ?? "", progress: self.progress(output))
        try self.store.setOrigin(o, action: "handwriting", input: i, items: inks)
        for var a in inks { a.deleted = true; try self.store.put(a, record: false) }
        self.store.history.pushFile(doc, AnnotationHistory.FileStep(action: "handwriting", input: i, output: o, restore: inks))
        return ["path": output, "strokes": inks.reduce(0) { $0 + $1.strokes.count }]
      }
    }
    AsyncFunction("signPdf") { (input: String, output: String, options: [String: Any], p: Promise) in
      self.run(self.heavyQueue, p, "ERR_FILE") {
        let i = plainPath(input), o = plainPath(output)
        try requireNewFile(i, o)
        let identity: PdfSigner.Identity
        var timestamp: ([UInt8]) -> [UInt8]? = { _ in nil }
        var dss: PdfSigner.Dss?
        if options["trusted"] as? Bool == true {
          // Trusted signing: the device key is certified on demand by the
          // server's CA (the `signing` feature), and the signature is
          // timestamped so it outlasts that short-lived cert.
          guard let c = SecureClient.shared.get else { throw PdfError("Call secureLogin first") }
          let issued = try c.signingCertificate(try DocSigner.csrPem())
          var chain: [String] = []
          if let cert = issued["certificate"] as? String { chain.append(cert) }
          if let rest = issued["chain"] as? [String] { chain.append(contentsOf: rest) }
          identity = try DocSigner.identity(chain)
          timestamp = { hash in (try? c.timestamp(Data(hash))).flatMap { $0 }.flatMap { Data(base64Encoded: $0) }.map { [UInt8]($0) } }
          // Long-term validation (PAdES-LT): embed the signer's own chain plus
          // the server bundle (CA + TSA leaf, and the CRL), deduped, as a DSS.
          if let (vCerts, vCrls) = try c.validationMaterial() {
            var seen = Set<[UInt8]>()
            let own = identity.chain.map { [UInt8](SecCertificateCopyData($0) as Data) }
            let certs = (own + vCerts).filter { seen.insert($0).inserted }
            dss = PdfSigner.Dss(certs: certs, crls: vCrls)
          }
        } else if let a = options["alias"] as? String { identity = try PdfSigner.fromKeychain(label: a) } else if let k = options["pkcs12"] as? String {
          identity = try PdfSigner.fromPkcs12(path: plainPath(k), password: options["password"] as? String ?? "")
        } else { throw PdfError("Pass a certificate: trusted (the subscription CA), alias (chooseCertificate) or pkcs12 + password") }
        let r = (options["rect"] as? [Any])?.compactMap { AnnotationStore.number($0) } ?? []
        let page = AnnotationStore.int(options["page"]) ?? 0
        let rect = r.count == 4 ? CGRect(x: r[0], y: r[1], width: r[2] - r[0], height: r[3] - r[1]) : nil
        let name = try PdfSigner.signDigital(input: i, output: o, identity: identity, options: PdfSigner.Options(page: page, rect: rect, reason: options["reason"] as? String ?? "", location: options["location"] as? String ?? "", contact: options["contact"] as? String ?? "", stamp: (options["stampLabels"] as? [String: Any] ?? [:]).compactMapValues { $0 as? String }), dss: dss, archival: options["trusted"] as? Bool == true, password: options["documentPassword"] as? String ?? "", timestamp: timestamp, progress: self.progress(output))
        try self.store.setOrigin(o, action: "sign", input: i, items: [], signer: name, page: page)
        if let doc = options["doc"] as? String { self.store.history.pushFile(doc, AnnotationHistory.FileStep(action: "sign", input: i, output: o, restore: [])) }
        return ["path": output, "signer": name]
      }
    }
    AsyncFunction("extendSignature") { (input: String, output: String, options: [String: Any]?, p: Promise) in
      self.run(self.heavyQueue, p, "ERR_FILE") {
        // Archive-timestamp renewal (PAdES-LTA): append a fresh DSS (the current
        // CRL) and a new document timestamp over the whole document, so an
        // already-signed file stays verifiable as its earlier timestamp's
        // certificate ages. Uses the subscription TSA — needs secureLogin and
        // the `signing` feature, like trusted signing.
        let i = plainPath(input), o = plainPath(output)
        try requireNewFile(i, o)
        guard let c = SecureClient.shared.get else { throw PdfError("Call secureLogin first") }
        let timestamp: ([UInt8]) -> [UInt8]? = { hash in (try? c.timestamp(Data(hash))).flatMap { $0 }.flatMap { Data(base64Encoded: $0) }.map { [UInt8]($0) } }
        var dss: PdfSigner.Dss?
        if let (vCerts, vCrls) = try c.validationMaterial() { dss = PdfSigner.Dss(certs: vCerts, crls: vCrls) }
        do {
          try PdfSigner.addDocTimestamp(input: i, output: o, timestamp: timestamp, dss: dss, password: options?["documentPassword"] as? String ?? "", progress: self.progress(output))
        } catch is PdfSigner.NoTimestamp {
          throw PdfError("The timestamp service did not answer — a signing subscription is required to extend a signature")
        }
        try self.store.setOrigin(o, action: "extend", input: i, items: [])
        return ["path": output]
      }
    }
    AsyncFunction("mergePdfs") { (inputs: [[String: Any]], output: String, p: Promise) in
      self.run(self.heavyQueue, p, "ERR_FILE") {
        let o = plainPath(output)
        guard !inputs.isEmpty else { throw PdfError("No input files to merge") }
        var mapped: [[String: Any]] = []
        for item in inputs {
          guard let path = item["path"] as? String else { throw PdfError("Each input needs a path") }
          let i = plainPath(path)
          try requireNewFile(i, o)
          var m: [String: Any] = ["path": i]
          if let pw = item["password"] as? String { m["password"] = pw }
          if let pages = item["pages"] as? [Int] { m["pages"] = pages }
          mapped.append(m)
        }
        let count = PdfiumDocument.mergeInputs(mapped, toPath: o)
        guard count >= 0 else { throw PdfError("Could not merge the PDFs (a file is unreadable, needs a password, or a page index is out of range)") }
        return ["path": output, "pageCount": count]
      }
    }
    AsyncFunction("printPdf") { (source: [String: Any], options: [String: Any]?, p: Promise) in
      let jobName = options?["jobName"] as? String
      if let b64 = source["base64"] as? String {
        guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters), !data.isEmpty else {
          return p.reject("ERR_PRINT", "source base64 is not valid PDF bytes")
        }
        DispatchQueue.main.async {
          PdfPrint.present(data, jobName: jobName ?? "Document", from: nil) { completed, error in
            if let e = error { p.reject("ERR_PRINT", e.localizedDescription) } else { p.resolve(["completed": completed]) }
          }
        }
        return
      }
      let path = plainPath(source["path"] as? String ?? "")
      var isDir: ObjCBool = false
      guard FileManager.default.fileExists(atPath: path, isDirectory: &isDir), !isDir.boolValue else {
        return p.reject("ERR_PRINT", "No PDF file at \(path)")
      }
      let url = URL(fileURLWithPath: path)
      let name = jobName ?? url.lastPathComponent
      DispatchQueue.main.async {
        PdfPrint.present(url, jobName: name, from: nil) { completed, error in
          if let e = error { p.reject("ERR_PRINT", e.localizedDescription) } else { p.resolve(["completed": completed]) }
        }
      }
    }
    AsyncFunction("printImage") { (source: [String: Any], options: [String: Any]?, p: Promise) in
      let name = (options?["jobName"] as? String) ?? "Image"
      var image: UIImage?
      if let b64 = source["base64"] as? String {
        guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters), let img = UIImage(data: data) else {
          return p.reject("ERR_PRINT", "source is not a valid image")
        }
        image = img
      } else if let path = source["path"] as? String {
        let file = plainPath(path)
        guard let img = UIImage(contentsOfFile: file) else { return p.reject("ERR_PRINT", "No image at \(file)") }
        image = img
      }
      guard let img = image else { return p.reject("ERR_PRINT", "printImage needs a path or base64") }
      DispatchQueue.main.async {
        PdfPrint.present(img, jobName: name, from: nil) { completed, error in
          if let e = error { p.reject("ERR_PRINT", e.localizedDescription) } else { p.resolve(["completed": completed]) }
        }
      }
    }
    AsyncFunction("verifyPdf") { (path: String, roots: [String]?, p: Promise) in
      self.run(self.heavyQueue, p, "ERR_FILE") {
        let f = plainPath(path)
        guard let d = PdfiumDocument.openPath(f, password: nil) else { throw PdfError("PDFium could not open the document (error \(PdfiumDocument.lastError()))") }
        let found = PdfSignatures.collect(d)
        d.close()
        return try Self.check(found, f, roots)
      }
    }

    View(PdfReaderView.self) {
      Events("onLoad", "onPageChange", "onError", "onPageError", "onSelectionChange", "onAnnotationPress", "onPagePress", "onAutoScroll", "onLinkPress", "onBookmarkToggle", "onSignatureEdit", "onFormChange")
      Prop("source") { (v: PdfReaderView, x: [String: Any]?) in v.setSource(x) }
      Prop("mode") { (v: PdfReaderView, x: String?) in v.setMode(x) }
      Prop("facingCover") { (v: PdfReaderView, x: Bool?) in v.setFacingCover(x) }
      Prop("snapToPage") { (v: PdfReaderView, x: Bool?) in v.setSnapToPage(x) }
      Prop("pageDirection") { (v: PdfReaderView, x: String?) in v.setPageDirection(x) }
      Prop("bookmarkCorner") { (v: PdfReaderView, x: Bool?) in v.setBookmarkCorner(x) }
      Prop("initialPage") { (v: PdfReaderView, x: Int?) in v.setInitialPage(x) }
      Prop("tool") { (v: PdfReaderView, x: String?) in v.setTool(x) }
      Prop("signatureEditing") { (v: PdfReaderView, x: Bool?) in v.setSignatureEditing(x) }
      Prop("inkColor") { (v: PdfReaderView, x: String?) in v.setInkColor(x) }
      Prop("inkWidth") { (v: PdfReaderView, x: Double?) in v.setInkWidth(x) }
      Prop("minimap") { (v: PdfReaderView, x: Bool?) in v.setMinimap(x) }
      Prop("noteDisplay") { (v: PdfReaderView, x: String?) in v.setNoteDisplay(x) }
      Prop("minimapAutoHide") { (v: PdfReaderView, x: Bool?) in v.setMinimapAutoHide(x) }
      Prop("pageTheme") { (v: PdfReaderView, x: String?) in v.setPageTheme(x) }
      Prop("colors") { (v: PdfReaderView, x: [String: Any]?) in v.setColors(x) }
      Prop("labels") { (v: PdfReaderView, x: [String: Any]?) in v.setLabels(x) }
      Prop("keepAwake") { (v: PdfReaderView, x: Bool?) in v.setKeepAwake(x) }
      Prop("contentInset") { (v: PdfReaderView, x: [String: Any]?) in v.setContentInset(x) }
      Prop("autoScroll") { (v: PdfReaderView, x: Bool?) in v.setAutoScroll(x) }
      Prop("detectLinks") { (v: PdfReaderView, x: Bool?) in v.setDetectLinks(x) }
      Prop("detectCodes") { (v: PdfReaderView, x: Bool?) in v.setDetectCodes(x) }
      Prop("pageAccessibilityLabel") { (v: PdfReaderView, x: String?) in v.setPageAccessibilityLabel(x) }
      Prop("enableFormFilling") { (v: PdfReaderView, x: Bool?) in v.setEnableFormFilling(x) }
      AsyncFunction("placeSignature") { (v: PdfReaderView, s: [String: Any], p: Promise) in
        v.whenReady { ready in p.resolve(ready ? v.placeSignature(s) : nil) }
      }
      AsyncFunction("showAnnotation") { (v: PdfReaderView, id: String) -> Bool in v.showAnnotation(id) }
      AsyncFunction("endSignatureEdit") { (v: PdfReaderView) in v.endEdit() }
      AsyncFunction("nudgePace") { (v: PdfReaderView, f: Double) in v.nudgePace(f) }
      AsyncFunction("readingPace") { (v: PdfReaderView) -> [String: Any] in v.readingPace() }
      AsyncFunction("getTargets") { (v: PdfReaderView, page: Int, p: Promise) in v.pageTargets(page) { p.resolve($0) } }
      AsyncFunction("pageForAI") { (v: PdfReaderView, page: Int, p: Promise) in v.pageForAI(page, Self.settle(p, "ERR_PAGE")) }
      AsyncFunction("goToPage") { (v: PdfReaderView, page: Int, animated: Bool?) in v.goToPage(page, animated ?? true) }
      AsyncFunction("highlightSelection") { (v: PdfReaderView, color: String?, note: String?) -> [String: Any]? in try v.highlightSelection(color, note) }
      AsyncFunction("clearSelection") { (v: PdfReaderView) in v.clearSelection() }
      AsyncFunction("simulateDoubleTap") { (v: PdfReaderView, x: Double, y: Double) in v.simulateDoubleTap(x, y) }
      AsyncFunction("viewState") { (v: PdfReaderView, x: Double, y: Double) -> [String: Any] in v.viewState(x, y) }
      AsyncFunction("selectAt") { (v: PdfReaderView, page: Int, x: Double, y: Double, extend: Int?, p: Promise) in v.selectAt(page, x, y, extend ?? 0) { p.resolve($0) } }
      AsyncFunction("searchPages") { (v: PdfReaderView, from: Int, to: Int, q: String, p: Promise) in v.searchPages(from, to, q, Self.settle(p, "ERR_SEARCH")) }
      AsyncFunction("setSearchHits") { (v: PdfReaderView, hits: [[String: Any]]?, current: Int?) in v.setSearchHits(hits, current) }
      AsyncFunction("simulateSwipe") { (v: PdfReaderView, x0: Double, y0: Double, x1: Double, y1: Double, ms: Int) in v.simulateSwipe(x0, y0, x1, y1, ms) }
      AsyncFunction("simulateRibbonTap") { (v: PdfReaderView) -> Bool in v.simulateRibbonTap() }
      AsyncFunction("simulateRail") { (v: PdfReaderView, a: Int, along: Double, away: Double) in v.simulateRail(a, along, away) }
      AsyncFunction("getOutline") { (v: PdfReaderView, p: Promise) in v.outline(Self.settle(p, "ERR_OUTLINE")) }
      AsyncFunction("getPageBlocks") { (v: PdfReaderView, page: Int, p: Promise) in v.pageBlocks(page, Self.settle(p, "ERR_TEXT")) }
      AsyncFunction("getSignatures") { (v: PdfReaderView, roots: [String]?, p: Promise) in
        let file = v.doc?.path
        v.withDocument({ d -> ([PdfSignatures.Found], [[String: Any]]?) in
          let f = PdfSignatures.collect(d.pdf)
          // A book of the server is read here; a file elsewhere, so pages go on rendering.
          return (f, file == nil ? try PdfSignatures.check(f, length: d.length, read: { try d.read($0, $1) }, roots: PdfSignatures.parseRoots(roots)) : nil)
        }) { r, e in
          guard let r = r else { return p.reject("ERR_SIGNATURES", e?.localizedDescription ?? "Can't read the signatures") }
          if let done = r.1 { return p.resolve(done) }
          self.run(self.heavyQueue, p, "ERR_SIGNATURES") { try Self.check(r.0, file ?? "", roots) }
        }
      }
      AsyncFunction("getDocumentInfo") { (v: PdfReaderView) -> [String: Any]? in
        v.doc.map { ["docKey": $0.docKey, "path": $0.path ?? NSNull(), "pageCount": $0.pageCount, "page": v.currentPage(), "signatureCount": $0.signatureCount, "canPrint": v.canPrint, "canFillForms": true, "canExport": $0.path != nil] }
      }
      AsyncFunction("getFormFields") { (v: PdfReaderView, p: Promise) in v.getFormFields(Self.settleErr(p)) }
      AsyncFunction("setFormFieldValues") { (v: PdfReaderView, values: [String: Any], p: Promise) in v.setFormFieldValues(values, Self.settleErr(p)) }
      AsyncFunction("exportDocument") { (v: PdfReaderView, options: [String: Any]?, p: Promise) in v.exportDocument(options?["filePath"] as? String, Self.settleErr(p)) }
      AsyncFunction("print") { (v: PdfReaderView, options: [String: Any]?, p: Promise) in
        v.printDocument(options?["jobName"] as? String) { completed, error in
          if let e = error { p.reject("ERR_PRINT", e.localizedDescription) } else { p.resolve(["completed": completed]) }
        }
      }
    }

    View(PdfPageImage.self) {
      ViewName("ExpoPdfPageImage")
      Prop("reader") { (v: PdfPageImage, x: Int) in v.setReader(x) }
      Prop("page") { (v: PdfPageImage, x: Int) in v.setPage(x) }
    }
    View(SecureArea.self) {
      ViewName("ExpoPdfSecureArea")
      Prop("reader") { (v: SecureArea, x: Int) in v.setReader(x) }
    }
    View(PdfCover.self) {
      ViewName("ExpoPdfCover")
      Events("onShown")
      Prop("source") { (v: PdfCover, x: [String: Any]?) in v.setSource(x) }
    }
    View(SignaturePad.self) {
      ViewName("ExpoPdfSignaturePad")
      Events("onStrokes")
      Prop("color") { (v: SignaturePad, x: String?) in v.setColor(x) }
      Prop("pen") { (v: SignaturePad, x: Double?) in v.setPen(x) }
      Prop("shown") { (v: SignaturePad, x: [String: Any]?) in v.setShown(x) }
      AsyncFunction("clear") { (v: SignaturePad) in v.clear() }
      AsyncFunction("undo") { (v: SignaturePad) in v.undo() }
      AsyncFunction("result") { (v: SignaturePad) -> [String: Any]? in v.result() }
    }
  }

  private func progress(_ output: String) -> (Float) -> Void {
    { [weak self] f in self?.sendEvent("onFileProgress", ["output": output, "done": Double(f)]) }
  }
  private static func check(_ found: [PdfSignatures.Found], _ path: String, _ roots: [String]?) throws -> [[String: Any]] {
    let s = try FileRangeSource(path: path)
    return try PdfSignatures.check(found, length: s.length, read: { try s.data($0, $1) }, roots: PdfSignatures.parseRoots(roots))
  }

  private static func memoryMb() -> Double {
    var i = task_vm_info_data_t()
    var n = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let r = withUnsafeMutablePointer(to: &i) { $0.withMemoryRebound(to: integer_t.self, capacity: Int(n)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &n) } }
    return r == KERN_SUCCESS ? Double(i.phys_footprint) / 1_048_576 : 0
  }

  private static func benchmark(_ source: String, _ options: [String: Any], _ prepared: RangeSource?) throws -> [String: Any] {
    let width = min(max(AnnotationStore.int(options["width"]) ?? 1080, 16), 4000)
    let start = memoryMb()
    var t = CACurrentMediaTime()
    func ms() -> Double { defer { t = CACurrentMediaTime() }; return (CACurrentMediaTime() - t) * 1000 }
    let path = plainPath(source)
    let range: RangeSource? = try prepared ?? (source.hasPrefix("http") ? HttpRangeSource(url: source, headers: options["headers"] as? [String: String] ?? [:]) : options["viaSource"] as? Bool == true ? FileRangeSource(path: path) : nil)
    var out: [String: Any] = ["connectMs": ms()]
    defer { range?.close() }
    guard let pdf = range.map({ ReaderDocument.open($0) }) ?? PdfiumDocument.openPath(path, password: nil) else { throw range?.lastError.get ?? PdfError("PDFium could not open the document (error \(PdfiumDocument.lastError()))") }
    defer { pdf.close() }
    out["openMs"] = ms()
    out["fileBytes"] = try Double(range?.length ?? FileRangeSource(path: path).length)
    func bytes() -> Any { range.map { Double($0.bytesRead.get) } ?? NSNull() }
    func requests() -> Any { range.map { Double($0.requests.get) } ?? NSNull() }
    out["bytesAfterOpen"] = bytes()
    out["requestsAfterOpen"] = requests()
    t = CACurrentMediaTime()
    let sizes = pdf.pageSizes().withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
    let n = sizes.count / 2
    guard n > 0 else { throw PdfError("The document has no pages") }
    out["pageCount"] = n
    out["pageSizesMs"] = ms()
    func height(_ i: Int, _ w: Int) -> Int { min(max(1, Int(Float(w) * sizes[i * 2 + 1] / max(sizes[i * 2], 0.01))), 12000) }
    func render(_ i: Int, _ w: Int, _ h: Int, _ x: Int = 0, _ y: Int = 0, _ fw: Int? = nil, _ fh: Int? = nil) -> (Int32, Double) {
      var px = Data(count: w * h * 4)
      t = CACurrentMediaTime()
      let code = px.withUnsafeMutableBytes { b in b.baseAddress.map { pdf.renderPage(i, pixels: $0, width: w, height: h, stride: w * 4, x: x, y: y, pageWidth: fw ?? w, pageHeight: fh ?? h) } ?? 1 }
      return (code, ms())
    }
    let largest = (0..<n).max { sizes[$0 * 2] * sizes[$0 * 2 + 1] < sizes[$1 * 2] * sizes[$1 * 2 + 1] } ?? 0
    var peak = memoryMb()
    out["renders"] = NSOrderedSet(array: [0, 1, n / 2, n - 1, largest]).compactMap { $0 as? Int }.filter { $0 < n }.map { i -> [String: Any] in
      let before = range?.bytesRead.get
      let r = render(i, width, height(i, width))
      peak = max(peak, memoryMb())
      return ["page": i, "width": width, "height": height(i, width), "ms": r.1, "code": Int(r.0), "bytes": before.map { Double((range?.bytesRead.get ?? 0) - $0) } ?? NSNull()]
    }
    out["rerenderPage0Ms"] = render(0, width, height(0, width)).1
    let fw = width * 4, fh = height(0, fw)
    out["tile4xMs"] = render(0, 512, 512, fw / 2 - 256, fh / 2 - 256, fw, fh).1
    let from = min(n / 3, max(n - 20, 0))
    let thumbs = (from..<min(from + 20, n)).map { render($0, 240, min(height($0, 240), 360), 0, 0, 240, height($0, 240)).1 }
    out["thumbnails"] = ["from": from, "count": thumbs.count, "avgMs": thumbs.reduce(0, +) / Double(max(thumbs.count, 1)), "maxMs": thumbs.max() ?? 0] as [String: Any]
    out["nativeHeapMb"] = ["start": start, "peak": peak, "end": memoryMb()]
    out["bytesTotal"] = bytes()
    out["requestsTotal"] = requests()
    return out
  }
}

private final class CalendarDelegate: NSObject, EKEventEditViewDelegate {
  private let done: () -> Void
  init(_ done: @escaping () -> Void) { self.done = done }
  func eventEditViewController(_ c: EKEventEditViewController, didCompleteWith a: EKEventEditViewAction) { c.dismiss(animated: true, completion: done) }
}

/// The copy is written next to the document and the document stays as it was:
/// writing over it (or a link to it) would lose it when undone.
func requireNewFile(_ input: String, _ output: String) throws {
  let same = { (p: String) in URL(fileURLWithPath: p).standardizedFileURL.resolvingSymlinksInPath().path }
  if same(input) == same(output) { throw PdfError("The output must be a new file, not the document itself") }
}
