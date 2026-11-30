package expo.modules.pdfreader

import org.json.JSONArray
import org.json.JSONObject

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
object AnnotationSync {
  private const val BATCH = 500

  fun sync(client: SecureClient, store: AnnotationStore) = sync("sync:${client.serverUrl}:${client.userKey}", store) { body ->
    val r = client.request("POST", "/v1/annotations/sync", body)
    if (r.status != 200) throw SecureClient.HttpError(r.status, "Annotation sync failed (HTTP ${r.status})")
    r.json()
  }

  /** `key`: where the time of the last sync is kept. `post`: the body's answer from the server. */
  internal fun sync(key: String, store: AnnotationStore, post: (JSONObject) -> JSONObject): Map<String, Any> {
    var since = store.meta(key)?.toLongOrNull() ?: 0L
    val (annotations, progress) = store.dirty()
    var sent = 0
    var received = 0
    val refused = mutableListOf<Map<String, String>>()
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
      val res = post(body)
      val no = res.optJSONArray("refused") ?: JSONArray()
      val refusedNow = (0 until no.length()).mapNotNull { no.optJSONObject(it) }.filter { it.has("id") }
        .map { mapOf("id" to it.getString("id"), "reason" to it.optString("reason")) }
      val ids = refusedNow.map { it["id"] }.toSet()
      val keptA = a.filter { it.id !in ids }
      val keptP = p.filter { "progress:" + it.doc !in ids }
      store.markSent(keptA, keptP)
      sent += keptA.size + keptP.size
      refused += refusedNow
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
    return mapOf("sent" to sent, "received" to received, "at" to serverNow.toDouble(), "refused" to refused)
  }
}
