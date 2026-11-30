package expo.modules.pdfreader

import org.json.JSONArray
import org.json.JSONObject

/**
 * Backs up the reader's annotations and reading progress to the user's
 * profile on the sample server, and brings back what other devices saved:
 *
 *   POST /v1/annotations/sync { since, annotations, progress }
 *     → { now, annotations, progress }   (what changed on the server since `since`)
 *
 * Both sides keep the newer `updatedAt`, deletions travel as tombstones, and
 * pages read anywhere stay read. Apps with their own backend can do the same
 * with `exportAnnotations` / `importAnnotations` instead.
 */
object AnnotationSync {
  private const val BATCH = 500

  fun sync(client: SecureClient, store: AnnotationStore): Map<String, Any> {
    val key = "sync:${client.serverUrl}:${client.userKey}"
    var since = store.meta(key)?.toLongOrNull() ?: 0L
    val (annotations, progress) = store.dirty()
    var sent = 0
    var received = 0
    var serverNow = since
    // Send in batches; the first answer also carries what changed elsewhere.
    var i = 0
    do {
      val a = annotations.drop(i).take(BATCH)
      val p = progress.drop(i).take(BATCH)
      val body = JSONObject()
        .put("since", since)
        .put("annotations", JSONArray(a.map(AnnotationStore::toJson)))
        .put("progress", JSONArray(p.map(AnnotationStore::progressToJson)))
      val r = client.request("POST", "/v1/annotations/sync", body)
      if (r.status != 200) throw SecureClient.HttpError(r.status, "Annotation sync failed (HTTP ${r.status})")
      val res = r.json()
      store.markSent(a, p)
      sent += a.size + p.size
      val ra = res.optJSONArray("annotations") ?: JSONArray()
      val rp = res.optJSONArray("progress") ?: JSONArray()
      received += store.applyRemote(
        (0 until ra.length()).map { AnnotationStore.fromJson(ra.getJSONObject(it)) },
        (0 until rp.length()).map { AnnotationStore.progressFromJson(rp.getJSONObject(it)) },
      )
      serverNow = res.getLong("now")
      since = serverNow
      i += BATCH
    } while (i < maxOf(annotations.size, progress.size))
    store.setMeta(key, serverNow.toString())
    return mapOf("sent" to sent, "received" to received, "at" to serverNow.toDouble())
  }
}
