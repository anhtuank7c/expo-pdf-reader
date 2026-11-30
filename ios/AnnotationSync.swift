import Foundation

/// What the sync needs of the book server's client (SecureClient).
protocol SyncClient {
  var serverUrl: String { get }
  var userKey: String { get }
  func request(_ method: String, _ path: String, json: [String: Any]?) throws -> (status: Int, body: Data)
}

/**
 * Backs up the reader's annotations and reading progress to the user's
 * profile on the sample server, and brings back what other devices saved:
 *
 *   POST /v1/annotations/sync { since, annotations, progress }
 *     → { now, annotations, progress, refused }   (what changed on the server since `since`)
 *
 * Both sides keep the newer `updatedAt`, deletions travel as tombstones, and
 * pages read anywhere stay read. What the server refuses stays unsent, and is
 * reported. Apps with their own backend can do the same
 * with `exportAnnotations` / `importAnnotations` instead.
 */
enum AnnotationSync {
  private static let batch = 500

  /// Blocking: not on the main thread.
  static func sync(client: SyncClient, store: AnnotationStore) throws -> [String: Any] {
    let key = "sync:\(client.serverUrl):\(client.userKey)"
    var since = store.meta(key).flatMap { Int64($0) } ?? 0
    let (annotations, progress) = store.dirty()
    var sent = 0
    var received = 0
    var refused: [[String: String]] = []
    var serverNow = since
    // Send in batches; the first answer also carries what changed elsewhere.
    var i = 0
    repeat {
      let a = Array(annotations.dropFirst(i).prefix(batch))
      let p = Array(progress.dropFirst(i).prefix(batch))
      let r = try client.request("POST", "/v1/annotations/sync", json: [
        "since": since, "annotations": a.map(AnnotationStore.toJson), "progress": p.map(AnnotationStore.progressToJson),
      ])
      if r.status != 200 { throw AnnotationError("Annotation sync failed (HTTP \(r.status))", status: r.status) }
      let res = try AnnotationStore.jsonToMap(r.body)
      guard let now = AnnotationStore.int64(res["now"]) else { throw AnnotationError("Annotation sync failed (no time in the answer)") }
      let no = (res["refused"] as? [[String: Any]] ?? []).compactMap { r in
        (r["id"] as? String).map { ["id": $0, "reason": r["reason"] as? String ?? ""] }
      }
      let ids = Set(no.compactMap { $0["id"] })
      let keptA = a.filter { !ids.contains($0.id) }, keptP = p.filter { !ids.contains("progress:" + $0.doc) }
      try store.markSent(keptA, keptP)
      sent += keptA.count + keptP.count
      refused += no
      received += try store.applyRemote(
        (res["annotations"] as? [[String: Any]] ?? []).map(AnnotationStore.fromJson),
        (res["progress"] as? [[String: Any]] ?? []).map(AnnotationStore.progressFromJson))
      serverNow = now
      since = serverNow
      i += batch
    } while i < max(annotations.count, progress.count)
    try store.setMeta(key, String(serverNow))
    return ["sent": sent, "received": received, "at": Double(serverNow), "refused": refused]
  }
}
