import Foundation

/// A disk cache of whole remote PDFs, for offline reading. Opt-in: a `{ uri }`
/// source with `cache` set is downloaded once and read from the copy after;
/// without `cache` the reader still streams by ranges and keeps nothing.
///
/// `'session'` copies are cleared the next time the app starts; `'persistent'`
/// copies are kept across launches (under a no-backup folder the OS may still
/// purge under storage pressure). `maxAgeMs` revalidates a copy with the
/// server (`ETag` / `Last-Modified`); offline, the stored copy is served and
/// the open is marked stale.
final class PdfCache {
  static let shared = PdfCache()

  struct CacheError: LocalizedError {
    let message: String
    let code: String
    var errorDescription: String? { message }
  }

  /// Persistent, excluded from device backups (a cached PDF is re-downloadable).
  private let root = Folders.deviceOnly("pdf-cache")
  /// Downloads in flight, by id, so `cancel(id)` can stop one.
  private let tasks = Locked<[String: URLSessionDownloadTask]>([:])

  private init() { pruneSession() }

  // MARK: paths and metadata

  /// A stable id for a source. `cacheKey` wins (for signed URLs and rotating
  /// tokens); otherwise the URL and headers, hashed so no secret is readable.
  func key(url: String, headers: [String: String], cacheKey: String?) -> String {
    if let k = cacheKey, !k.isEmpty { return "k_" + String(sha256Hex(k).prefix(40)) }
    let h = headers.sorted { $0.key < $1.key }.map { "\($0.key):\($0.value)" }.joined(separator: "\n")
    return "u_" + String(sha256Hex(url + "\n" + h).prefix(40))
  }
  private func fileURL(_ key: String) -> URL { root.appendingPathComponent(key + ".pdf") }
  private func metaURL(_ key: String) -> URL { root.appendingPathComponent(key + ".json") }

