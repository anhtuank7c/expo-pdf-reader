package expo.modules.pdfreader

import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

/** Thrown by [PdfCache]; [code] is a short tag the JS side branches on. */
class CacheException(message: String, val code: String) : Exception(message)

/**
 * A disk cache of whole remote PDFs, for offline reading. Opt-in: a `{ uri }`
 * source with `cache` set is downloaded once and read from the copy after;
 * without `cache` the reader still streams by ranges (HttpRangeSource) and
 * keeps nothing.
 *
 * `'session'` copies are cleared the next time the app starts; `'persistent'`
 * copies are kept across launches. The cache lives under the app cache dir,
 * which Android excludes from auto-backup and may purge under storage
 * pressure. `maxAgeMs` revalidates with the server (`ETag` / `Last-Modified`);
 * offline, the stored copy is served and the open is marked stale.
 */
class PdfCache(private val root: File) {
  init {
    root.mkdirs()
    if (pruned.compareAndSet(false, true)) pruneSession()
  }

  data class Resolved(val path: String, val isStale: Boolean)

  // MARK: keys and metadata

  /**
   * A stable id for a source. `cacheKey` wins (for signed URLs and rotating
   * tokens); otherwise the URL and headers, hashed so no secret is readable.
   */
  fun key(url: String, headers: Map<String, String>, cacheKey: String?): String {
    if (!cacheKey.isNullOrEmpty()) return "k_" + SecureClient.sha256Hex(cacheKey.toByteArray()).take(40)
    val h = headers.toSortedMap().entries.joinToString("\n") { "${it.key}:${it.value}" }
    return "u_" + SecureClient.sha256Hex("$url\n$h".toByteArray()).take(40)
  }
  private fun file(key: String) = File(root, "$key.pdf")
  private fun metaFile(key: String) = File(root, "$key.json")

  private fun readMeta(key: String): JSONObject? = try {
    metaFile(key).takeIf { it.exists() }?.let { JSONObject(it.readText()) }
  } catch (e: Exception) {
    null
  }
  private fun writeMeta(key: String, meta: JSONObject) = metaFile(key).writeText(meta.toString())

  /** Clears every `'session'` copy (once per process, at first use). */
  private fun pruneSession() {
    root.listFiles { _, name -> name.endsWith(".json") }?.forEach { f ->
      val key = f.name.removeSuffix(".json")
      if (readMeta(key)?.optString("cache") == "session") evict(key)
    }
  }

  // MARK: public API

  /**
   * The local file for a source, downloading or revalidating as needed.
   * `isStale` is true when the server could not be reached and a stored copy
   * was served. Throws `network-error` when there is no copy and no network,
   * `invalid-pdf` when the response is not a PDF.
   */
  fun ensure(
    url: String,
    headers: Map<String, String>,
    cache: String,
    maxAgeMs: Double?,
    cacheKey: String?,
    id: String? = null,
    onProgress: ((Long, Long) -> Unit)? = null,
  ): Resolved {
    val key = key(url, headers, cacheKey)
    val file = file(key)
    val taskId = id ?: key

    if (file.exists()) {
      val meta = readMeta(key) ?: JSONObject()
      val validatedAt = meta.optDouble("validatedAtMs", 0.0)
      val fresh = maxAgeMs == null || System.currentTimeMillis() - validatedAt < maxAgeMs
      if (fresh) return Resolved(file.absolutePath, false)
      // Stale by age: ask the server whether it changed.
      val cond = HashMap(headers)
      meta.optString("etag").takeIf { it.isNotEmpty() }?.let { cond["If-None-Match"] = it }
      meta.optString("lastModified").takeIf { it.isNotEmpty() }?.let { cond["If-Modified-Since"] = it }
      try {
        when (val r = fetch(url, cond, taskId, onProgress)) {
          is Fetched.NotModified -> {
            meta.put("validatedAtMs", System.currentTimeMillis().toDouble())
            writeMeta(key, meta)
            return Resolved(file.absolutePath, false)
          }
          is Fetched.Ok -> {
            store(r.temp, file, key, url, r.etag, r.lastModified, r.size, cache)
            return Resolved(file.absolutePath, false)
          }
        }
      } catch (e: CacheException) {
        if (e.code == "network-error") return Resolved(file.absolutePath, true) // offline
        throw e
      }
    }

    // No copy: must download.
    val r = fetch(url, headers, taskId, onProgress)
    if (r !is Fetched.Ok) throw CacheException("The server reported no change but nothing is cached", "http-error")
    store(r.temp, file, key, url, r.etag, r.lastModified, r.size, cache)
    return Resolved(file.absolutePath, false)
  }

