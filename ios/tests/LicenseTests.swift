import CryptoKit
import XCTest
@testable import ExpoPdfReader

/// Whether a stored license, still good, survives what the server answers. The server is made up.
final class LicenseTests: XCTestCase {
  private let key = P256.Signing.PrivateKey()
  private let server = LocalServer()
  private let onCheck = Locked<(Int, String)>((200, #"{"status":"active"}"#))
  private let onLicense = Locked<(Int, String)?>(nil)
  private let onLogin = Locked<(Int, String)>((200, #"{"token":"t"}"#))
  private let onBooks = Locked<(Int, String)>((200, #"[{"id":"b","title":"B","fileSize":1,"chunkCount":1}]"#))
  private let made = Locked(0)
  private let asked = Locked(0)
  private var client: SecureClient!
  private var dir: URL { Folders.support(String(sha256Hex(client.server).prefix(16))) }
  private var stored: Bool { FileManager.default.fileExists(atPath: dir.appendingPathComponent("license-b.json").path) }

  private func license() throws -> String {
    made.set(made.get + 1)
    var l: [String: Any] = ["licenseId": "l\(made.get)", "bookId": "b", "expiresAt": NSNumber(value: nowMs() + 86_400_000)]
    l["signature"] = try key.signature(for: Data(LicenseVerifier.canonical(l).utf8)).derRepresentation.base64EncodedString()
    return String(decoding: try JSONSerialization.data(withJSONObject: l), as: UTF8.self)
  }

  override func setUpWithError() throws {
    let publicKey = key.publicKey.derRepresentation.base64EncodedString()
    try server.start { [unowned self] path in
      if path.hasSuffix("/check") { return self.onCheck.get }
      if path.hasSuffix("/license") {
        self.asked.set(self.asked.get + 1)
        return self.onLicense.get ?? (200, (try? self.license()) ?? "")
      }
      switch path {
      case "/v1/auth/login": return self.onLogin.get
      case "/v1/books": return self.onBooks.get
      case "/v1/auth/device": return (401, "{}")
      case "/v1/attestation/challenge": return (200, #"{"challenge":"AAAA","mode":"off","platform":"off"}"#)
      case "/v1/devices": return (201, #"{"deviceId":"d"}"#)
      case "/v1/license-key": return (200, #"{"publicKey":"\#(publicKey)"}"#)
      default: return (404, "{}")
      }
    }
    client = SecureClient(server: "http://127.0.0.1:\(server.port)")
    try client.login("a@example.test", "p")
    XCTAssertEqual(try id(), "l1")
  }

  override func tearDown() {
    server.stop()
    if client != nil { try? FileManager.default.removeItem(at: dir) }
    DeviceKeys.reset()
  }

  private func id() throws -> String? { try client.license("b")["licenseId"] as? String }
  private func refused() -> Int? {
    do { _ = try id(); return nil } catch { return (error as? SecureClient.HttpError)?.status }
  }

  /// Down, behind a proxy that is, or behind a page to sign in to the Wi-Fi: as without a network.
  func testAServerInTroubleLeavesTheLicense() throws {
    onLicense.set((503, "{}"))
    for bad in [(500, "{}"), (502, "<html>"), (503, ""), (504, "{}"), (429, "{}"), (408, ""), (200, "<html>"), (200, "{}")] {
      onCheck.set(bad)
      XCTAssertEqual(try? id(), "l1", "\(bad)")
      XCTAssertTrue(stored, "\(bad)")
    }
    XCTAssertEqual(asked.get, 1)
    onCheck.set((200, #"{"status":"active"}"#))
    XCTAssertEqual(try? id(), "l1")
  }

  func testWithoutTheServerTheLicenseIsGood() throws {
    server.stop()
    XCTAssertEqual(try id(), "l1")
  }

  func testWhatTheServerEndedIsNotKept() throws {
    for status in ["revoked", "expired"] {
      _ = try id()
      onCheck.set((200, #"{"status":"\#(status)"}"#))
      onLicense.set((503, "{}"))
      XCTAssertEqual(refused(), 503)
      XCTAssertFalse(stored, status)
      onCheck.set((200, #"{"status":"active"}"#))
      onLicense.set(nil)
    }
  }

  /// Unknown to the server, whose data was reset: a new one is asked for, and takes its place.
  func testAnUnknownLicenseIsReplaced() throws {
    onCheck.set((404, "Not Found"))
    XCTAssertEqual(try id(), "l2")
    onCheck.set((200, #"{"status":"active"}"#))
    XCTAssertEqual(try id(), "l2")
  }

  func testAnUnknownLicenseIsNotUsed() throws {
    onCheck.set((404, "Not Found"))
    onLicense.set((404, "{}"))
    XCTAssertEqual(refused(), 404)
  }

  private func signIn(_ email: String = "a@example.test", password: String = "p") throws -> SecureClient {
    let c = SecureClient(server: client.server)
    try c.login(email, password)
    return c
  }

  /// Closed and opened again without the server: the books read before open, with the password of the last time.
  func testOfflineTheLastUserSignsInAndReads() throws {
    XCTAssertEqual(try client.books().count, 1)
    XCTAssertFalse(client.offline)
    server.stop()
    let c = try signIn()
    XCTAssertTrue(c.offline)
    XCTAssertEqual(try c.license("b")["licenseId"] as? String, "l1")
    XCTAssertEqual(try c.books().first?["id"] as? String, "b")
  }

  func testAServerInTroubleIsAsOffline() throws {
    _ = try client.books()
    onLogin.set((503, "<html>"))
    onBooks.set((502, ""))
    let c = try signIn()
    XCTAssertTrue(c.offline)
    XCTAssertEqual(try c.books().first?["id"] as? String, "b")
  }

  func testOfflineNoOneElseSignsIn() throws {
    _ = try client.books()
    server.stop()
    for (email, password) in [("a@example.test", "wrong"), ("b@example.test", "p"), ("a@example.test", "")] {
      XCTAssertThrowsError(try signIn(email, password: password), "\(email) \(password)") { XCTAssertTrue($0 is URLError) }
    }
    // The same address, written otherwise, is the same user.
    XCTAssertTrue(try signIn(" A@Example.test ").offline)
  }

  /// Allowed by the server, so also here.
  func testAnEmptyPassword() throws {
    XCTAssertFalse(try signIn(password: "").offline)
    server.stop()
    XCTAssertTrue(try signIn(password: "").offline)
    XCTAssertThrowsError(try signIn()) { XCTAssertTrue($0 is URLError) }
  }

  func testARefusalIsNotOffline() throws {
    onLogin.set((401, #"{"error":"unauthorized"}"#))
    XCTAssertThrowsError(try signIn()) { XCTAssertEqual(($0 as? SecureClient.HttpError)?.status, 401) }
  }

  /// Back online: the new list, kept for the next time.
  func testOnlineAgainAfterOffline() throws {
    onLogin.set((503, ""))
    let c = try signIn()
    XCTAssertTrue(c.offline)
    onBooks.set((200, #"[{"id":"b2","title":"B2","fileSize":1,"chunkCount":1}]"#))
    XCTAssertEqual(try c.books().first?["id"] as? String, "b2")
    onBooks.set((503, ""))
    XCTAssertEqual(try c.books().first?["id"] as? String, "b2")
  }

  func testTamperingIsRefused() throws {
    onCheck.set((403, #"{"error":"tampering_detected","flags":["debugger"]}"#))
    XCTAssertEqual(refused(), 403)
  }
}

/// One answer per connection, on this device.
private final class LocalServer {
  private var fd: Int32 = -1
  private(set) var port: UInt16 = 0

  func start(_ answer: @escaping (String) -> (Int, String)) throws {
    fd = socket(AF_INET, SOCK_STREAM, 0)
    var a = sockaddr_in()
    a.sin_family = sa_family_t(AF_INET)
    a.sin_addr.s_addr = inet_addr("127.0.0.1")
    var n = socklen_t(MemoryLayout<sockaddr_in>.size)
    let ok = withUnsafeMutablePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, n) == 0 && listen(fd, 16) == 0 && getsockname(fd, $0, &n) == 0 } }
    guard ok else { throw PdfError("No local server") }
    port = UInt16(bigEndian: a.sin_port)
    let listening = fd
    Thread.detachNewThread {
      while true {
        let c = accept(listening, nil, nil)
        if c < 0 { return }
        var on: Int32 = 1
        setsockopt(c, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
        var got = Data()
        var buffer = [UInt8](repeating: 0, count: 8192)
        func more() -> Bool {
          let k = read(c, &buffer, buffer.count)
          if k > 0 { got.append(contentsOf: buffer[0..<k]) }
          return k > 0
        }
        while got.range(of: Data("\r\n\r\n".utf8)) == nil, more() {}
        if let end = got.range(of: Data("\r\n\r\n".utf8)) {
          let head = String(decoding: got[..<end.lowerBound], as: UTF8.self)
          let length = head.components(separatedBy: "\r\n").first { $0.lowercased().hasPrefix("content-length:") }.flatMap { Int($0.dropFirst(15).trimmingCharacters(in: .whitespaces)) } ?? 0
          while got.count < end.upperBound + length, more() {}
          let words = head.split(separator: " ")
          let (status, body) = answer(words.count > 1 ? String(words[1]) : "")
          let out = Array("HTTP/1.1 \(status) X\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)".utf8)
          _ = write(c, out, out.count)
        }
        Darwin.close(c)
      }
    }
  }

  func stop() {
    if fd >= 0 { shutdown(fd, SHUT_RDWR); Darwin.close(fd) }
    fd = -1
  }
}
