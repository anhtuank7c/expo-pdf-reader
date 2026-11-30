import Foundation

/// Random access to the bytes of a document; PDFium calls `readAt` on the thread that called into it.
class RangeSource {
  var length: UInt64 { 0 }
  let bytesRead = Locked<Int64>(0)
  let requests = Locked<Int64>(0)
  /// The last read that failed, cleared before each render: PDFium only sees
  /// a short read and draws nothing, so this tells a failed page from an empty one.
  let lastError = Locked<Error?>(nil)

  final func readAt(_ position: UInt64, _ dst: UnsafeMutablePointer<UInt8>, _ count: Int) -> Bool {
    do { return try read(position, dst, count) == count } catch {
      lastError.set(error)
      return false
    }
  }
  func read(_ position: UInt64, _ dst: UnsafeMutablePointer<UInt8>, _ count: Int) throws -> Int { 0 }
  func close() {}

  func data(_ position: UInt64, _ count: Int) throws -> Data {
    var d = Data(count: count)
    let n = try d.withUnsafeMutableBytes { b -> Int in
      guard let p = b.bindMemory(to: UInt8.self).baseAddress else { return 0 }
      return try read(position, p, count)
    }
    return d.prefix(n)
  }
}

/// Sources that hand out fixed-size chunks.
class ChunkedSource: RangeSource {
  var chunkBytes: Int { 256 * 1024 }
  func chunk(_ index: Int) throws -> Data { Data() }

  override func read(_ position: UInt64, _ dst: UnsafeMutablePointer<UInt8>, _ count: Int) throws -> Int {
    var pos = position
    var total = 0
    while total < count, pos < length {
      let index = Int(pos / UInt64(chunkBytes))
      let data = try chunk(index)
      let offset = Int(pos % UInt64(chunkBytes))
      let n = min(count - total, data.count - offset)
      if n <= 0 { break }
      data.withUnsafeBytes { b in
        if let base = b.bindMemory(to: UInt8.self).baseAddress { (dst + total).update(from: base + offset, count: n) }
      }
      pos += UInt64(n)
      total += n
    }
    return total
  }
}

final class FileRangeSource: RangeSource {
  private let fd: Int32
  private let size: UInt64
  override var length: UInt64 { size }

  init(path: String) throws {
    fd = open(path, O_RDONLY)
    guard fd >= 0 else { throw PdfError("Can't read the file") }
    size = UInt64(max(0, lseek(fd, 0, SEEK_END)))
  }
  override func read(_ position: UInt64, _ dst: UnsafeMutablePointer<UInt8>, _ count: Int) throws -> Int {
    var total = 0
    while total < count {
      let n = pread(fd, dst + total, count - total, off_t(position) + off_t(total))
      if n <= 0 { break }
      total += n
    }
    requests.with { $0 += 1 }
    bytesRead.with { $0 += Int64(total) }
    return total
  }
  deinit { Darwin.close(fd) }
}

/// A blocking request (never on the main thread: PDFium's reads are synchronous).
enum Http {
  struct Response { let status: Int; let body: Data; let headers: HTTPURLResponse }
  private static let session: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.requestCachePolicy = .reloadIgnoringLocalCacheData
    c.httpShouldSetCookies = false
    return URLSession(configuration: c, delegate: NoRedirect(), delegateQueue: nil)
  }()
  /// A signed request is for one URL: it does not follow a redirect to another host.
  private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ s: URLSession, task: URLSessionTask, willPerformHTTPRedirection r: HTTPURLResponse, newRequest: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
      completionHandler(newRequest.url?.host == task.originalRequest?.url?.host ? newRequest : nil)
    }
  }
  static func send(_ request: URLRequest) throws -> Response {
    let done = DispatchSemaphore(value: 0)
    let out = Locked<Result<Response, Error>>(.failure(URLError(.unknown)))
    session.dataTask(with: request) { data, response, error in
      if let r = response as? HTTPURLResponse { out.set(.success(Response(status: r.statusCode, body: data ?? Data(), headers: r))) }
      if let e = error { out.set(.failure(e)) }
      done.signal()
    }.resume()
    done.wait()
    return try out.get.get()
  }
}

/// HTTP ranges, in aligned chunks kept in memory.
final class HttpRangeSource: ChunkedSource {
  private let url: URL
  private let headers: [String: String]
  private let size: UInt64
  private let chunks = Locked(LRU<Int, Data>(limit: 64))
  override var length: UInt64 { size }

  init(url: String, headers: [String: String] = [:]) throws {
    guard let u = URL(string: url) else { throw PdfError("Not a URL") }
    self.url = u
    self.headers = headers
    let r = try Http.send(Self.request(u, headers, 0, 0))
    guard let range = r.headers.value(forHTTPHeaderField: "Content-Range"), let total = range.split(separator: "/").last, let n = UInt64(total) else {
      throw PdfError("Server does not support ranges (HTTP \(r.status))")
    }
    size = n
  }
  private static func request(_ u: URL, _ headers: [String: String], _ from: UInt64, _ to: UInt64) -> URLRequest {
    var q = URLRequest(url: u, timeoutInterval: 30)
    headers.forEach { q.setValue($1, forHTTPHeaderField: $0) }
    q.setValue("bytes=\(from)-\(to)", forHTTPHeaderField: "Range")
    return q
  }
  override func chunk(_ index: Int) throws -> Data {
    if let d = chunks.with({ $0.get(index) }) { return d }
    let start = UInt64(index) * UInt64(chunkBytes)
    let end = min(start + UInt64(chunkBytes), size) - 1
    let r = try Http.send(Self.request(url, headers, start, end))
    // A 200 is the whole file, from 0: taken for a chunk it would corrupt the document.
    guard r.status == 206, r.body.count == Int(end - start + 1) else { throw PdfError("HTTP \(r.status)") }
    requests.with { $0 += 1 }
    bytesRead.with { $0 += Int64(r.body.count) }
    chunks.with { $0.put(index, r.body) }
    return r.body
  }
}