  /** Prefetch for offline reading (`PdfCache.download`), returning the entry. */
  fun download(
    url: String,
    headers: Map<String, String>,
    cache: String,
    maxAgeMs: Double?,
    cacheKey: String?,
    id: String,
    onProgress: (Long, Long) -> Unit,
  ): Map<String, Any?> {
    val resolved = ensure(url, headers, cache, maxAgeMs, cacheKey, id, onProgress)
    val meta = readMeta(key(url, headers, cacheKey)) ?: JSONObject()
    return mapOf(
      "filePath" to resolved.path,
      "byteSize" to meta.optLong("byteSize", File(resolved.path).length()),
      "cache" to (meta.optString("cache").takeIf { it.isNotEmpty() } ?: cache),
      "validatedAtMs" to meta.optDouble("validatedAtMs", 0.0),
      "isStale" to resolved.isStale,
    )
  }

  fun cancel(id: String) {
    cancelled.add(id)
    tasks[id]?.let { try { it.disconnect() } catch (_: Exception) {} }
  }

  fun evict(key: String) {
    file(key).delete()
    metaFile(key).delete()
  }
  /** Evicts by the same source a view or `download` names. */
  fun evict(url: String, headers: Map<String, String>, cacheKey: String?) = evict(key(url, headers, cacheKey))
  fun clear() {
    root.listFiles()?.forEach { it.delete() }
  }

  // MARK: download

  private fun store(temp: File, file: File, key: String, url: String, etag: String?, lastModified: String?, size: Long, cache: String) {
    if (!isPdf(temp)) {
      temp.delete()
      evict(key)
      throw CacheException("The response is not a PDF", "invalid-pdf")
    }
    file.delete()
    if (!temp.renameTo(file)) {
      temp.copyTo(file, overwrite = true)
      temp.delete()
    }
    val now = System.currentTimeMillis().toDouble()
    writeMeta(
      key,
      JSONObject()
        .put("url", url)
        .put("etag", etag ?: "")
        .put("lastModified", lastModified ?: "")
        .put("byteSize", size)
        .put("cache", cache)
        .put("validatedAtMs", now)
        .put("downloadedAtMs", now),
    )
  }

  private fun isPdf(f: File): Boolean = try {
    f.inputStream().use { input ->
      val head = ByteArray(5)
      var off = 0
      while (off < head.size) {
        val n = input.read(head, off, head.size - off)
        if (n < 0) break
        off += n
      }
      off == head.size && head.contentEquals("%PDF-".toByteArray())
    }
  } catch (e: Exception) {
    false
  }

  private sealed class Fetched {
    object NotModified : Fetched()
    class Ok(val temp: File, val etag: String?, val lastModified: String?, val size: Long) : Fetched()
  }

  /** A blocking streamed download to a temp file (never on the main thread). */
  private fun fetch(url: String, headers: Map<String, String>, id: String, onProgress: ((Long, Long) -> Unit)?): Fetched {
    cancelled.remove(id)
    val conn = try {
      (URL(url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 15_000
        readTimeout = 60_000
        requestMethod = "GET"
        headers.forEach { (k, v) -> setRequestProperty(k, v) }
      }
    } catch (e: Exception) {
      throw CacheException(e.message ?: "Could not reach the server", "network-error")
    }
    tasks[id] = conn
    try {
      val status = try {
        conn.responseCode
      } catch (e: IOException) {
        if (cancelled.contains(id)) throw CacheException("Download cancelled", "cancelled")
        throw CacheException(e.message ?: "No network connection", "network-error")
      }
      if (status == HttpURLConnection.HTTP_NOT_MODIFIED) return Fetched.NotModified
      if (status !in 200..299) throw CacheException("HTTP $status", "http-error")

      val total = conn.contentLengthLong
      val temp = File.createTempFile("pdfdl-", ".pdf", root)
      var loaded = 0L
      try {
        conn.inputStream.use { input ->
          temp.outputStream().use { out ->
            val buf = ByteArray(64 * 1024)
            while (true) {
              if (cancelled.contains(id)) throw CacheException("Download cancelled", "cancelled")
              val n = input.read(buf)
              if (n < 0) break
              out.write(buf, 0, n)
              loaded += n
              onProgress?.invoke(loaded, total)
            }
          }
        }
      } catch (e: CacheException) {
        temp.delete(); throw e
      } catch (e: IOException) {
        temp.delete()
        if (cancelled.contains(id)) throw CacheException("Download cancelled", "cancelled")
        throw CacheException(e.message ?: "The download failed", "network-error")
      }
      return Fetched.Ok(temp, conn.getHeaderField("ETag"), conn.getHeaderField("Last-Modified"), if (loaded > 0) loaded else temp.length())
    } finally {
      tasks.remove(id)
      cancelled.remove(id)
      try { conn.disconnect() } catch (_: Exception) {}
    }
  }

  companion object {
    private val pruned = AtomicBoolean(false)
    private val tasks = ConcurrentHashMap<String, HttpURLConnection>()
    private val cancelled: MutableSet<String> = ConcurrentHashMap.newKeySet()

    /** The cache under an app cache dir (excluded from backup, may be purged). */
    fun of(cacheDir: File) = PdfCache(File(cacheDir, "pdf-cache"))
  }
}
