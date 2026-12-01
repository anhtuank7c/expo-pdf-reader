import XCTest
@testable import ExpoPdfReader

/// What the sync sends and keeps. The answers of the server are made up.
final class SyncTests: XCTestCase {
  private let store = AnnotationStore.shared
  private let doc = "book:" + UUID().uuidString

  private final class Server: SyncClient {
    let serverUrl = "test"
    let userKey = UUID().uuidString
    var bodies: [[String: Any]] = []
    var ids: [[String]] { bodies.map { ($0["annotations"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String } } }
    func request(_ method: String, _ path: String, json: [String: Any]?) throws -> (status: Int, body: Data) {
      let sent = try JSONSerialization.data(withJSONObject: json ?? [:])
      XCTAssertLessThan(sent.count, 8_000_000)
      bodies.append(json ?? [:])
      return (200, Data(#"{"now":9}"#.utf8))
    }
  }
  private func bits(_ pages: Int...) -> BitSet {
    var b = BitSet()
    pages.forEach { b.set($0) }
    return b
  }
  private func at(_ t: Int64, _ read: BitSet, page: Int = 1) -> AnnotationStore.Progress {
    AnnotationStore.Progress(doc: doc, page: page, pageCount: 30, read: read, updatedAt: t)
  }
  private func note(_ text: String) throws -> AnnotationStore.Annotation {
    try store.put(try AnnotationStore.fromMap(["id": "", "doc": doc, "page": 0, "kind": "note", "note": text]))
  }
  private func unsent() -> Bool { store.dirty().progress.contains { $0.doc == doc } }
  private var ahead: Int64 { AnnotationStore.now() + 3_600_000 }

  override func setUpWithError() throws {
    let d = store.dirty()
    try store.markSent(d.annotations, d.progress)
  }
  override func tearDownWithError() throws {
    let d = store.dirty()
    try store.markSent(d.annotations, d.progress)
  }

  func testTheServerIsToldTheTimeOfThisPhone() throws {
    let server = Server()
    _ = try AnnotationSync.sync(client: server, store: store)
    let t = try XCTUnwrap(AnnotationStore.int64(server.bodies[0]["sentAt"]))
    XCTAssertLessThan(abs(AnnotationStore.now() - t), 10_000)
  }

  func testLargeChangesAreSentInSeveralRequests() throws {
    let ids = try (1...5).map { _ in try note(String(repeating: "ữ", count: 400_000)).id }
    let server = Server()
    let r = try AnnotationSync.sync(client: server, store: store)
    XCTAssertEqual(server.ids.flatMap { $0 }.sorted(), ids.sorted())
    XCTAssertGreaterThan(server.bodies.count, 1)
    XCTAssertEqual(r["sent"] as? Int, 5)
    XCTAssertTrue(store.dirty().annotations.isEmpty)
  }

  func testOneThatNoServerTakesDoesNotStopTheOthers() throws {
    let small = try note("small"), huge = try note(String(repeating: "\"", count: 1_100_000))
    let server = Server()
    let r = try AnnotationSync.sync(client: server, store: store)
    XCTAssertEqual(server.ids, [[small.id]])
    XCTAssertEqual(r["refused"] as? [[String: String]], [["id": huge.id, "reason": "too_large"]])
    XCTAssertEqual(store.dirty().annotations.map(\.id), [huge.id])
    // Its deletion gets through, without what was in it.
    try store.delete(huge.id)
    let second = Server()
    XCTAssertEqual(try AnnotationSync.sync(client: second, store: store)["sent"] as? Int, 1)
    XCTAssertLessThan(try JSONSerialization.data(withJSONObject: second.bodies[0]).count, 10_000)
    XCTAssertTrue(store.dirty().annotations.isEmpty)
  }

  func testARowOver2MBIsReadWholeAndDoesNotStopTheOthers() throws {
    let text = String(repeating: "aữ😀", count: 400_000)
    let small = try note("small"), huge = try note(text)
    XCTAssertTrue(store.get(huge.id)?.note == text)
    let server = Server()
    let r = try AnnotationSync.sync(client: server, store: store)
    XCTAssertEqual(server.ids, [[small.id]])
    XCTAssertEqual(r["refused"] as? [[String: String]], [["id": huge.id, "reason": "too_large"]])
    try store.delete(huge.id)
  }

  /// Sent when the clock was ahead, and put right since: it must not hide what others do now.
  func testWhatWasSentInTheFutureDoesNotHideWhatIsNewer() throws {
    let now = AnnotationStore.now()
    try store.saveProgress(at(ahead, bits(3), page: 3), dirty: false)
    try store.applyRemote([], [at(now, bits(3, 8), page: 8)])
    XCTAssertEqual(store.progress(doc), at(now, bits(3, 8), page: 8))
    XCTAssertFalse(unsent())
    var a = try AnnotationStore.fromMap(["id": UUID().uuidString, "doc": doc, "page": 0, "kind": "note", "note": "old"])
    a.updatedAt = ahead
    try store.applyRemote([a], [])
    a.note = "new"
    a.updatedAt = now
    try store.applyRemote([a], [])
    XCTAssertEqual(store.get(a.id)?.note, "new")
  }

  func testWhatIsUnsentIsKeptEvenInTheFuture() throws {
    try store.saveProgress(at(ahead, bits(3), page: 3))
    try store.applyRemote([], [at(AnnotationStore.now(), bits(3), page: 8)])
    XCTAssertEqual(store.progress(doc)?.page, 3)
    XCTAssertTrue(unsent())
  }
}
