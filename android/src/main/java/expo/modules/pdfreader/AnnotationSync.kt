package expo.modules.pdfreader

import org.json.JSONArray
import org.json.JSONObject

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
object AnnotationSync {
  private const val BATCH = 500
  /** The server takes 8 MB at once, half of it here for the annotations and half for the progress. */
  private const val BATCH_BYTES = 3 shl 20
  /** More than any annotation the server takes (256 K characters). One of these would stop all the others. */
  private const val MAX_BYTES = 2 shl 20

  /** [items] in the order given, as many at a time as one request takes. */
  private fun <T> batches(items: List<T>, json: (T) -> JSONObject): List<List<Pair<T, JSONObject>>> {
    val out = mutableListOf<MutableList<Pair<T, JSONObject>>>()
    var size = 0
    for (x in items) {
      val o = json(x)
      val n = o.toString().toByteArray().size
      if (out.isEmpty() || out.last().size >= BATCH || size + n > BATCH_BYTES) {
        out += mutableListOf<Pair<T, JSONObject>>()
        size = 0
      }
      out.last() += x to o
      size += n
    }
    return out
  }

  fun sync(client: SecureClient, store: AnnotationStore) = sync("sync:${client.serverUrl}:${client.userKey}", store) { body ->
    val r = client.request("POST", "/v1/annotations/sync", body)
    if (r.status != 200) throw SecureClient.HttpError(r.status, "Annotation sync failed (HTTP ${r.status})")
    r.json()
  }

  /** `key`: where the time of the last sync is kept. `post`: the body's answer from the server. */
  internal fun sync(key: String, store: AnnotationStore, post: (JSONObject) -> JSONObject): Map<String, Any> {
    var since = store.meta(key)?.toLongOrNull() ?: 0L
    val (changed, progress) = store.dirty(MAX_BYTES)
    var sent = 0
    var received = 0
    val refused = mutableListOf<Map<String, String>>()
    val tooLarge = { a: AnnotationStore.Annotation ->
      // Its deletion needs nothing of what is in it.
      if (!a.deleted) refused += mapOf("id" to a.id, "reason" to "too_large")
      a.takeIf { it.deleted }?.copy(rects = emptyList(), text = "", note = "", strokes = emptyList())
    }
    val annotations = store.dirtyOver(MAX_BYTES).mapNotNull(tooLarge) + changed.mapNotNull { a ->
      if (AnnotationStore.toJson(a).toString().toByteArray().size <= MAX_BYTES) return@mapNotNull a
      tooLarge(a)
    }
    val batchesA = batches(annotations, AnnotationStore::toJson)
    val batchesP = batches(progress, AnnotationStore::progressToJson)
    var serverNow = since
    // Send in batches; the first answer also carries what changed elsewhere.
    var i = 0
    do {
      val a = batchesA.getOrElse(i) { emptyList() }
      val p = batchesP.getOrElse(i) { emptyList() }
      val body = JSONObject()
        .put("since", since)
        .put("sentAt", System.currentTimeMillis())
        .put("annotations", JSONArray(a.map { it.second }))
        .put("progress", JSONArray(p.map { it.second }))
      val res = post(body)
      val no = res.optJSONArray("refused") ?: JSONArray()
      val refusedNow = (0 until no.length()).mapNotNull { no.optJSONObject(it) }.filter { it.has("id") }
        .map { mapOf("id" to it.getString("id"), "reason" to it.optString("reason")) }
      val ids = refusedNow.map { it["id"] }.toSet()
      val keptA = a.map { it.first }.filter { it.id !in ids }
      val keptP = p.map { it.first }.filter { "progress:" + it.doc !in ids }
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
      i++
    } while (i < maxOf(batchesA.size, batchesP.size))
    store.setMeta(key, serverNow.toString())
    return mapOf("sent" to sent, "received" to received, "at" to serverNow.toDouble(), "refused" to refused)
  }
}
