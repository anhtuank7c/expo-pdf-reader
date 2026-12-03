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
  private let licenses = Locked(0)
  private var client: SecureClient!
  /// The devices registered, by id: their signing keys. Requests are checked as the server does.
  private let devices = Locked<[String: P256.Signing.PublicKey]>([:])
  private let revoked = Locked<Set<String>>([])
  private let replaces = Locked<[String]>([])
  private let asked = Locked<[String]>([])
  private let onDevices = Locked<(Int, String)?>(nil)
  private let knowsReplaces = Locked(true)
  private var dir: URL { Folders.support(String(sha256Hex(client.server).prefix(16))) }
  private var stored: Bool {
    ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).contains { $0.hasPrefix("license-u") && $0.hasSuffix("-b.json") }
  }

  private func license() throws -> String {
    made.set(made.get + 1)
    var l: [String: Any] = ["licenseId": "l\(made.get)", "bookId": "b", "expiresAt": NSNumber(value: nowMs() + 86_400_000)]
    l["signature"] = try key.signature(for: Data(LicenseVerifier.canonical(l).utf8)).derRepresentation.base64EncodedString()
    return String(decoding: try JSONSerialization.data(withJSONObject: l), as: UTF8.self)
  }

  override func setUpWithError() throws {
    try? FileManager.default.removeItem(at: Folders.support("keys"))
    DeviceKeys.slot = ""
    let publicKey = key.publicKey.derRepresentation.base64EncodedString()
    try server.start { [unowned self] method, path, h, body in
      self.asked.set(self.asked.get + ["\(method) \(path)"])
      if method == "POST", path == "/v1/devices" {
        let b = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
        // As the server: a device is added with the password again, not a session alone.
        if b["password"] as? String != "p" { return (403, #"{"error":"password_required"}"#) }
        guard let raw = (b["signKey"] as? String).flatMap({ Data(base64Encoded: $0) }), let key = try? P256.Signing.PublicKey(x963Representation: raw),
              Self.signed(by: key, method, path, h, body) else { return (401, "{}") }
        if let refusal = self.onDevices.get { return refusal }
        let id = "d\(self.devices.get.count + 1)"
        self.devices.set(self.devices.get.merging([id: key]) { $1 })
        let old = (b["replaces"] as? String).flatMap { self.knowsReplaces.get && self.devices.get[$0] != nil && !self.revoked.get.contains($0) ? $0 : nil }
        if let o = old { self.replaces.set(self.replaces.get + [o]); self.revoked.set(self.revoked.get.union([o])) }
        return (201, self.knowsReplaces.get ? #"{"deviceId":"\#(id)","replaced":\#(old != nil)}"# : #"{"deviceId":"\#(id)"}"#)
      }
      if h["x-signature"] != nil {
        let id = h["x-device-id"] ?? ""
        guard let key = self.devices.get[id], !self.revoked.get.contains(id), Self.signed(by: key, method, path, h, body) else { return (401, "{}") }
      }
      if method == "DELETE", path.hasPrefix("/v1/devices/") {
        self.revoked.set(self.revoked.get.union([String(path.split(separator: "/").last ?? "")]))
        return (204, "")
      }
      if path.hasSuffix("/check") { return self.onCheck.get }
      if path.hasSuffix("/license") {
        self.licenses.set(self.licenses.get + 1)
        return self.onLicense.get ?? (200, (try? self.license()) ?? "")
      }
      switch path {
      case "/v1/auth/login": return self.onLogin.get
      case "/v1/books": return self.onBooks.get
      case "/v1/auth/device": return (200, #"{"token":"t"}"#)
      case "/v1/attestation/challenge": return (200, #"{"challenge":"AAAA","mode":"off","platform":"off"}"#)
      case "/v1/license-key": return (200, #"{"publicKey":"\#(publicKey)"}"#)
      default: return (404, "{}")
      }
    }
    client = try SecureClient(server: "http://127.0.0.1:\(server.port)")
    try client.login("a@example.test", "p")
    XCTAssertEqual(try id(), "l1")
    XCTAssertEqual(client.deviceId, "d1")
  }

  private static func signed(by key: P256.Signing.PublicKey, _ method: String, _ path: String, _ h: [String: String], _ body: Data) -> Bool {
    let canonical = [method, path, h["x-timestamp"] ?? "", h["x-nonce"] ?? "", h["x-license-id"] ?? "", sha256Hex(body)].joined(separator: "\n")
    guard let s = (h["x-signature"]).flatMap({ Data(base64Encoded: $0) }), let sig = try? P256.Signing.ECDSASignature(derRepresentation: s) else { return false }
    return key.isValidSignature(sig, for: Data(canonical.utf8))
  }

  override func tearDown() {
    server.stop()
    if client != nil { try? FileManager.default.removeItem(at: dir) }
    try? FileManager.default.removeItem(at: Folders.support("keys"))
    DeviceKeys.reset("")
    DeviceKeys.reset("2")
    DeviceKeys.slot = ""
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
    XCTAssertEqual(licenses.get, 1)
    onCheck.set((200, #"{"status":"active"}"#))
    XCTAssertEqual(try? id(), "l1")
  }

  /// On a shared phone: the next person to sign in does not read with the first one's license.
  func testAnotherUserDoesNotReadWithTheLicenseOfTheFirst() throws {
    try client.login("b@example.test", "p")
    server.stop()
    XCTAssertThrowsError(try id())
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

  func testALicenseKeyShippedWithTheAppIsTheOnlyOneTrusted() throws {
    let other = P256.Signing.PrivateKey().publicKey.derRepresentation.base64EncodedString()
    XCTAssertThrowsError(try SecureClient(server: client.server, licenseKey: other).login("a@example.test", "p")) {
      XCTAssertTrue($0.localizedDescription.contains("not the one this app trusts"), $0.localizedDescription)
    }
    try SecureClient(server: client.server, licenseKey: key.publicKey.derRepresentation.base64EncodedString()).login("a@example.test", "p")
  }

  func testPinnedKeysNeedHttps() {
    XCTAssertThrowsError(try SecureClient(server: client.server, pins: ["AAAA"]))
  }

  private func signIn(_ email: String = "a@example.test", password: String = "p") throws -> SecureClient {
    let c = try SecureClient(server: client.server)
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

  /// Taking new keys at sign-in fails: the device keeps its keys, its id and its licenses.
  func testAFailedRegistrationLeavesTheDeviceAsItWas() throws {
    for refusal in [(503, "{}"), (409, #"{"error":"too_many_devices"}"#), (403, #"{"error":"device_not_trusted"}"#), (400, "{}")] {
      try registeredLongAgo()
      onDevices.set(refusal)
      XCTAssertThrowsError(try signIn(), "\(refusal)")
      XCTAssertTrue(stored, "\(refusal)")
      XCTAssertEqual(client.deviceId, "d1", "\(refusal)")
      // The stored license, checked with requests signed by the keys of before.
      onDevices.set(nil)
      XCTAssertEqual(try id(), "l1", "\(refusal)")
    }
    XCTAssertEqual(devices.get.count, 1)
  }

  /// Revoked on the server: no new keys without the password; the reader signs in again, and the device registers anew.
  func testARevokedDeviceSignsInAgain() throws {
    revoked.set(["d1"])
    let registrations = asked.get.filter { $0 == "POST /v1/devices" }.count
    XCTAssertThrowsError(try id()) { XCTAssertEqual(($0 as? SecureClient.HttpError)?.status, 401) }
    XCTAssertEqual(asked.get.filter { $0 == "POST /v1/devices" }.count, registrations)
    XCTAssertNil(client.deviceId)
    let c = try signIn()
    XCTAssertEqual(c.deviceId, "d2")
    XCTAssertEqual(try c.license("b")["licenseId"] as? String, "l2")
  }

  /// A wrong password is refused by the server when a device is added.
  func testADeviceIsNotAddedWithAWrongPassword() throws {
    try registeredLongAgo()
    XCTAssertThrowsError(try signIn(password: "wrong"))
    XCTAssertEqual(devices.get.count, 1)
  }

  /// Registered before keys were attested (version 2): new keys at sign-in, in place of the device.
  private func registeredLongAgo() throws {
    let f = dir.appendingPathComponent("device.json")
    var d = try JSONSerialization.jsonObject(with: Data(contentsOf: f)) as? [String: Any] ?? [:]
    d["v"] = 2
    try JSONSerialization.data(withJSONObject: d).write(to: f)
  }

  func testARegistrationReplacesTheDevice() throws {
    try registeredLongAgo()
    let c = try signIn()
    XCTAssertEqual(c.deviceId, "d2")
    XCTAssertEqual(replaces.get, ["d1"])
    XCTAssertFalse(asked.get.contains { $0.hasPrefix("DELETE") })
    // Its content key was wrapped to the previous keys.
    XCTAssertFalse(stored)
    XCTAssertEqual(try c.license("b")["licenseId"] as? String, "l2")
    // The new keys sign, also once the app starts again; the previous ones are gone.
    XCTAssertEqual(try signIn().license("b")["licenseId"] as? String, "l2")
    XCTAssertThrowsError(try DeviceKeys.signPublicKey(DeviceKeys.other()))
  }

  /// A server of before, without `replaces`: the previous registration is revoked once the new one is in.
  func testAServerWithoutReplaces() throws {
    knowsReplaces.set(false)
    try registeredLongAgo()
    _ = try signIn()
    let a = asked.get
    guard let i = a.lastIndex(of: "POST /v1/devices"), let j = a.firstIndex(of: "DELETE /v1/devices/d1") else { return XCTFail("\(a)") }
    XCTAssertLessThan(i, j)
    XCTAssertTrue(revoked.get.contains("d1"))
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

  func start(_ answer: @escaping (String, String, [String: String], Data) -> (Int, String)) throws {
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
          let lines = head.components(separatedBy: "\r\n")
          let words = (lines.first ?? "").split(separator: " ")
          var headers: [String: String] = [:]
          for l in lines.dropFirst() {
            guard let colon = l.firstIndex(of: ":") else { continue }
            headers[l[..<colon].trimmingCharacters(in: .whitespaces).lowercased()] = l[l.index(after: colon)...].trimmingCharacters(in: .whitespaces)
          }
          let sent = got.count >= end.upperBound + length ? got.subdata(in: end.upperBound..<(end.upperBound + length)) : Data()
          let (status, body) = answer(words.isEmpty ? "" : String(words[0]), words.count > 1 ? String(words[1]) : "", headers, sent)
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
