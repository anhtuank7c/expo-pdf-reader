import CommonCrypto
import CryptoKit
import DeviceCheck
import Foundation
import Security
import UIKit

/// Client of the sample book server (server/README.md): session, device
/// registration, licenses and signed chunk requests. Every call blocks.
final class SecureClient {
  struct HttpError: LocalizedError {
    let status: Int
    let message: String
    var errorDescription: String? { message }
  }
  struct Response {
    let status: Int
    let body: Data
    let retryAfter: Int?
    var json: [String: Any] { (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:] }
  }

  /// The client of the last `secureLogin`, shared by every reader.
  static let shared = Locked<SecureClient?>(nil)

  let server: String
  private let dir: URL
  private let token = Locked<String?>(nil)
  private let skew = Locked<Int64>(0)
  private let device = Locked<String?>(nil)
  private let user = Locked("")
  private let verifier = Locked<LicenseVerifier?>(nil)
  private let renewing = NSLock()
  private let licensing = NSLock()
  private var deviceFile: URL { dir.appendingPathComponent("device.json") }
  private var keyFile: URL { dir.appendingPathComponent("license-key.txt") }
  var deviceId: String? { device.get }
  /// Signed in without the server: what this device keeps is read as before,
  /// until each license expires. The session comes once the server answers,
  /// from the device key (`request`).
  private(set) var offline = false
  var userHash: String { user.get }

  /// Which of DeviceKeys' two sets is in use: one for every server, as the keys are.
  private static var keysFile: URL { Folders.deviceOnly("keys").appendingPathComponent("slot.txt") }

  /// Checks the server's TLS certificate chain against pinned keys (Pinning); nil: the system's trust alone.
  private let session: URLSession?
  /// The key that signs licenses, shipped with the app: then not learned from the server on first use.
  private let licenseKey: String?