  private func readMeta(_ key: String) -> [String: Any]? {
    guard let d = try? Data(contentsOf: metaURL(key)),
          let m = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return nil }
    return m
  }
  private func writeMeta(_ key: String, _ meta: [String: Any]) {
    if let d = try? JSONSerialization.data(withJSONObject: meta) { try? d.write(to: metaURL(key), options: .atomic) }
  }

  /// Clears every `'session'` copy (called at startup).
  private func pruneSession() {
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: root.path) else { return }
    for name in names where name.hasSuffix(".json") {
      let key = String(name.dropLast(5))
      if (readMeta(key)?["cache"] as? String) == "session" { evict(key) }
    }
  }

  // MARK: public API

  struct Resolved { let path: String; let isStale: Bool }

  /// The local file for a source, downloading or revalidating as needed.
  /// `isStale` is true when the server could not be reached and a stored copy
  /// was served. Throws `network-error` when there is no copy and no network,
  /// `invalid-pdf` when the response is not a PDF.
  func ensure(url: String, headers: [String: String], cache: String, maxAgeMs: Double?, cacheKey: String?,
              id: String? = nil, onProgress: ((Int64, Int64) -> Void)? = nil) throws -> Resolved {
    let key = self.key(url: url, headers: headers, cacheKey: cacheKey)
    let file = fileURL(key)
    let have = FileManager.default.fileExists(atPath: file.path)
    let taskId = id ?? key

    if have {
      let meta = readMeta(key) ?? [:]
      let validatedAt = (meta["validatedAtMs"] as? NSNumber)?.doubleValue ?? 0
      let fresh = maxAgeMs == nil || Date().timeIntervalSince1970 * 1000 - validatedAt < (maxAgeMs ?? 0)
      if fresh { return Resolved(path: file.path, isStale: false) }
      // Stale by age: ask the server whether it changed.
      var cond: [String: String] = [:]
      if let e = meta["etag"] as? String, !e.isEmpty { cond["If-None-Match"] = e }
      if let lm = meta["lastModified"] as? String, !lm.isEmpty { cond["If-Modified-Since"] = lm }
      do {
        let r = try fetch(url: url, headers: headers.merging(cond) { _, c in c }, id: taskId, onProgress: onProgress)
        switch r {
        case .notModified:
          var m = meta; m["validatedAtMs"] = Date().timeIntervalSince1970 * 1000; writeMeta(key, m)
          return Resolved(path: file.path, isStale: false)
        case let .ok(temp, etag, lastModified, size):
          try store(temp: temp, file: file, key: key, url: url, etag: etag, lastModified: lastModified, size: size, cache: cache)
          return Resolved(path: file.path, isStale: false)
        }
      } catch let e as CacheError where e.code == "network-error" {
        return Resolved(path: file.path, isStale: true) // offline: serve the stored copy
      }
    }

    // No copy: must download.
    let r = try fetch(url: url, headers: headers, id: taskId, onProgress: onProgress)
    guard case let .ok(temp, etag, lastModified, size) = r else {
      throw CacheError(message: "The server reported no change but nothing is cached", code: "http-error")
    }
    try store(temp: temp, file: file, key: key, url: url, etag: etag, lastModified: lastModified, size: size, cache: cache)
    return Resolved(path: file.path, isStale: false)
  }

  /// Prefetch for offline reading (`PdfCache.download`), returning the entry.
  func download(url: String, headers: [String: String], cache: String, maxAgeMs: Double?, cacheKey: String?,
                id: String, onProgress: @escaping (Int64, Int64) -> Void) throws -> [String: Any] {
    let resolved = try ensure(url: url, headers: headers, cache: cache, maxAgeMs: maxAgeMs, cacheKey: cacheKey, id: id, onProgress: onProgress)
    let key = self.key(url: url, headers: headers, cacheKey: cacheKey)
    let meta = readMeta(key) ?? [:]
    let onDisk = ((try? FileManager.default.attributesOfItem(atPath: resolved.path))?[.size] as? NSNumber)?.int64Value ?? 0
    let size = (meta["byteSize"] as? NSNumber)?.int64Value ?? onDisk
    let validatedAt = (meta["validatedAtMs"] as? NSNumber)?.doubleValue ?? 0
    return ["filePath": resolved.path,
            "byteSize": size,
            "cache": (meta["cache"] as? String) ?? cache,
            "validatedAtMs": validatedAt,
            "isStale": resolved.isStale]
  }

  func cancel(_ id: String) { tasks.with { $0[id] }?.cancel() }

  func evict(_ key: String) {
    try? FileManager.default.removeItem(at: fileURL(key))
    try? FileManager.default.removeItem(at: metaURL(key))
  }
  /// Evicts by the same source a view or `download` names.
  func evict(url: String, headers: [String: String], cacheKey: String?) {
    evict(key(url: url, headers: headers, cacheKey: cacheKey))
  }
  func clear() {
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: root.path) else { return }
    for name in names { try? FileManager.default.removeItem(at: root.appendingPathComponent(name)) }
  }

  // MARK: download

  private func store(temp: URL, file: URL, key: String, url: String, etag: String?, lastModified: String?, size: Int64, cache: String) throws {
    guard isPdf(temp) else {
      try? FileManager.default.removeItem(at: temp)
      evict(key)
      throw CacheError(message: "The response is not a PDF", code: "invalid-pdf")
    }
    try? FileManager.default.removeItem(at: file)
    try FileManager.default.moveItem(at: temp, to: file)
    let now = Date().timeIntervalSince1970 * 1000
    writeMeta(key, ["url": url, "etag": etag ?? "", "lastModified": lastModified ?? "", "byteSize": size,
                    "cache": cache, "validatedAtMs": now, "downloadedAtMs": now])
  }

  private func isPdf(_ url: URL) -> Bool {
    guard let h = FileHandle(forReadingAtPath: url.path) else { return false }
    defer { try? h.close() }
    let head = h.readData(ofLength: 5)
    return head.starts(with: Data("%PDF-".utf8))
  }

  private enum Fetched {
    case notModified
    case ok(temp: URL, etag: String?, lastModified: String?, size: Int64)
  }

  /// A blocking streamed download to a temp file (never on the main thread).
  private func fetch(url: String, headers: [String: String], id: String, onProgress: ((Int64, Int64) -> Void)?) throws -> Fetched {
    guard let u = URL(string: url) else { throw CacheError(message: "Not a URL", code: "invalid-source") }
    var req = URLRequest(url: u, timeoutInterval: 60)
    req.httpMethod = "GET"
    headers.forEach { req.setValue($1, forHTTPHeaderField: $0) }

    let delegate = Downloader(onProgress: onProgress)
    let cfg = URLSessionConfiguration.ephemeral
    cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
    cfg.httpShouldSetCookies = false
    let session = URLSession(configuration: cfg, delegate: delegate, delegateQueue: nil)
    defer { session.invalidateAndCancel() }

    let task = session.downloadTask(with: req)
    tasks.with { $0[id] = task }
    defer { tasks.with { $0[id] = nil } }
    task.resume()
    delegate.done.wait()

    if let e = delegate.error {
      let urlErr = e as? URLError
      if urlErr?.code == .cancelled { throw CacheError(message: "Download cancelled", code: "cancelled") }
      throw CacheError(message: urlErr.map { describe($0) } ?? e.localizedDescription, code: "network-error")
    }
    guard let resp = delegate.response else { throw CacheError(message: "No response", code: "network-error") }
    if resp.statusCode == 304 {
      delegate.tempFile.map { try? FileManager.default.removeItem(at: $0) }
      return .notModified
    }
    guard (200...299).contains(resp.statusCode), let temp = delegate.tempFile else {
      delegate.tempFile.map { try? FileManager.default.removeItem(at: $0) }
      throw CacheError(message: "HTTP \(resp.statusCode)", code: "http-error")
    }
    let size = (try? FileManager.default.attributesOfItem(atPath: temp.path)[.size] as? NSNumber)?.int64Value ?? 0
    return .ok(temp: temp, etag: resp.value(forHTTPHeaderField: "ETag"), lastModified: resp.value(forHTTPHeaderField: "Last-Modified"), size: size)
  }

  private func describe(_ e: URLError) -> String {
    switch e.code {
    case .notConnectedToInternet, .networkConnectionLost: return "No network connection"
    case .timedOut: return "The server did not answer in time"
    case .cannotFindHost, .cannotConnectToHost: return "Could not reach the server"
    default: return e.localizedDescription
    }
  }

  /// Streams a download to a temp file, reporting progress; same-host redirects only.
  private final class Downloader: NSObject, URLSessionDownloadDelegate {
    let onProgress: ((Int64, Int64) -> Void)?
    let done = DispatchSemaphore(value: 0)
    var tempFile: URL?
    var response: HTTPURLResponse?
    var error: Error?
    init(onProgress: ((Int64, Int64) -> Void)?) { self.onProgress = onProgress }

    func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
      onProgress?(totalBytesWritten, totalBytesExpectedToWrite)
    }
    func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
      response = downloadTask.response as? HTTPURLResponse
      // `location` is removed once this returns: move it out now.
      let dst = FileManager.default.temporaryDirectory.appendingPathComponent("pdfdl-" + UUID().uuidString + ".pdf")
      do { try FileManager.default.moveItem(at: location, to: dst); tempFile = dst } catch { self.error = error }
    }
    func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError err: Error?) {
      if let err = err { error = err }
      if response == nil { response = task.response as? HTTPURLResponse }
      done.signal()
    }
    func urlSession(_ s: URLSession, task: URLSessionTask, willPerformHTTPRedirection r: HTTPURLResponse, newRequest: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
      completionHandler(newRequest.url?.host == task.originalRequest?.url?.host ? newRequest : nil)
    }
  }
}
