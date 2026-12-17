package expo.modules.pdfreader

import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.util.LruCache
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.PriorityBlockingQueue
import java.util.concurrent.atomic.AtomicLong

/**
 * One background thread that owns the document: it opens it, renders pages
 * and tiles in priority order, and closes it.
 *
 * The view says what it wants on every frame ([want]); a request that is no
 * longer wanted when its turn comes is dropped without rendering, so a fast
 * fling never queues up dozens of stale pages. Finished bitmaps go to an LRU
 * limited in bytes, and the view is told to redraw.
 */
class PageRenderer(
  private val onRendered: () -> Unit,
  /** First failure of a page in a row: (page, message). */
  private val onPageError: (Int, String) -> Unit = { _, _ -> },
  /** A page turned out to have another size than its estimate (ranged sources): lay out again. */
  private val onSizesChanged: () -> Unit = {},
) {
  /** A page that could not be rendered, and when to try again. */
  class Failure(val attempts: Int, val retryAt: Long, val message: String)
  val failures = ConcurrentHashMap<Int, Failure>()

  /** What to draw: a whole page at a width, or a tile of a page drawn at a width. */
  data class Key(val page: Int, val pageWidth: Int, val tileX: Int = -1, val tileY: Int = -1, val tileSize: Int = 0) {
    val isTile get() = tileX >= 0
  }

  private class Task(val priority: Int, val seq: Long, val key: Key?, val run: () -> Unit) : Comparable<Task> {
    override fun compareTo(other: Task) =
      if (priority != other.priority) priority.compareTo(other.priority) else seq.compareTo(other.seq)
  }

  private val queue = PriorityBlockingQueue<Task>()
  private val seq = AtomicLong()
  private val queued = ConcurrentHashMap.newKeySet<Key>()
  @Volatile private var wanted: Set<Key> = emptySet()
  /** The part of [wanted] on screen: never evicted to make room for a prefetch. */
  @Volatile private var essential: Set<Key> = emptySet()
  @Volatile var document: ReaderDocument? = null
    private set
  @Volatile private var closed = false
  private val main = Handler(Looper.getMainLooper())

  // Pages and tiles, counted as 4 bytes a pixel (also hardware bitmaps, whose
  // memory is on the GPU). At least 1/8 of the heap, grown in [want] so that
  // what is on screen plus a few neighbors always fits, at most 1/3 of the heap.
  private val minBytes = (Runtime.getRuntime().maxMemory() / 8).toInt().coerceIn(24 shl 20, 96 shl 20)
  private val maxBytes = (Runtime.getRuntime().maxMemory() / 3).toInt().coerceAtLeast(minBytes)
  val cache = object : LruCache<Key, Bitmap>(minBytes) {
    override fun sizeOf(key: Key, value: Bitmap) = value.width * value.height * 4
  }

  /* Thumbnails: decoded small JPEGs (RGB_565, ~0.2 MB each), read and written
     on their own thread so the PDFium thread only renders. */
  val thumbCache = object : LruCache<Int, Bitmap>(16 shl 20) {
    override fun sizeOf(key: Int, value: Bitmap) = value.byteCount
  }
  private val io = Executors.newSingleThreadExecutor { Thread(it, "pdf-thumbs").apply { priority = Thread.NORM_PRIORITY - 1 } }
  private val thumbLoading = ConcurrentHashMap.newKeySet<Int>()

  /** Work for the thumbnail thread; dropped once the reader is closed. */
  private fun runIo(body: () -> Unit) {
    if (closed) return
    try {
      io.execute { if (!closed) body() }
    } catch (_: java.util.concurrent.RejectedExecutionException) {
    }
  }

  /**
   * Shows the stored thumbnail of `page` while its page renders, if there is
   * one. With `render` (the minimap), a page never seen is rendered small for
   * it, after everything the screen needs.
   */
  fun wantThumb(page: Int, render: Boolean = false) {
    val doc = document ?: return
    if (closed || thumbCache.get(page) != null || !thumbLoading.add(page)) return
    runIo {
      var handedOver = false
      try {
        if (!closed && doc.thumbs.has(page)) {
          doc.thumbs.load(page)?.let {
            thumbCache.put(page, it)
            main.post(onRendered)
            return@runIo
          }
        }
        if (render && !closed) {
          handedOver = true
          queue.add(Task(THUMB_PRIORITY, seq.incrementAndGet(), null) { renderThumb(page) })
        }
      } finally {
        if (!handedOver) thumbLoading.remove(page)
      }
    }
  }

  private fun renderThumb(page: Int) {
    try {
      val doc = document ?: return
      if (closed || thumbCache.get(page) != null) return
      val w = ThumbnailStore.WIDTH
      val h = (w * doc.aspect(page)).toInt().coerceAtLeast(1)
      val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
      doc.source?.lastError = null
      val code = Pdfium.renderTile(doc.handle, page, bitmap, 0, 0, w, h, 0)
      if (code != 0 || doc.source?.lastError != null) {
        bitmap.recycle()
        return
      }
      val small = bitmap.copy(Bitmap.Config.RGB_565, false) ?: bitmap
      if (small !== bitmap) bitmap.recycle()
      thumbCache.put(page, small)
      runIo { doc.thumbs.save(page, small) }
      main.post(onRendered)
    } finally {
      thumbLoading.remove(page)
    }
  }

  private companion object {
    /** After every page and tile the screen asked for. */
    const val THUMB_PRIORITY = 1_000_000
    /** After the pages and tiles of the reader. */
    const val IMAGE_PRIORITY = 500_000
  }

  private val thread = Thread({
    while (true) {
      val task = try { queue.take() } catch (_: InterruptedException) { return@Thread }
      if (task.key != null) {
        queued.remove(task.key)
        if (task.key !in wanted || cache.get(task.key) != null || document == null) continue
        // A prefetch only renders into free room. Evicting a page on screen to
        // make room for it would make the screen ask for that page again,
        // and the two would replace each other forever (a flickering page).
        if (task.key !in essential && cache.size() + bytesOf(task.key) > cache.maxSize()) continue
        // Failed recently: wait for its retry (a redraw is already scheduled).
        failures[task.key.page]?.let { if (it.retryAt > System.currentTimeMillis()) continue }
      }
      try {
        task.run()
      } catch (t: Throwable) {
        Log.e("ExpoPdfReader", "render task failed", t)
      }
      if (closed && queue.isEmpty()) return@Thread
    }
  }, "pdf-render").apply {
    priority = Thread.NORM_PRIORITY - 1
    start()
  }

  /** Runs `body` on the render thread before any render (opening, closing). */
  fun control(body: () -> Unit) = queue.add(Task(-1, seq.incrementAndGet(), null, body))

  /**
   * Runs `work` with the current document on the render thread (PDFium is
   * single-threaded; the document may have been reopened), then `done` on the
   * main thread.
   */
  fun <T> withDocument(work: (ReaderDocument) -> T, done: (T?, Throwable?) -> Unit) = control {
    val d = document
    if (d == null) {
      main.post { done(null, IllegalStateException("The document is not open")) }
      return@control
    }
    try {
      val v = work(d)
      main.post { done(v, null) }
    } catch (t: Throwable) {
      main.post { done(null, t) }
    }
  }

  /**
   * A page rendered for another view than the reader, after what the reader
   * itself has on screen. `still` is asked when its turn comes; no bitmap
   * and no error: it was not wanted anymore.
   */
  fun renderImage(page: Int, w: Int, h: Int, still: () -> Boolean, done: (Bitmap?, String?) -> Unit) {
    if (closed) return done(null, null)
    queue.add(Task(IMAGE_PRIORITY, seq.incrementAndGet(), null) {
      var out: Bitmap? = null
      var message: String? = null
      try {
        val d = document
        if (d != null && !closed && still()) {
          val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
          d.source?.lastError = null
          val code = Pdfium.renderTile(d.handle, page, b, 0, 0, w, h, 0)
          val error = d.source?.lastError
          if (code != 0 || error != null) {
            b.recycle()
            message = describe(error) ?: "Can't show this page (error $code)"
          } else out = toDrawable(b)
        }
      } catch (t: Throwable) {
        message = if (t is OutOfMemoryError) "Not enough memory for this page" else "Can't show this page"
        Log.e("ExpoPdfReader", "page image failed", t)
      }
      main.post { done(out, message) }
    })
  }

  fun open(load: () -> ReaderDocument, done: (ReaderDocument?, Throwable?) -> Unit) = control {
    try {
      val doc = load()
      document = doc
      main.post { done(doc, null) }
    } catch (t: Throwable) {
      main.post { done(null, t) }
    }
  }

  private fun bytesOf(key: Key): Int {
    if (key.isTile) return key.tileSize * key.tileSize * 4
    val aspect = document?.aspect(key.page) ?: 1.5f
    return (key.pageWidth * key.pageWidth * aspect).toInt() * 4
  }

  /**
   * Called by the view each frame: keys in order of priority, most urgent
   * first; the first `onScreen` of them are on screen.
   */
  fun want(keys: List<Key>, onScreen: Int) {
    wanted = keys.toHashSet()
    essential = keys.subList(0, onScreen.coerceIn(0, keys.size)).toHashSet()
    // Room for the screen and the neighbors, within the bounds.
    val need = keys.sumOf { bytesOf(it).toLong() }.toInt()
    val size = (need + need / 4).coerceIn(minBytes, maxBytes)
    if (size > cache.maxSize()) cache.resize(size)
    keys.forEachIndexed { i, key ->
      if (cache.get(key) == null && queued.add(key)) {
        queue.add(Task(i, seq.incrementAndGet(), key) { render(key) })
      }
    }
  }

  private fun render(key: Key) {
    val doc = document ?: return
    // Its real size first: the page is about to be read anyway.
    if (!doc.sizeKnown(key.page) && doc.resolveSizes(key.page, key.page)) main.post(onSizesChanged)
    val pageHeight = (key.pageWidth * doc.aspect(key.page)).toInt().coerceAtLeast(1)
    val bitmap: Bitmap
    doc.source?.lastError = null
    val code: Int
    if (key.isTile) {
      val w = minOf(key.tileSize, key.pageWidth - key.tileX)
      val h = minOf(key.tileSize, pageHeight - key.tileY)
      if (w <= 0 || h <= 0) return
      bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
      code = Pdfium.renderTile(doc.handle, key.page, bitmap, key.tileX, key.tileY, key.pageWidth, pageHeight, 0)
    } else {
      bitmap = Bitmap.createBitmap(key.pageWidth, pageHeight, Bitmap.Config.ARGB_8888)
      code = Pdfium.renderTile(doc.handle, key.page, bitmap, 0, 0, key.pageWidth, pageHeight, 0)
    }
    // A read that failed during the render leaves a blank or partial page:
    // never cache it, try again later.
    val error = doc.source?.lastError
    if (code != 0 || error != null) {
      bitmap.recycle()
      fail(doc, key.page, code, error)
      return
    }
    failures.remove(key.page)
    if (!key.isTile) {
      if (!doc.thumbs.has(key.page)) {
        val w = ThumbnailStore.WIDTH
        val thumb = Bitmap.createScaledBitmap(bitmap, w, (w * doc.aspect(key.page)).toInt().coerceAtLeast(1), true)
        runIo { doc.thumbs.save(key.page, thumb) }
      }
    }
    cache.put(key, toDrawable(bitmap))
    main.post(onRendered)
  }

  /** What to tell the reader, not the exception's class name. */
  private fun describe(error: Throwable?): String? = when (error) {
    null -> null
    is SecureClient.HttpError -> when (error.status) {
      429 -> "Download limit reached, try again later"
      401 -> "Not signed in to the book server"
      403 -> when {
        error.message?.contains("license_expired") == true -> "Your offline period ended: connect to renew"
        else -> "Your access to this book has ended"
      }
      else -> "Book server error (HTTP ${error.status})"
    }
    is java.io.IOException -> "No connection to the book server"
    else -> error.message ?: error.javaClass.simpleName
  }

  private fun fail(doc: ReaderDocument, page: Int, code: Int, error: Throwable?) {
    val previous = failures[page]
    val attempts = (previous?.attempts ?: 0) + 1
    // Access ended (403): retrying soon is pointless, check again in 5 minutes.
    val ended = error is SecureClient.HttpError && error.status == 403
    val delay = if (ended) 300_000L else minOf(1000L shl minOf(attempts - 1, 4), 15_000L)
    val message = describe(error) ?: "PDFium could not render the page (error $code)"
    failures[page] = Failure(attempts, System.currentTimeMillis() + delay, message)
    Log.w("ExpoPdfReader", "page $page failed (attempt $attempts, retry in $delay ms): $message")
    if (attempts == 1) main.post { onPageError(page, message) }
    // PDFium failing although the bytes now arrive: it may hold the part it
    // could not read earlier as broken. Open the document again.
    if (error == null && attempts >= 2) doc.reopened()?.let { document = it }
    main.postDelayed(onRendered, delay + 50)
  }

  /**
   * Hands the pixels to the GPU here, on the render thread. Otherwise the UI
   * thread uploads a 6 MB page on the frame that first draws it (the few
   * slow frames measured on the Redmi). A hardware bitmap also frees the
   * native copy, so a page costs its pixels once.
   */
  private fun toDrawable(bitmap: Bitmap): Bitmap {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      bitmap.copy(Bitmap.Config.HARDWARE, false)?.let {
        bitmap.recycle()
        return it
      }
    }
    bitmap.prepareToDraw()
    return bitmap
  }

  /** Forget a page's rasterized tiles and thumbnail: its content has changed. */
  fun invalidate(page: Int) {
    cache.snapshot().keys.filter { it.page == page }.forEach { cache.remove(it) }
    thumbCache.remove(page)
    failures.remove(page)
  }

  fun close() {
    closed = true
    io.shutdown()
    thumbCache.evictAll()
    wanted = emptySet()
    queue.clear()
    queued.clear()
    control {
      document?.close()
      document = null
      cache.evictAll()
    }
  }
}
