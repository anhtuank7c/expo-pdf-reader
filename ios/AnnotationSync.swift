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
 *   POST /v1/annotations/sync { since, sentAt, annotations, progress }
 *     → { now, annotations, progress, refused }   (what changed on the server since `since`)
 *
 * Both sides keep the newer `updatedAt`, deletions travel as tombstones, and
 * pages read anywhere stay read. `sentAt` is this phone's clock: the server
 * allows for one that is off. What the server refuses stays unsent, and is
 * reported. Apps with their own backend can do the same
 * with `exportAnnotations` / `importAnnotations` instead.
 */
enum AnnotationSync {
  private static let batch = 500
  /// The server takes 8 MB at once, half of it here for the annotations and half for the progress.
  private static let batchBytes = 3 << 20
  /// More than any annotation the server takes (256 K characters). One of these would stop all the others.
  private static let maxBytes = 2 << 20

  private static func bytes(_ o: [String: Any]) throws -> Int { try JSONSerialization.data(withJSONObject: o).count }

  /// `items` in the order given, as many at a time as one request takes.
  private static func batches<T>(_ items: [T], _ json: (T) -> [String: Any]) throws -> [[(item: T, json: [String: Any])]] {
    var out: [[(item: T, json: [String: Any])]] = []
    var size = 0
    for x in items {
      let o = json(x)
      let n = try bytes(o)
      if out.isEmpty || out[out.count - 1].count >= batch || size + n > batchBytes {
        out.append([])
        size = 0
      }
      out[out.count - 1].append((x, o))
      size += n
    }
    return out
  }

  /// Blocking: not on the main thread.
  static func sync(client: SyncClient, store: AnnotationStore) throws -> [String: Any] {
    let key = "sync:\(client.serverUrl):\(client.userKey)"
    var since = store.meta(key).flatMap { Int64($0) } ?? 0
    let (changed, progress) = store.dirty()
    var sent = 0
    var received = 0
    var refused: [[String: String]] = []
    var annotations: [AnnotationStore.Annotation] = []
    for var a in changed {
      if try bytes(AnnotationStore.toJson(a)) > maxBytes {
        guard a.deleted else {
          refused.append(["id": a.id, "reason": "too_large"])
          continue
        }
        // Its deletion needs nothing of what is in it.
        a.rects = []
        a.text = ""
        a.note = ""
        a.strokes = []
      }
      annotations.append(a)
    }
    let batchesA = try batches(annotations, AnnotationStore.toJson)
    let batchesP = try batches(progress, AnnotationStore.progressToJson)
    var serverNow = since
    // Send in batches; the first answer also carries what changed elsewhere.
    var i = 0
    repeat {
      let a = i < batchesA.count ? batchesA[i] : []
      let p = i < batchesP.count ? batchesP[i] : []
      let r = try client.request("POST", "/v1/annotations/sync", json: [
        "since": since, "sentAt": nowMs(), "annotations": a.map(\.json), "progress": p.map(\.json),
      ])
      if r.status != 200 { throw AnnotationError("Annotation sync failed (HTTP \(r.status))", status: r.status) }
      let res = try AnnotationStore.jsonToMap(r.body)
      guard let now = AnnotationStore.int64(res["now"]) else { throw AnnotationError("Annotation sync failed (no time in the answer)") }
      let no = (res["refused"] as? [[String: Any]] ?? []).compactMap { r in
        (r["id"] as? String).map { ["id": $0, "reason": r["reason"] as? String ?? ""] }
      }
      let ids = Set(no.compactMap { $0["id"] })
      let keptA = a.map(\.item).filter { !ids.contains($0.id) }, keptP = p.map(\.item).filter { !ids.contains("progress:" + $0.doc) }
      try store.markSent(keptA, keptP)
      sent += keptA.count + keptP.count
      refused += no
      received += try store.applyRemote(
        (res["annotations"] as? [[String: Any]] ?? []).map(AnnotationStore.fromJson),
        (res["progress"] as? [[String: Any]] ?? []).map(AnnotationStore.progressFromJson))
      serverNow = now
      since = serverNow
      i += 1
    } while i < max(batchesA.count, batchesP.count)
    try store.setMeta(key, String(serverNow))
    return ["sent": sent, "received": received, "at": Double(serverNow), "refused": refused]
  }
}