  init(server: String, pins: Set<String> = [], licenseKey: String? = nil) throws {
    self.server = server
    self.licenseKey = licenseKey
    if pins.isEmpty { session = nil } else {
      guard URL(string: server)?.scheme == "https" else { throw PdfError("Pinned keys need an https server") }
      session = Pinning.session(pins)
    }
    DeviceKeys.slot = (try? String(contentsOf: Self.keysFile, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    dir = Folders.deviceOnly(String(sha256Hex(server).prefix(16)))
    device.set(Self.readJson(deviceFile)?["deviceId"] as? String)
    if let k = licenseKey ?? (try? String(contentsOf: keyFile, encoding: .utf8)) { verifier.set(try? LicenseVerifier(k.trimmingCharacters(in: .whitespacesAndNewlines))) }
  }

  deinit { session?.finishTasksAndInvalidate() }

  private static func readJson(_ u: URL) -> [String: Any]? {
    (try? Data(contentsOf: u)).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
  }
  private static func write(_ d: Data, _ u: URL) throws { try d.write(to: u, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]) }

  /* --- requests */

  func request(_ method: String, _ path: String, json: [String: Any]? = nil, signed: Bool = false, licenseId: String? = nil, keys: String? = nil) throws -> Response {
    let used = token.get
    let r = try send(method, path, json, signed, licenseId, keys)
    if r.status == 401, deviceId != nil, !path.hasPrefix("/v1/auth/"), try renew(used) { return try send(method, path, json, signed, licenseId, keys) }
    return r
  }

  /// A new session signed by the device key: no password needed.
  private func renew(_ used: String?) throws -> Bool {
    renewing.lock(); defer { renewing.unlock() }
    if token.get != used { return true }
    let r = try send("POST", "/v1/auth/device", nil, true, nil, nil)
    guard r.status == 200, let t = r.json["token"] as? String else { return false }
    token.set(t)
    return true
  }

  private func send(_ method: String, _ path: String, _ json: [String: Any]?, _ signed: Bool, _ licenseId: String?, _ keys: String?) throws -> Response {
    guard let url = URL(string: server + path) else { throw PdfError("Not a server address") }
    var q = URLRequest(url: url, timeoutInterval: path.hasPrefix("/v1/ai/") ? 180 : 30)
    q.httpMethod = method
    let body = try json.map { try JSONSerialization.data(withJSONObject: $0) }
    q.httpBody = body
    if body != nil { q.setValue("application/json", forHTTPHeaderField: "Content-Type") }
    if let t = token.get { q.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
    if signed { try signHeaders(method, path, body, licenseId, keys).forEach { q.setValue($1, forHTTPHeaderField: $0) } }
    let r = try Http.send(q, session: session)
    if let h = r.headers.value(forHTTPHeaderField: "Date"), let d = Self.httpDate.date(from: h) { skew.set(Int64(d.timeIntervalSince1970 * 1000) - nowMs()) }
    return Response(status: r.status, body: r.body, retryAfter: r.headers.value(forHTTPHeaderField: "Retry-After").flatMap { Int($0) })
  }

  private static let httpDate: DateFormatter = {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = TimeZone(identifier: "GMT")
    f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
    return f
  }()

  /// `keys`: the set of keys being registered, not the device's.
  private func signHeaders(_ method: String, _ path: String, _ body: Data?, _ licenseId: String?, _ keys: String?) throws -> [String: String] {
    let ts = String(nowMs() + skew.get)
    var bytes = [UInt8](repeating: 0, count: 16)
    guard SecRandomCopyBytes(kSecRandomDefault, 16, &bytes) == errSecSuccess else { throw PdfError("No randomness") }
    let nonce = Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    let canonical = [method, path, ts, nonce, licenseId ?? "", sha256Hex(body ?? Data())].joined(separator: "\n")
    var h = ["X-Timestamp": ts, "X-Nonce": nonce, "X-Signature": try DeviceKeys.signature(Data(canonical.utf8), keys ?? DeviceKeys.slot).base64EncodedString()]
    if keys == nil, let d = deviceId { h["X-Device-Id"] = d }
    if let l = licenseId { h["X-License-Id"] = l }
    return h
  }

  private func check(_ r: Response, _ what: String) throws -> Response {
    // The server holds off password guesses (login, adding a device) for a while.
    if r.status == 429, r.json["error"] as? String == "too_many_attempts" {
      throw HttpError(status: 429, message: "Too many wrong passwords: try again in \((((r.retryAfter ?? 60) + 59) / 60)) min")
    }
    if r.status >= 400 { throw HttpError(status: r.status, message: "\(what): HTTP \(r.status) \(String(decoding: r.body.prefix(200), as: UTF8.self))") }
    return r
  }

  /* --- session and registration */

  func login(_ email: String, _ password: String) throws {
    let u = String(sha256Hex(email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()).prefix(16))
    let answer: Response
    do { answer = try request("POST", "/v1/auth/login", json: ["email": email, "password": password]) } catch let e as URLError {
      if signedInBefore(u, password) { return goOffline(u) }
      throw e
    }
    // No answer from the book server itself: as without a network.
    if answer.status >= 500 || answer.status == 408 || answer.status == 429, signedInBefore(u, password) { return goOffline(u) }
    user.set(u)
    offline = false
    let r = try check(answer, "login")
    token.set(r.json["token"] as? String)
    let known = (Self.readJson(deviceFile)?["v"] as? NSNumber)?.intValue ?? 0
    if deviceId == nil || known < 3 { try register(password) } else { try DeviceKeys.ensure() }
    let published = try check(try request("GET", "/v1/license-key"), "license key").json["publicKey"] as? String ?? ""
    let stored = (try? String(contentsOf: keyFile, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let p = licenseKey ?? stored, p != published {
      throw PdfError(licenseKey != nil ? "The book server's license key is not the one this app trusts" : "The book server presented a different license key than before")
    }
    let v = try LicenseVerifier(published)
    if stored != published { try Self.write(Data(published.utf8), keyFile) }
    verifier.set(v)
    try remember(u, password)
  }

  private func goOffline(_ u: String) {
    user.set(u)
    offline = true
  }

  /* --- offline sign-in: the last user who signed in on this device, and a
     slow hash of the password (PBKDF2), checked when the server cannot be
     reached. Not the password. */

  /// PBKDF2-HMAC-SHA-256 (OWASP: 310 000 rounds or more). A file written
  /// before says no prf: SHA-1, as then.
  private static let rounds = 310_000
  private var loginFile: URL { dir.appendingPathComponent("login.json") }

  /// "p:" first, as on Android, whose PBKDF2 refuses an empty password.
  private static func passwordHash(_ password: String, _ salt: Data, _ rounds: Int, _ prf: String) -> String {
    var out = [UInt8](repeating: 0, count: 32)
    let text = "p:" + password
    let p = Array(text.utf8)
    let ok = salt.withUnsafeBytes { s in
      CCKeyDerivationPBKDF(CCPBKDFAlgorithm(kCCPBKDF2), text, p.count, s.bindMemory(to: UInt8.self).baseAddress, salt.count, CCPseudoRandomAlgorithm(prf == "sha256" ? kCCPRFHmacAlgSHA256 : kCCPRFHmacAlgSHA1), UInt32(rounds), &out, out.count)
    }
    return ok == kCCSuccess ? Data(out).base64EncodedString() : ""
  }

  private func remember(_ u: String, _ password: String) throws {
    var salt = [UInt8](repeating: 0, count: 16)
    guard SecRandomCopyBytes(kSecRandomDefault, salt.count, &salt) == errSecSuccess else { throw PdfError("No randomness") }
    let l: [String: Any] = ["user": u, "salt": Data(salt).base64EncodedString(), "rounds": Self.rounds, "prf": "sha256", "hash": Self.passwordHash(password, Data(salt), Self.rounds, "sha256")]
    try Self.write(try JSONSerialization.data(withJSONObject: l), loginFile)
  }

  /// This user signed in here last, with this password, and the device is registered and knows the license key.
  private func signedInBefore(_ u: String, _ password: String) -> Bool {
    guard deviceId != nil, verifier.get != nil, ((Self.readJson(deviceFile)?["v"] as? NSNumber)?.intValue ?? 0) >= 3,
          let l = Self.readJson(loginFile), l["user"] as? String == u, let salt = (l["salt"] as? String).flatMap({ Data(base64Encoded: $0) }),
          let rounds = (l["rounds"] as? NSNumber)?.intValue, let hash = l["hash"] as? String else { return false }
    let h = Self.passwordHash(password, salt, rounds, l["prf"] as? String ?? "sha1")
    return !h.isEmpty && Data(h.utf8).count == Data(hash.utf8).count && zip(h.utf8, hash.utf8).reduce(0) { $0 | ($1.0 ^ $1.1) } == 0
  }

  /// Registers new keys. The server asks for the password again (a session
  /// alone must not add a device): only while signing in, never kept.
  private func register(_ password: String) throws {
    let c = try check(try request("GET", "/v1/attestation/challenge"), "attestation challenge").json
    guard let challenge = c["challenge"] as? String else { throw PdfError("No challenge from the book server") }
    // New keys beside those in use, which stay until the server accepts the
    // new ones: a registration that fails (no network, refused, too many
    // devices) leaves the device as it was, its licenses too.
    let previous = DeviceKeys.slot, next = DeviceKeys.other()
    try DeviceKeys.generate(next)
    do {
      // Key attestation is Android's: on iOS the proof is App Attest, over the challenge and the keys.
      var body: [String: Any] = ["password": password, "name": "Apple \(UIDevice.current.model)", "signKey": try DeviceKeys.signPublicKey(next), "wrapKey": try DeviceKeys.wrapPublicKey(next)]
      if let old = deviceId { body["replaces"] = old }
      if (c["platform"] as? String ?? "off") != "off" {
        var p: [String: Any] = ["kind": "appattest", "challenge": challenge]
        do {
          let (id, attestation) = try Self.attest("\(challenge)|\(body["signKey"] ?? "")|\(body["wrapKey"] ?? "")")
          p["keyId"] = id
          p["attestation"] = attestation
        } catch { p["error"] = error.localizedDescription }
        body["platform"] = p
      }
      let r = try request("POST", "/v1/devices", json: body, signed: true, keys: next)
      if r.status == 403, r.json["error"] as? String == "password_required" { throw HttpError(status: 401, message: "Wrong password") }
      if r.status == 403 { throw HttpError(status: 403, message: "This device cannot open protected books: \((r.json["problems"] as? [String] ?? []).joined(separator: "; "))") }
      let answer = try check(r, "device registration").json
      guard let id = answer["deviceId"] as? String else { throw PdfError("The book server gave no device id") }
      // Accepted: these keys are the device's now.
      try Self.write(Data(next.utf8), Self.keysFile)
      DeviceKeys.slot = next
      let replaced = deviceId
      device.set(id)
      try? Self.write(try JSONSerialization.data(withJSONObject: ["deviceId": id, "attested": false, "v": 3] as [String: Any]), deviceFile)
      // A server that does not know `replaces` keeps the previous registration.
      // Signed by the new device: revoking takes the password, or another device of the user.
      if let old = replaced, answer["replaced"] as? Bool != true { _ = try? request("DELETE", "/v1/devices/\(old)", signed: true) }
      // The licenses' content keys were wrapped to the previous keys.
      for f in (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [] where f.lastPathComponent.hasPrefix("license-") && f.pathExtension == "json" {
        try? FileManager.default.removeItem(at: f)
      }
      DeviceKeys.reset(previous)
    } catch {
      if DeviceKeys.slot != next { DeviceKeys.reset(next) }
      throw error
    }
  }

  private static func attest(_ clientData: String) throws -> (String, String) {
    let s = DCAppAttestService.shared
    guard s.isSupported else { throw PdfError("App Attest is not available on this device") }
    let c = Data(clientData.utf8)
    let done = DispatchSemaphore(value: 0)
    let out = Locked<Result<(String, String), Error>>(.failure(PdfError("App Attest did not answer")))
    s.generateKey { id, e in
      guard let id = id else { out.set(.failure(e ?? PdfError("App Attest failed"))); done.signal(); return }
      s.attestKey(id, clientDataHash: Data(SHA256.hash(data: c))) { a, e in
        out.set(a.map { .success((id, $0.base64EncodedString())) } ?? .failure(e ?? PdfError("App Attest failed")))
        done.signal()
      }
    }
    _ = done.wait(timeout: .now() + 30)
    return try out.get.get()
  }

  /* --- licenses */

  /// The stored license of a book, per user (a hash of the email): on a shared
  /// phone, the next person to sign in does not read offline with the
  /// previous one's license.
  private func licenseFile(_ book: String) -> URL { dir.appendingPathComponent("license-u\(userHash)-\(SealedRangeSource.safe(book)).json") }
  func forgetLicense(_ book: String) { try? FileManager.default.removeItem(at: licenseFile(book)) }

  /// The user's books; without the server, those of the last time (of this user).
  func books() throws -> [[String: Any]] {
    let kept = dir.appendingPathComponent("books.json")
    func keptBooks() -> [[String: Any]]? {
      guard let k = Self.readJson(kept), !userHash.isEmpty, k["user"] as? String == userHash else { return nil }
      return k["books"] as? [[String: Any]]
    }
    let r: Response
    do { r = try request("GET", "/v1/books") } catch let e as URLError { if let k = keptBooks() { return k }; throw e }
    if r.status >= 500 || r.status == 408 || r.status == 429, let k = keptBooks() { return k }
    let list = try JSONSerialization.jsonObject(with: try check(r, "books").body) as? [[String: Any]] ?? []
    try Self.write(try JSONSerialization.data(withJSONObject: ["user": userHash, "books": list] as [String: Any]), kept)
    return list
  }

  private func tampering(_ r: Response) -> HttpError? {
    guard r.status == 403, r.json["error"] as? String == "tampering_detected" else { return nil }
    return HttpError(status: 403, message: "Protected books cannot be opened while debugging or hooking tools run (\((r.json["flags"] as? [String] ?? []).joined(separator: ", ")))")
  }

  /// The account's paid features (server/src/subscriptions.js): a signed,
  /// device-bound token, cached so a subscriber keeps their features offline.
  /// Online the server's answer is authoritative; offline (or on a 5xx) the
  /// last good token is kept until its `graceUntil` — a bounded cushion past
  /// the lease (never past the subscription's end) so a flaky network does not
  /// drop a paid feature at once — else the free tier.
  func subscription() throws -> [String: Any] {
    let file = dir.appendingPathComponent("subscription-u\(userHash).json")
    func kept() -> [String: Any]? {
      guard let s = Self.readJson(file), verifier.get?.verify(s) == true else { return nil }
      // Grace extends how long a cached token lasts offline; older tokens
      // without the field fall back to the plain lease.
      let until = (s["graceUntil"] as? NSNumber)?.int64Value ?? (s["expiresAt"] as? NSNumber)?.int64Value ?? 0
      return until > nowMs() ? s : nil
    }
    let free: [String: Any] = ["tier": "free", "features": ["drm": false, "signing": false], "expiresAt": 0, "graceUntil": 0, "subscriptionEndsAt": 0]
    let r: Response
    do { r = try request("GET", "/v1/subscription", signed: true) } catch is URLError { return kept() ?? free }
    if r.status >= 500 || r.status == 408 || r.status == 429, let k = kept() { return k }
    // An open server without the subscription overlay has no such route: the free tier.
    if r.status == 404 { return free }
    let doc = try JSONSerialization.jsonObject(with: try check(r, "subscription").body) as? [String: Any] ?? [:]
    // Trust only a correctly signed token; a tampered one is no better than none.
    guard verifier.get?.verify(doc) == true else { return kept() ?? free }
    try? Self.write(try JSONSerialization.data(withJSONObject: doc), file)
    return doc
  }

  // MARK: - trusted signing (server/private/signing.js)

  /// A signing certificate for `csrPem`: `{ certificate, chain, expiresAt }`. Needs the `signing` feature.
  func signingCertificate(_ csrPem: String) throws -> [String: Any] {
    try check(try request("POST", "/v1/signing/certificate", json: ["csr": csrPem], signed: true), "signing certificate").json
  }

  /// An RFC-3161 timestamp token (base64) for `hash` (the SHA-256 of the signature value); nil if the server has no TSA.
  func timestamp(_ hash: Data) throws -> String? {
    let r = try request("POST", "/v1/signing/timestamp", json: ["hash": hash.base64EncodedString()], signed: true)
    // An open server without the overlay has no TSA: the signature stays CAdES-BES.
    if r.status == 404 { return nil }
    return try check(r, "timestamp").json["timestamp"] as? String
  }

  /// The long-term-validation bundle (PAdES-LT): the CA chain and TSA leaf
  /// certificates, and the current CRL, as DER — what a signer embeds in a PDF
  /// DSS so the signature verifies offline after its short-lived cert expires.
  /// Nil if the server (an open one without the overlay) has no such route.
  func validationMaterial() throws -> (certs: [[UInt8]], crls: [[UInt8]])? {
    let r = try request("GET", "/v1/signing/validation")
    if r.status == 404 { return nil }
    let j = try check(r, "validation material").json
    func der(_ name: String) -> [[UInt8]] {
      (j[name] as? [Any])?.compactMap { ($0 as? String).flatMap { Data(base64Encoded: $0) }.map { [UInt8]($0) } } ?? []
    }
    return (der("certs"), der("crls"))
  }

  func license(_ book: String) throws -> [String: Any] {
    guard SealedRangeSource.isBookId(book) else { throw PdfError("Not a book id") }
    licensing.lock(); defer { licensing.unlock() }
    let file = licenseFile(book)
    if let stored = Self.readJson(file) {
      // For this book: a license of another one, renamed, is also signed.
      if verifier.get?.verify(stored) == true, stored["bookId"] as? String == book, let id = stored["licenseId"] as? String, ((stored["expiresAt"] as? NSNumber)?.int64Value ?? 0) - nowMs() > 3_600_000 {
        let status: Response?
        do { status = try request("POST", "/v1/licenses/\(id)/check", json: ["integrity": IntegrityCheck.collect()], signed: true) } catch is URLError { status = nil }
        if let s = status, let t = tampering(s) { throw t }
        let state = status?.status == 200 ? status?.json["status"] as? String ?? "" : ""
        if state == "active" { return stored }
        // No verdict on the license, as offline: no network, a server in
        // trouble, or something that answers in its place.
        let refused = status.map { (400...499).contains($0.status) && $0.status != 408 && $0.status != 429 } ?? false
        if state.isEmpty, !refused { return stored }
        // Refused (a server that no longer knows it, or this device): a new
        // license takes its place, if there is one.
        if !refused { try? FileManager.default.removeItem(at: file) }
      } else {
        try? FileManager.default.removeItem(at: file)
      }
    }
    guard let safe = book.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_."))) else { throw PdfError("Not a book") }
    func ask() throws -> Response { try request("POST", "/v1/books/\(safe)/license", json: ["integrity": IntegrityCheck.collect()], signed: true) }
    let r = try ask()
    if r.status == 401, deviceId != nil {
      // The server no longer knows this device (revoked, or its data reset):
      // registering again takes the password, so the reader signs in again,
      // and then this device registers anew.
      try? FileManager.default.removeItem(at: deviceFile)
      device.set(nil)
      throw HttpError(status: 401, message: "This device is no longer registered: sign in again")
    }
    if let t = tampering(r) { throw t }
    switch r.status {
    case 404: throw HttpError(status: 404, message: "Your access to this book has ended")
    case 403 where r.json["error"] as? String == "device_not_trusted":
      throw HttpError(status: 403, message: "This device cannot open protected books: \((r.json["problems"] as? [String] ?? []).joined(separator: "; "))")
    case 403: throw HttpError(status: 403, message: "The rental of this book has ended")
    case 409: throw HttpError(status: 409, message: "This book is already open on the maximum number of devices")
    default: break
    }
    let l = try check(r, "license").json
    guard verifier.get?.verify(l) == true, l["bookId"] as? String == book else { throw PdfError("The license is not signed by the book server") }
    try Self.write(r.body, file)
    return l
  }

  func sealedChunks(_ book: String, _ licenseId: String, _ from: Int, _ count: Int) throws -> Data {
    guard SealedRangeSource.isBookId(book) else { throw PdfError("Not a book id") }
    func get() throws -> Response { try request("GET", "/v1/books/\(book)/chunks?from=\(from)&count=\(count)", signed: true, licenseId: licenseId) }
    for _ in 0..<3 {
      let r = try get()
      guard r.status == 429, let wait = r.retryAfter, wait <= 5 else { return try check(r, "chunks").body }
      Thread.sleep(forTimeInterval: Double(wait))
    }
    return try check(try get(), "chunks").body
  }
}
