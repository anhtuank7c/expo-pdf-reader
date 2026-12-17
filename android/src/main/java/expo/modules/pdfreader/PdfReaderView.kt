package expo.modules.pdfreader

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.util.LruCache
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.animation.DecelerateInterpolator
import android.widget.OverScroller
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.customview.widget.ExploreByTouchHelper
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.viewevent.EventDispatcher
import java.io.File
import expo.modules.kotlin.views.ExpoView
import java.util.BitSet
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The reader. Draws the pages itself on a Canvas: no view per page, nothing
 * laid out while scrolling.
 *
 * Coordinates: pages are laid out once per size in "content" units (pixels
 * at zoom 1). The screen shows content × zoom − scroll. Annotations and text
 * boxes are normalized to their page (0..1 from the top left).
 *  - vertical: pages as wide as the view, one under the other.
 *  - horizontal: one page per view width, fitted (contain), snapping to pages.
 *
 * Bitmaps: each visible page at its on-screen width at zoom 1 (from the render
 * thread, nearest first, neighbors prefetched). Zoomed in and at rest, the
 * visible part of each page is rendered again as 512 px tiles at the current
 * zoom and drawn over the stretched page.
 *
 * On top of the pages: highlights, notes written on the page, handwriting,
 * bookmarks, the text selection, and the minimap (where you are, what you
 * have read, where your notes are; drag it to go anywhere).
 */
/** How long the pages stay still before links and codes are looked for on them. */
private const val TARGETS_AFTER_MS = 600L

class PdfReaderView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onLoad by EventDispatcher()
  private val onPageChange by EventDispatcher()
  private val onError by EventDispatcher()
  private val onPageError by EventDispatcher()
  private val onSelectionChange by EventDispatcher()
  private val onAnnotationPress by EventDispatcher()
  private val onPagePress by EventDispatcher()
  private val onFormChange by EventDispatcher()

  enum class Mode { VERTICAL, HORIZONTAL, FACING }

  private val density = resources.displayMetrics.density
  private val gap = 8 * density
  private val tileSize = 512
  private val maxZoom = 6f

  private var mode = Mode.VERTICAL
  private var source: Map<String, Any?>? = null
  /** -1: where the reader left off. */
  private var initialPage = -1
  private var renderer: PageRenderer? = null
  private var doc: ReaderDocument? = null

  private var pages: Array<RectF> = emptyArray()
  private var contentW = 0f
  private var contentH = 0f
  private var zoom = 1f
  private var scrollXf = 0f
  private var scrollYf = 0f
  private var lastPage = -1
  private var pendingPage = -1

  private val pagePaint = Paint(Paint.FILTER_BITMAP_FLAG)
  private val placeholder = Paint().apply { color = Color.WHITE }
  private val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.rgb(160, 160, 160)
    textAlign = Paint.Align.CENTER
    textSize = 14 * density
  }
  // The reader's mark from the license: faint, diagonal, repeated over each
  // page, so a screenshot or a photo of the screen still says whose copy it is.
  private val watermarkPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.argb(30, 60, 60, 60)
    textSize = 15 * density
    textAlign = Paint.Align.CENTER
  }
  private val src = Rect()
  private val dst = RectF()
  private val main = Handler(Looper.getMainLooper())
  private val store = AnnotationStore.get(context)
  /** Storage. Its thread ends when idle, so a closed reader leaves none behind. */
  private val io = worker()
  /** Reading codes off pages: slow (up to seconds a page), so never in the way of storage. */
  private val codesIo = worker()
  private fun worker() = java.util.concurrent.ThreadPoolExecutor(1, 1, 5, java.util.concurrent.TimeUnit.SECONDS, java.util.concurrent.LinkedBlockingQueue())
    .apply { allowCoreThreadTimeOut(true) }

  /** coerceIn, for ranges a small or landscape screen can turn inside out (coerceIn throws on those). */
  private fun clamp(v: Float, lo: Float, hi: Float) = if (hi < lo) (lo + hi) / 2 else v.coerceIn(lo, hi)

  private val inkLayer = InkLayer(context)
  private val editLayer = EditLayer(context)

  /** React Native lays out its own children; this one is ours. */
  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    inkLayer.measure(MeasureSpec.makeMeasureSpec(r - l, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(b - t, MeasureSpec.EXACTLY))
    inkLayer.layout(0, 0, r - l, b - t)
    editLayer.measure(MeasureSpec.makeMeasureSpec(r - l, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(b - t, MeasureSpec.EXACTLY))
    editLayer.layout(0, 0, r - l, b - t)
  }

  // Accessibility: each on-screen page is a virtual node with its text, so
  // TalkBack can read the document (the pages themselves are drawn, not views).
  private var a11yLabel = "Page {page} of {pageCount}"
  private val a11yText = java.util.concurrent.ConcurrentHashMap<Int, String>()
  private val a11yHelper = PdfA11yHelper()

  init {
    addView(inkLayer)
    addView(editLayer)
    setWillNotDraw(false)
    setBackgroundColor(Color.rgb(232, 234, 237))
    ViewCompat.setAccessibilityDelegate(this, a11yHelper)
  }

  fun setPageAccessibilityLabel(value: String?) {
    a11yLabel = value?.takeIf { it.isNotEmpty() } ?: "Page {page} of {pageCount}"
    a11yHelper.invalidateRoot()
  }

  override fun dispatchHoverEvent(event: MotionEvent): Boolean =
    a11yHelper.dispatchHoverEvent(event) || super.dispatchHoverEvent(event)

  /* --- props ------------------------------------------------------------------ */

  fun setSource(value: Map<String, Any?>?) {
    if (value == source) return
    source = value
    reopen()
  }

  fun setMode(value: String?) {
    val m = when (value) {
      "horizontal" -> Mode.HORIZONTAL
      "facing" -> Mode.FACING
      else -> Mode.VERTICAL
    }
    if (m == mode) return
    val page = currentPage()
    mode = m
    zoom = 1f
    layoutPages()
    scrollToPage(page, animated = false)
  }

  /** Facing pages: the first page stands alone like a cover, so the rest pair as (1,2), (3,4)... */
  private var facingCover = true
  fun setFacingCover(value: Boolean?) {
    val b = value ?: true
    if (b == facingCover) return
    val page = currentPage()
    facingCover = b
    zoom = 1f
    layoutPages()
    scrollToPage(page, animated = false)
  }

  /**
   * Vertical mode, one page at a time: each page fits the screen and a swipe
   * up or down turns to the next or the previous one (horizontal mode always
   * works this way). Off: one continuous scroll through the pages.
   */
  private var snapToPage = false
  fun setSnapToPage(value: Boolean?) {
    val s = value == true
    if (s == snapToPage) return
    val page = currentPage()
    snapToPage = s
    zoom = 1f
    layoutPages()
    scrollToPage(page, animated = false)
  }

  /**
   * The reading direction of the document: `rtl` (Arabic, Hebrew…) turns
   * pages right to left in horizontal mode, puts the minimap on the left edge
   * and the bookmark ribbon in the top left corner.
   */
  private var rtl = false
  fun setPageDirection(value: String?) {
    val r = value == "rtl"
    if (r == rtl) return
    val page = currentPage()
    rtl = r
    layoutPages()
    scrollToPage(page, animated = false)
  }

  /** The bookmark ribbon in the corner of each page, as an outline until the page is bookmarked; a tap toggles it. */
  private var bookmarkCorner = true
  fun setBookmarkCorner(value: Boolean?) {
    bookmarkCorner = value ?: true
    invalidate()
  }

  /** Where each page's ribbon was drawn, for taps. */
  private val cornerRects = HashMap<Int, RectF>()
  private val ribbonOutline = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeJoin = Paint.Join.ROUND
  }
  private val ribbonGhost = Paint(Paint.ANTI_ALIAS_FLAG)

  /** The ribbon's place on a page: top right (left to right), top left (right to left). */
  private fun ribbonRect(r: RectF): RectF {
    val w = (0.05f * r.width()).coerceIn(18 * density, 34 * density)
    // Clear of the minimap, which runs along the same edge.
    val x = if (rtl) r.left + w * 1.4f else r.right - w * 2.4f
    return RectF(x, r.top, x + w, r.top + w * 1.6f)
  }

  private fun ribbonPath(b: RectF) = Path().apply {
    moveTo(b.left, b.top)
    lineTo(b.right, b.top)
    lineTo(b.right, b.bottom)
    lineTo(b.centerX(), b.top + b.height() * 0.69f)
    lineTo(b.left, b.bottom)
    close()
  }

  /** The page whose ribbon is under (x, y), with a little room around it for a finger, or null. */
  private fun ribbonAt(x: Float, y: Float): Int? {
    if (tool != "none") return null
    val slop = 10 * density
    val visible = visiblePages()
    return cornerRects.entries.firstOrNull { (p, rect) -> p in visible && RectF(rect).apply { inset(-slop, -slop) }.contains(x, y) }?.key
  }

  /** For tests: a tap on the ribbon of the page on screen, through the real gestures. */
  fun simulateRibbonTap(): Boolean {
    val rect = cornerRects[currentPage()] ?: return false
    val t0 = android.os.SystemClock.uptimeMillis()
    for ((dt, action) in listOf(0L to MotionEvent.ACTION_DOWN, 60L to MotionEvent.ACTION_UP)) {
      postDelayed({
        val e = MotionEvent.obtain(t0, t0 + dt, action, rect.centerX(), rect.centerY(), 0)
        dispatchTouchEvent(e)
        e.recycle()
      }, dt)
    }
    return true
  }

  /** Bookmarks the page, or takes the bookmark off (a triple tap, a tap on the ribbon). */
  private fun toggleBookmarkAt(page: Int) {
    val key = doc?.docKey ?: return
    if (page !in pages.indices) return
    io.execute {
      val existing = store.bookmark(key, page)
      val on = if (existing != null) {
        store.delete(existing.id)
        false
      } else {
        store.put(AnnotationStore.Annotation(id = "", doc = key, page = page, kind = "bookmark", color = 0xFFE53935.toInt()))
        true
      }
      main.post {
        performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
        onBookmarkToggle(mapOf("page" to page, "bookmarked" to on))
      }
    }
  }

  /** One page per screen: horizontal mode, or vertical with snapToPage. */
  /** Both paged side-scrolling modes: plain horizontal and facing (two-up). */
  private val horizontal get() = mode == Mode.HORIZONTAL || mode == Mode.FACING
  private val spread get() = mode == Mode.FACING
  private val paged get() = horizontal || snapToPage

  // Facing pages: pages are grouped into slots (spreads). Without a cover, slot s
  // holds pages (2s, 2s+1); with a cover, page 0 is alone in slot 0 and the rest
  // pair from slot 1. Non-facing: one page per slot. Kept in one place for layout,
  // scrolling and the current-page report.
  private val spreadBase get() = if (spread && facingCover) 1 else 0
  private val slotCount: Int
    get() {
      val n = doc?.pageCount ?: 0
      if (!spread || n <= spreadBase) return n
      return spreadBase + (n - spreadBase + 1) / 2
    }
  private fun slotOf(page: Int): Int {
    if (!spread || page < spreadBase) return page
    return spreadBase + (page - spreadBase) / 2
  }
  private fun pagesInSlot(slot: Int): List<Int> {
    val n = doc?.pageCount ?: 0
    if (!spread || slot < spreadBase) return if (slot in 0 until n) listOf(slot) else emptyList()
    val lo = spreadBase + (slot - spreadBase) * 2
    return listOf(lo, lo + 1).filter { it < n }
  }

  /** The page slot under the middle of the screen, in a paged mode. */
  private fun slotAtCenter(w: Int = width, h: Int = height): Int {
    val units = if (spread) slotCount else pages.size
    val raw = (if (horizontal) (scrollXf + w / 2f) / (w * zoom) else (scrollYf + h / 2f) / (h * zoom))
      .toInt().coerceIn(0, max(units - 1, 0))
    // Right to left: the first page is the rightmost slot.
    val slot = if (rtl && horizontal) units - 1 - raw else raw
    return if (spread) pagesInSlot(slot).firstOrNull() ?: 0 else slot
  }

  /** Settles on the nearest page after a release, a zoom back, between two pages. */
  private fun settleOnPage(target: Int = slotAtCenter()) {
    if (pages.isEmpty()) return
    val (x, y) = pageOffset(target.coerceIn(0, pages.size - 1))
    if (abs(x - scrollXf) > 1 || abs(y - scrollYf) > 1) animateScroll(x, y)
  }

  fun setInitialPage(value: Int?) {
    initialPage = value ?: -1
  }

  /** none | ink (one finger writes) | note (taps are for placing notes, see onPagePress) | place (every tap goes to onPagePress). */
  private var tool = "none"
  fun setTool(value: String?) {
    val t = value ?: "none"
    if (t == tool) return
    tool = t
    inkSession.clear()
    if (t != "none") endEdit()
    clearSelection()
  }

  private var inkColor = Color.rgb(13, 71, 161)
  private var inkWidth = 0.004f
  fun setInkColor(value: String?) {
    val c = AnnotationStore.parseColor(value, Color.rgb(13, 71, 161))
    // Strokes of one annotation share a color and a width: a new pen, a new annotation.
    if (c != inkColor) inkSession.clear()
    inkColor = c
  }
  fun setInkWidth(value: Double?) {
    val w = (value ?: 0.004).toFloat().coerceIn(0.0005f, 0.05f)
    if (w != inkWidth) inkSession.clear()
    inkWidth = w
  }

  private var minimap = true
  fun setMinimap(value: Boolean?) {
    minimap = value ?: true
    invalidate()
  }

  /* --- page colors, screen ------------------------------------------------------- */

  /**
   * day: the pages as they are. sepia: warm paper, softer contrast. night:
   * light text on a dark page; colors keep their hue (inverted, then turned
   * half a circle), and white becomes dark gray rather than black, black a
   * light gray, which is easier on the eyes in the dark.
   */
  private var pageTheme = "day"
  fun setPageTheme(value: String?) {
    val t = if (value == "sepia" || value == "night") value else "day"
    if (t == pageTheme) return
    pageTheme = t
    pagePaint.colorFilter = when (t) {
      "night" -> ColorMatrixColorFilter(nightMatrix())
      // white → (244, 236, 216), black → (67, 52, 34)
      "sepia" -> ColorMatrixColorFilter(ColorMatrix(floatArrayOf(
        (244 - 67) / 255f, 0f, 0f, 0f, 67f,
        0f, (236 - 52) / 255f, 0f, 0f, 52f,
        0f, 0f, (216 - 34) / 255f, 0f, 34f,
        0f, 0f, 0f, 1f, 0f,
      )))
      else -> null
    }
    placeholder.color = when (t) {
      "night" -> Color.rgb(32, 32, 34)
      "sepia" -> Color.rgb(244, 236, 216)
      else -> Color.WHITE
    }
    applyBackground()
    invalidate()
  }

  private fun applyBackground() = setBackgroundColor(colorBackground ?: when (pageTheme) {
    "night" -> Color.rgb(14, 14, 16)
    "sepia" -> Color.rgb(222, 211, 188)
    else -> Color.rgb(232, 234, 237)
  })

  // The app's own colors (0xAARRGGBB from JS), over those of the page theme.
  private var colorAccent: Int? = null
  private var colorTrack: Int? = null
  private var colorBubble: Int? = null
  private var colorBubbleText: Int? = null
  private var colorBackground: Int? = null
  // The words the reader draws, from JS: templates with {page}, {count}, {percent}, {read}, {message}.
  private var labels: Map<String, String> = emptyMap()
  fun setLabels(value: Map<String, Any?>?) {
    labels = value.orEmpty().mapNotNull { (k, v) -> (v as? String)?.let { k to it } }.toMap()
    invalidate()
  }
  private fun label(key: String, vararg values: Pair<String, Any>): String {
    var s = labels[key] ?: LABELS.getValue(key)
    for ((k, v) in values) s = s.replace("{$k}", v.toString())
    return s
  }

  fun setColors(value: Map<String, Any?>?) {
    fun get(k: String) = (value?.get(k) as? Number)?.toLong()?.toInt()
    colorAccent = get("accent")
    colorTrack = get("track")
    colorBubble = get("bubble")
    colorBubbleText = get("bubbleText")
    colorBackground = get("background")
    bubblePaint.color = colorBubble ?: BUBBLE
    val text = colorBubbleText ?: Color.WHITE
    railLabel.color = text
    cardTitle.color = text
    cardText.color = Color.argb(220, Color.red(text), Color.green(text), Color.blue(text))
    applyBackground()
    invalidate()
  }

  private fun nightMatrix(): ColorMatrix {
    // Hue rotation by 180° (keeps grays), then out = 222 - 0.78 * in.
    val h = floatArrayOf(
      -0.574f, 1.430f, 0.144f,
      0.426f, 0.430f, 0.144f,
      0.426f, 1.430f, -0.856f,
    )
    val k = (222f - 22f) / 255f
    val m = FloatArray(20)
    for (row in 0..2) {
      for (col in 0..2) m[row * 5 + col] = -k * h[row * 3 + col]
      m[row * 5 + 4] = 222f
    }
    m[18] = 1f
    return ColorMatrix(m)
  }

  /** The screen stays on while the document is shown. */
  fun setKeepAwake(value: Boolean?) {
    keepScreenOn = value == true
  }

  /**
   * Room kept free above the first page and below the last, in dp: the
   * reader's bars float over the pages and must not hide them at the ends.
   */
  private var insetTop = 0f
  private var insetBottom = 0f
  fun setContentInset(value: Map<String, Any?>?) {
    val t = ((value?.get("top") as? Number)?.toFloat() ?: 0f) * density
    val b = ((value?.get("bottom") as? Number)?.toFloat() ?: 0f) * density
    if (t == insetTop && b == insetBottom) return
    val page = if (pages.isEmpty()) -1 else currentPage()
    val dy = t - insetTop
    insetTop = t
    insetBottom = b
    layoutPages()
    if (page < 0) return
    if (!paged) {
      // The pages moved down by dy: follow them, so nothing moves on screen
      // (at the very top, the room the bar leaves closes).
      scrollYf += dy * zoom
      clampScroll()
      invalidate()
    } else scrollToPage(page, animated = false)
  }

  fun goToPage(page: Int, animated: Boolean) {
    if (doc == null) pendingPage = page else scrollToPage(page, animated)
  }

  /* --- auto scrolling ------------------------------------------------------------ */
  //
  // Vertical: the pages move up continuously, each at the time it takes this
  // reader to read it (ReadingPace). Horizontal: the page turns when its time
  // is up, with a thin bar counting down. A touch pauses; it goes on 1.5 s
  // after the finger leaves. It stops at the end of the document.

  private val onAutoScroll by EventDispatcher()

  /* --- links, detected text, codes ----------------------------------------------------- */
  //
  // For the pages on screen, once at rest: the document's links, addresses,
  // emails, phone numbers and dates in the text, and QR codes and barcodes
  // printed on the page (PageTargets). A tap on one goes to the page it
  // links to, or is reported (onLinkPress) with what LinkSafety makes of it.

  private val onLinkPress by EventDispatcher()
  private val onBookmarkToggle by EventDispatcher()
  private var detectLinks = true
  private var detectCodes = true
  private val targets = HashMap<Int, List<PageTargets.Target>>()
  private val targetsLoading = HashSet<Int>()

  fun setDetectLinks(value: Boolean?) {
    detectLinks = value ?: true
    invalidate()
  }

  fun setDetectCodes(value: Boolean?) {
    val v = value ?: true
    if (v == detectCodes) return
    detectCodes = v
    targets.clear()
    targetsLoading.clear()
    invalidate()
  }

  // Links and codes are looked for on a page that stays: once the pages have
  // been still for TARGETS_AFTER_MS, not at every short stop between flings
  // (each look renders the page at 14 MB and scans it for codes).
  private var restSince = 0L
  private var restAt = Triple(0f, 0f, 0f)

  private fun loadTargets(page: Int) {
    if (page in targets || page in targetsLoading || renderer == null) return
    targetsLoading += page
    val scanCodes = detectCodes
    val opened = renderer
    withDocument({ d ->
      val text = TextPage(Pdfium.pageText(d.handle, page) ?: "", Pdfium.pageChars(d.handle, page) ?: FloatArray(0))
      val found = PageTargets.links(Pdfium.pageLinks(d.handle, page), text) + PageTargets.inText(text)
      // The page drawn large enough for small codes, decoded off the render thread.
      val bmp = if (scanCodes) {
        val (w, h) = PageTargets.scanSize(d.aspect(page))
        // No memory for it: the links and text still count.
        val b = try { Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888) } catch (_: OutOfMemoryError) { null }
        b?.also { if (Pdfium.renderTile(d.handle, page, it, 0, 0, w, h, 0) != 0) it.eraseColor(Color.WHITE) }
      } else null
      found to bmp
    }) { r, _ ->
      val (found, bmp) = r ?: (emptyList<PageTargets.Target>() to null)
      // Another document meanwhile: these are not its pages.
      if (renderer !== opened) {
        bmp?.recycle()
        return@withDocument
      }
      if (bmp == null) {
        targets[page] = found
        targetsLoading -= page
        targetWaiters.remove(page)?.forEach { it(found) }
        invalidate()
        return@withDocument
      }
      codesIo.execute {
        val codes = PageTargets.codes(bmp)
        bmp.recycle()
        main.post {
          if (renderer !== opened) return@post
          val all = found + codes
          targets[page] = all
          targetsLoading -= page
          targetWaiters.remove(page)?.forEach { it(all) }
          invalidate()
        }
      }
    }
  }

  private val targetWaiters = HashMap<Int, MutableList<(List<PageTargets.Target>) -> Unit>>()

  /** What can be tapped on a page (loaded now if needed), with the phone's safety verdicts. */
  fun pageTargets(page: Int, done: (List<Map<String, Any?>>) -> Unit) {
    val describe = { list: List<PageTargets.Target> ->
      done(
        list.map { t ->
          val safety = when {
            t.kind == "uri" -> LinkSafety.analyze(t.value, t.text.takeIf { t.source == "link" })
            t.source == "code" && t.contentType == "url" -> LinkSafety.analyze(t.value)
            else -> null
          }
          PageTargets.toMap(t, safety) + mapOf("page" to page)
        },
      )
    }
    targets[page]?.let { return describe(it) }
    targetWaiters.getOrPut(page) { ArrayList() } += describe
    loadTargets(page)
  }

  private val underline = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeWidth = 1.5f * resources.displayMetrics.density }
  private val codePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    color = Color.rgb(123, 31, 162)
    strokeWidth = 2 * resources.displayMetrics.density
  }
  private val codeBadge = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(123, 31, 162) }
  private val codeBadgeText = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    textSize = 10 * resources.displayMetrics.density
    isFakeBoldText = true
    textAlign = Paint.Align.CENTER
  }

  private fun drawTargets(canvas: Canvas, page: Int, r: RectF) {
    if (!detectLinks && !detectCodes) return
    val list = targets[page] ?: return
    for (t in list) {
      for (q in t.rects) {
        val s = RectF(r.left + q.left * r.width(), r.top + q.top * r.height(), r.left + q.right * r.width(), r.top + q.bottom * r.height())
        when (t.source) {
          // Found in the text: a thin underline, colored by kind.
          "text" -> if (detectLinks) {
            underline.color = when (t.kind) {
              "phone" -> Color.rgb(46, 125, 50)
              "date" -> Color.rgb(230, 81, 0)
              else -> Color.rgb(26, 115, 232)
            }
            canvas.drawLine(s.left, s.bottom, s.right, s.bottom, underline)
          }
          // A code: its outline and a badge to tap.
          "code" -> if (detectCodes) {
            val d = resources.displayMetrics.density
            canvas.drawRoundRect(s, 4 * d, 4 * d, codePaint)
            val label = if (t.format == "QR_CODE") "QR" else "|||"
            val b = RectF(s.right - 22 * d, s.top - 9 * d, s.right + 6 * d, s.top + 9 * d)
            canvas.drawRoundRect(b, 9 * d, 9 * d, codeBadge)
            canvas.drawText(label, b.centerX(), b.centerY() + 3.5f * d, codeBadgeText)
          }
          // The document's own links show themselves.
        }
      }
    }
  }

  private fun pressTarget(x: Float, y: Float): Boolean {
    val page = pageAt(x, y)
    if (page < 0) return false
    val (nx, ny) = normalized(page, x, y)
    val list = targets[page] ?: return false
    // The document's links first, then codes, then text.
    val t = list.sortedBy { when (it.source) { "link" -> 0; "code" -> 1; else -> 2 } }
      .firstOrNull { it.contains(nx, ny, 0.008f) && (it.source == "link" || (it.source == "code" && detectCodes) || (it.source == "text" && detectLinks)) }
      ?: return false
    if (t.kind == "page") {
      t.value.toIntOrNull()?.takeIf { it in pages.indices }?.let { scrollToPage(it, animated = true) }
      return true
    }
    val safety = when {
      t.kind == "uri" -> LinkSafety.analyze(t.value, t.text.takeIf { t.source == "link" })
      t.kind == "email" -> LinkSafety.analyze("mailto:" + t.value)
      t.kind == "launch" || t.kind == "remote" -> LinkSafety.Verdict("danger", listOf(LinkSafety.Reason("opensProgram", "This link opens a file or runs a program")), t.kind, null, null)
      t.source == "code" && (t.contentType == "url" || t.contentType == "scheme" || t.contentType == "email") -> LinkSafety.analyze(t.value)
      else -> null
    }
    val screen = screenRect(page)
    val q = t.rects.first()
    val anchor = RectF(screen.left + q.left * screen.width(), screen.top + q.top * screen.height(), screen.left + q.right * screen.width(), screen.top + q.bottom * screen.height())
    onLinkPress(noNulls(PageTargets.toMap(t, safety) + mapOf("page" to page, "anchor" to anchorOf(anchor))))
    return true
  }

  /** Events take no null values: leave them out, at every level. */
  @Suppress("UNCHECKED_CAST")
  private fun noNulls(m: Map<String, Any?>): Map<String, Any> = m.filterValues { it != null }.mapValues { (_, v) ->
    when (v) {
      is Map<*, *> -> noNulls(v as Map<String, Any?>)
      is List<*> -> v.filterNotNull()
      else -> v!!
    }
  }
  private val pace get() = store.pace
  private var autoScroll = false
  private var touching = false
  private var resumeAt = 0L
  private var lastFrameNs = 0L
  private var pageTimer = 0f
  private var autoPage = -1
  /** The seconds left on the page, as last told. */
  private var toldLeft = -1
  private var visibleWindow = true
  /** Words per page (-1: no readable text, scan pace). */
  private val wordCounts = HashMap<Int, Int>()

  fun setAutoScroll(value: Boolean?) {
    val on = value == true
    if (on == autoScroll) return
    autoScroll = on
    pageTimer = 0f
    lastFrameNs = 0L
    if (on) android.view.Choreographer.getInstance().postFrameCallback(frame)
    emitAutoScroll()
    invalidate()
  }

  /** Faster (> 1) or slower, learned as this reader's pace. */
  fun nudgePace(factor: Float) {
    val d = doc ?: return
    // At once, in memory; saved behind it.
    pace.adjust(d.docKey, factor)
    emitAutoScroll()
    io.execute { pace.save(d.docKey) }
  }

  fun readingPace(): Map<String, Any?> = doc?.let { pace.toMap(it.docKey) } ?: emptyMap()

  /**
   * A page as the AI assistant reads it: its text in reading order when it
   * has a readable text layer, otherwise a JPEG of the page (a scan, or fonts
   * without Unicode) for the model to read as an image.
   */
  fun pageForAI(page: Int, done: (Map<String, Any?>?, Throwable?) -> Unit) {
    if (page !in pages.indices) return done(null, IllegalArgumentException("No page ${page + 1}"))
    withDocument({ d ->
      // A book of the server: its pages leave the phone only if its license allows it.
      if (d.licenseId != null && d.rights["allowAI"] != true) throw SecurityException("The publisher does not allow the AI assistant on this book")
      val t = TextPage(Pdfium.pageText(d.handle, page) ?: "", Pdfium.pageChars(d.handle, page) ?: FloatArray(0))
      val text = if (t.isScan || t.isGarbled) "" else t.blocks().joinToString("\n\n") { it["text"] as String }
      if (text.isNotEmpty() && !t.isSparse) {
        mapOf("page" to page, "text" to text)
      } else {
        // A scan, unreadable fonts, or little text over an image: the image
        // (with the little text there is, if readable).
        val w = 1100
        val h = (w * d.aspect(page)).roundToInt().coerceAtMost(2200)
        val bmp = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888)
        val code = Pdfium.renderTile(d.handle, page, bmp, 0, 0, w, h, 0)
        if (code != 0) throw IllegalStateException("Could not render page ${page + 1}")
        val out = java.io.ByteArrayOutputStream()
        bmp.compress(android.graphics.Bitmap.CompressFormat.JPEG, 78, out)
        bmp.recycle()
        val image = android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP)
        if (text.isNotEmpty()) mapOf("page" to page, "image" to image, "text" to text) else mapOf("page" to page, "image" to image)
      }
    }, done)
  }

  private fun words(page: Int): Int? {
    wordCounts[page]?.let { return it.takeIf { n -> n >= 0 } }
    if (page in pages.indices && !wordCounts.containsKey(page)) {
      wordCounts[page] = -2 // loading
      withTextPage(page) { t ->
        wordCounts[page] = if (t == null || t.isScan || t.isGarbled) -1 else t.text.split(Regex("\\s+")).count { w -> w.any(Char::isLetterOrDigit) }
        if (autoScroll && page == currentPage()) emitAutoScroll()
      }
    }
    return null
  }

  private fun secondsFor(page: Int): Float = doc?.let { pace.secondsFor(it.docKey, words(page)) } ?: ReadingPace.DEFAULT_SCAN_SECONDS

  private val autoPaused: Boolean
    get() = touching || android.os.SystemClock.uptimeMillis() < resumeAt || !visibleWindow ||
      !scroller.isFinished || zoomAnimator != null || minimapDragging || selection != null || tool == "ink"

  private val frame: android.view.Choreographer.FrameCallback = object : android.view.Choreographer.FrameCallback {
    override fun doFrame(frameTimeNanos: Long) {
      if (!autoScroll) return
      val dt = if (lastFrameNs == 0L) 0f else ((frameTimeNanos - lastFrameNs) / 1e9f).coerceIn(0f, if (paged) 1f else 0.1f)
      lastFrameNs = frameTimeNanos
      if (doc != null && pages.isNotEmpty() && !autoPaused) step(dt)
      if (autoScroll) android.view.Choreographer.getInstance().postFrameCallback(this)
    }
  }

  private fun step(dt: Float) {
    val page = currentPage()
    if (page != autoPage) {
      autoPage = page
      pageTimer = 0f
      emitAutoScroll()
    }
    val seconds = secondsFor(page)
    if (!paged) {
      val maxY = contentH * zoom - height
      if (scrollYf >= maxY - 0.5f) return finishAutoScroll()
      scrollYf += (pages[page].height() + gap) * zoom / seconds * dt
      clampScroll()
    } else {
      pageTimer += dt
      // Enlarged: down the page meanwhile, then on to the top of the next.
      if (zoom > 1.01f) {
        val slot = height * zoom
        val top = if (horizontal) 0f else page * slot
        val most = top + slot - height
        if (scrollYf < most) scrollYf = min(most, scrollYf + (slot - height) / (seconds * 0.9f) * dt)
      }
      val left = kotlin.math.ceil(seconds - pageTimer).toInt()
      if (left != toldLeft) {
        toldLeft = left
        emitAutoScroll()
      }
      if (pageTimer >= seconds) {
        if (slotOf(page) >= slotCount - 1) return finishAutoScroll()
        pageTimer = 0f
        // Facing: step to the first page of the next spread.
        val next = if (spread) pagesInSlot(slotOf(page) + 1).firstOrNull() ?: (page + 1) else page + 1
        val (x, y) = pageOffset(next)
        // Enlarged: the same part across, from the top.
        if (zoom > 1.01f && horizontal) animateScroll(scrollXf + (if (rtl) -1 else 1) * width * zoom, 0f)
        else if (zoom > 1.01f) animateScroll(scrollXf, y)
        else animateScroll(x, y)
      }
    }
    invalidate()
  }

  private fun finishAutoScroll() {
    autoScroll = false
    emitAutoScroll(finished = true)
    invalidate()
  }

  private fun emitAutoScroll(finished: Boolean = false) {
    val d = doc ?: return
    val page = currentPage()
    onAutoScroll(
      // Events take no nulls: wordsOnPage is left out for a scan (or until counted).
      (
        mapOf<String, Any?>(
          "active" to autoScroll, "finished" to finished, "page" to page,
          "secondsPerPage" to secondsFor(page).toDouble(), // A line over a scan (a link, a footer) is not what there is to read: the pace of scans.
          "wordsOnPage" to words(page)?.takeIf { it >= ReadingPace.MIN_WORDS },
          // Page by page: nothing moves until it turns, so it says when.
          "secondsLeft" to (if (paged) max(0f, secondsFor(page) - pageTimer).toDouble() else null),
        ) + pace.toMap(d.docKey)
        ).filterValues { it != null }.mapValues { it.value!! },
    )
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    visibleWindow = visibility == VISIBLE
  }

  /** Horizontal mode: the time left on the page, as a thin bar along the top. */
  private val timerPaint = Paint().apply { color = Color.argb(160, 26, 115, 232) }
  private fun drawPageTimer(canvas: Canvas) {
    if (!autoScroll || !paged || pages.isEmpty()) return
    val f = (pageTimer / secondsFor(currentPage())).coerceIn(0f, 1f)
    canvas.drawRect(0f, 0f, width * f, 3 * density, timerPaint)
  }

  /* --- learning the pace ----------------------------------------------------------- */

  private var pageEnteredAt = 0L

  /** A page read and the next one reached: how long it took teaches the pace. */
  private fun pageTurned(from: Int, to: Int) {
    val now = android.os.SystemClock.uptimeMillis()
    val seconds = (now - pageEnteredAt) / 1000f
    pageEnteredAt = now
    val d = doc ?: return
    if (autoScroll || from < 0 || to != from + 1) return
    // The words of that page (loaded now if needed), then learn off the main thread.
    withTextPage(from) { t ->
      val n = if (t == null || t.isScan || t.isGarbled) null else t.text.split(Regex("\\s+")).count { w -> w.any(Char::isLetterOrDigit) }
      io.execute { pace.learn(d.docKey, n, seconds) }
    }
  }

  /* --- document ---------------------------------------------------------------- */

  private val waiters = ArrayList<(Boolean) -> Unit>()

  /**
   * Runs `work(true)` once the pages are laid out, `work(false)` if that does
   * not happen (no document, another one, an error, the view gone, 20 s).
   */
  fun whenReady(work: (Boolean) -> Unit) {
    if (doc != null && pages.isNotEmpty()) return work(true)
    if (renderer == null) return work(false)
    waiters += work
    main.postDelayed({ if (waiters.remove(work)) work(false) }, 20_000)
  }

  private fun settle(ready: Boolean) {
    val all = waiters.toList()
    waiters.clear()
    all.forEach { it(ready) }
  }

  private fun reopen() {
    settle(false)
    saveProgressNow()
    renderer?.close()
    doc = null
    pages = emptyArray()
    lastPage = -1
    annotations = emptyMap()
    endEdit()
    textPages.evictAll()
    wordCounts.clear()
    targets.clear()
    targetsLoading.clear()
    autoPage = -1
    pageEnteredAt = android.os.SystemClock.uptimeMillis()
    selection = null
    read = BitSet()
    val s = source ?: return
    val r = PageRenderer(
      onRendered = { invalidate() },
      onPageError = { page, message -> onPageError(mapOf("page" to page, "message" to message)) },
      onSizesChanged = { relayoutKeepingView() },
    )
    renderer = r
    val cacheDir = appContext.reactContext?.cacheDir ?: context.cacheDir
    val resolver = context.contentResolver
    r.open({ ReaderDocument.open(s, cacheDir, resolver).also { it.signatureCount = Pdfium.signatureCount(it.handle) } }) { d, error ->
      if (renderer !== r) return@open
      if (d == null) {
        settle(false)
        if (error is PdfPasswordException) {
          onError(mapOf("message" to (error.message ?: "This PDF needs a password"), "code" to "password"))
        } else {
          onError(mapOf("message" to (error?.message ?: "Could not open the document")))
        }
        return@open
      }
      doc = d
      zoom = 1f
      layoutPages()
      val progress = store.progress(d.docKey)
      read = progress?.read ?: BitSet()
      val start = when {
        pendingPage >= 0 -> pendingPage
        initialPage >= 0 -> initialPage
        else -> progress?.page ?: 0
      }
      scrollToPage(start, animated = false)
      // Open before the view has a size: there once it has (onSizeChanged).
      pendingPage = if (pages.isEmpty()) start else -1
      secureWindow(d.rights["allowScreenshots"] == false)
      loadAnnotations()
      loadChapters()
      onLoad(
        mapOf(
          "pageCount" to d.pageCount, "watermark" to d.watermark, "rights" to d.rights,
          "docKey" to d.docKey, "signatureCount" to d.signatureCount, "page" to start,
          "readPages" to read.cardinality(), "isFile" to (d.path != null), "isStale" to d.isStale, "reader" to number,
        ),
      )
      if (pages.isNotEmpty()) settle(true)
      a11yText.clear()
      updateA11y()
    }
    invalidate()
  }

  /**
   * FLAG_SECURE: the system refuses screenshots and screen recording of the
   * window, and shows it blank in the recent apps. Set while a book whose
   * license forbids screenshots is open, cleared when the last such reader
   * of the window goes away: a reader opened over another (or closed under
   * it) does not lift it while a protected book is still on screen.
   */
  private var securedWindow: android.view.Window? = null
  private fun secureWindow(on: Boolean) {
    if (on == (securedWindow != null)) return
    val window = securedWindow ?: appContext.currentActivity?.window ?: return
    synchronized(securing) {
      val holders = securing.getOrPut(window) { mutableSetOf() }
      if (on) holders += this else holders -= this
      if (holders.isNotEmpty()) window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
      else {
        window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
        securing -= window
      }
    }
    securedWindow = if (on) window else null
  }

  private val storeListener: (String) -> Unit = { key ->
    // What this view just changed is on screen already: read again once the pen rests.
    if (key == doc?.docKey && pendingInk == 0) {
      if (android.os.SystemClock.uptimeMillis() - ownChangeAt < 600) reloadSoon() else loadAnnotations()
    }
  }
  private val reload = Runnable { loadAnnotations() }
  private fun reloadSoon() {
    main.removeCallbacks(reload)
    main.postDelayed(reload, 400)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    store.addListener(storeListener)
  }

  override fun onDetachedFromWindow() {
    store.removeListener(storeListener)
    saveProgressNow()
    secureWindow(false)
    autoScroll = false
    android.view.Choreographer.getInstance().removeFrameCallback(frame)
    pendingZoom?.let { main.removeCallbacks(it) }
    pendingZoom = null
    super.onDetachedFromWindow()
    settle(false)
    renderer?.close()
    renderer = null
    doc = null
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    // The pages and the scroll are still of the old size (a rotation).
    val page = if (pages.isEmpty()) pendingPage else currentPage(oldw, oldh)
    val place = if (page >= 0) placeOn(page, oldw, oldh) else null
    layoutPages()
    if (page >= 0 && pages.isNotEmpty()) {
      scrollToPage(page, animated = false)
      place?.let { showAtCenter(page, it) }
      pendingPage = -1
    }
    if (doc != null && pages.isNotEmpty()) settle(true)
  }

  /* --- layout ---------------------------------------------------------------------- */

  // Over ranges, pages far from the reader keep the first page's size until
  // they come near (ReaderDocument.open): their real sizes are read a few
  // pages ahead, and the layout follows without moving what is on screen.
  private var resolvingSizes = false

  private fun resolveSizesNear(first: Int, last: Int) {
    val d = doc ?: return
    if (d.allSizesKnown || resolvingSizes) return
    val from = max(0, first - 2)
    val to = min(d.pageCount - 1, last + 6)
    if ((from..to).all(d::sizeKnown)) return
    resolvingSizes = true
    val opened = renderer
    withDocument({ dd -> dd.resolveSizes(from, to) }) { changed, _ ->
      resolvingSizes = false
      if (renderer !== opened || doc !== d) return@withDocument
      if (changed == true) relayoutKeepingView()
      invalidate()
    }
  }

  /** Lays the pages out again (sizes changed) with the same point of the same page in the middle. */
  private fun relayoutKeepingView() {
    if (doc == null || pages.isEmpty() || width == 0) return
    val page = currentPage()
    val p = pages[page]
    val fx = if (p.width() > 0f) ((scrollXf + width / 2f) / zoom - p.left) / p.width() else 0.5f
    val fy = if (p.height() > 0f) ((scrollYf + height / 2f) / zoom - p.top) / p.height() else 0.5f
    val beforeX = scrollXf
    val beforeY = scrollYf
    layoutPages()
    val q = pages[page]
    scrollXf = (q.left + fx * q.width()) * zoom - width / 2f
    scrollYf = (q.top + fy * q.height()) * zoom - height / 2f
    clampScroll()
    // A fling in progress goes on from the moved point.
    scrollerShiftX += scrollXf - beforeX
    scrollerShiftY += scrollYf - beforeY
    invalidate()
  }

  private fun layoutPages() {
    val d = doc ?: return
    if (width == 0 || height == 0) return
    val w = width.toFloat()
    val h = height.toFloat()
    pages = Array(d.pageCount) { RectF() }
    if (mode == Mode.VERTICAL && snapToPage) {
      // A slot of one screen per page, the page fit between the bars.
      val free = h - insetTop - insetBottom
      for (i in 0 until d.pageCount) {
        val a = d.aspect(i)
        val pw = min(w, free / a)
        val ph = pw * a
        val top = i * h + insetTop + (free - ph) / 2
        pages[i].set((w - pw) / 2, top, (w + pw) / 2, top + ph)
      }
      contentW = w
      contentH = h * d.pageCount
    } else if (mode == Mode.VERTICAL) {
      var y = gap + insetTop
      for (i in 0 until d.pageCount) {
        val ph = w * d.aspect(i)
        pages[i].set(0f, y, w, y + ph)
        y += ph + gap
      }
      contentW = w
      contentH = y + insetBottom
    } else if (spread) {
      // Facing pages: a slot one screen wide holds up to two pages, side by side.
      val free = h - insetTop - insetBottom
      val half = w / 2
      val top = insetTop
      for (slot in 0 until slotCount) {
        val col = if (rtl) slotCount - 1 - slot else slot
        val x0 = col * w
        val ps = pagesInSlot(slot)
        if (ps.size == 1) {
          val i = ps[0]
          val a = d.aspect(i)
          val pw = min(w, free / a)
          val ph = pw * a
          pages[i].set(x0 + (w - pw) / 2, top + (free - ph) / 2, x0 + (w + pw) / 2, top + (free + ph) / 2)
        } else {
          ps.forEachIndexed { k, i ->
            val a = d.aspect(i)
            val pw = min(half, free / a)
            val ph = pw * a
            // The lower page index sits on the left (on the right in RTL); the pair meets at the slot's centre.
            val onLeft = if (rtl) k == 1 else k == 0
            val x = if (onLeft) x0 + half - pw else x0 + half
            pages[i].set(x, top + (free - ph) / 2, x + pw, top + (free + ph) / 2)
          }
        }
      }
      contentW = w * slotCount
      contentH = h
    } else {
      // Between the bars when they show.
      val free = h - insetTop - insetBottom
      for (i in 0 until d.pageCount) {
        val a = d.aspect(i)
        val pw = min(w, free / a)
        val ph = pw * a
        val slot = if (rtl) d.pageCount - 1 - i else i
        val x = slot * w + (w - pw) / 2
        val top = insetTop + (free - ph) / 2
        pages[i].set(x, top, x + pw, top + ph)
      }
      contentW = w * d.pageCount
      contentH = h
    }
    clampScroll()
    invalidate()
  }

  private fun clampScroll() {
    val maxX = contentW * zoom - width
    val maxY = contentH * zoom - height
    scrollXf = if (maxX <= 0) maxX / 2 else scrollXf.coerceIn(0f, maxX)
    scrollYf = if (maxY <= 0) maxY / 2 else scrollYf.coerceIn(0f, maxY)
  }

  /** The page under the middle of the view. */
  private fun currentPage(w: Int = width, h: Int = height): Int {
    if (pages.isEmpty()) return 0
    if (paged) return slotAtCenter(w, h)
    val y = (scrollYf + h / 2f) / zoom
    var lo = 0
    var hi = pages.size - 1
    while (lo < hi) {
      val mid = (lo + hi + 1) / 2
      if (pages[mid].top - gap / 2 <= y) lo = mid else hi = mid - 1
    }
    return lo
  }

  private fun pageOffset(page: Int): Pair<Float, Float> {
    val p = pages[page.coerceIn(0, pages.size - 1)]
    val i = page.coerceIn(0, pages.size - 1)
    return when {
      horizontal -> {
        val units = if (spread) slotCount else pages.size
        val slot = slotOf(i)
        Pair((if (rtl) units - 1 - slot else slot) * width * zoom, scrollYf)
      }
      snapToPage -> Pair(scrollXf, i * height * zoom)
      else -> Pair(scrollXf, (p.top - gap - insetTop) * zoom)
    }
  }

  /**
   * Continuous: where the middle of the view is on [page], as fractions of it.
   * null at the top of the page (there, the top is what to keep) and in the
   * paged modes, which show whole pages.
   */
  private fun placeOn(page: Int, w: Int, h: Int): Pair<Float, Float>? {
    if (paged || page !in pages.indices || pages[page].width() <= 0f) return null
    if (abs(scrollYf - max(0f, pageOffset(page).second)) < 2 * density && zoom <= 1.01f) return null
    val p = pages[page]
    return Pair(((scrollXf + w / 2f) / zoom - p.left) / p.width(), (((scrollYf + h / 2f) / zoom - p.top) / p.height()).coerceIn(0f, 1f))
  }

  private fun showAtCenter(page: Int, place: Pair<Float, Float>) {
    val p = pages[page]
    scrollXf = (p.left + place.first * p.width()) * zoom - width / 2f
    scrollYf = (p.top + place.second * p.height()) * zoom - height / 2f
    clampScroll()
    invalidate()
  }

  private fun scrollToPage(page: Int, animated: Boolean) {
    if (pages.isEmpty()) return
    val (x, y) = pageOffset(page)
    if (animated) animateScroll(x, y) else {
      scroller.forceFinished(true)
      scrollXf = x
      scrollYf = y
      clampScroll()
      invalidate()
    }
  }

  /** Page i on screen. */
  private fun screenRect(i: Int, out: RectF = RectF()): RectF {
    val p = pages[i]
    return out.apply { set(p.left * zoom - scrollXf, p.top * zoom - scrollYf, p.right * zoom - scrollXf, p.bottom * zoom - scrollYf) }
  }

  /** The page under a screen point, or -1. */
  private fun pageAt(x: Float, y: Float): Int {
    if (pages.isEmpty()) return -1
    val r = RectF()
    return visiblePages().firstOrNull { screenRect(it, r).contains(x, y) } ?: -1
  }

  /* --- gestures ---------------------------------------------------------------------- */

  private val scroller = OverScroller(context)
  private var zoomAnimator: ValueAnimator? = null
  private var scaling = false

  private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(e: MotionEvent): Boolean {
      scroller.forceFinished(true)
      zoomAnimator?.cancel()
      return true
    }

    override fun onScroll(e1: MotionEvent?, e2: MotionEvent, dx: Float, dy: Float): Boolean {
      scrollXf += dx
      scrollYf += dy
      clampScroll()
      invalidate()
      return true
    }

    override fun onFling(e1: MotionEvent?, e2: MotionEvent, vx: Float, vy: Float): Boolean {
      if (paged && zoom <= 1.01f) {
        // One page per fling, in the direction of the swipe.
        val current = slotAtCenter()
        // Right to left: a swipe to the right goes forward.
        val v = if (horizontal) (if (rtl) -vx else vx) else vy
        val target = when {
          v < -500 -> current + 1
          v > 500 -> current - 1
          else -> current
        }
        settleOnPage(target)
        return true
      }
      val maxX = max(0f, contentW * zoom - width).toInt()
      val maxY = max(0f, contentH * zoom - height).toInt()
      scrollerShiftX = 0f
      scrollerShiftY = 0f
      scroller.fling(scrollXf.toInt(), scrollYf.toInt(), -vx.toInt(), -vy.toInt(), 0, maxX, 0, maxY)
      postInvalidateOnAnimation()
      return true
    }

    // Double tap: zoom in where tapped; double tap again: back to the whole page.
    // On the second release, not the second touch: the detector calls onDown
    // after onDoubleTap for that touch (which stops animations), and a double
    // tap held and dragged is the one-finger zoom (quick scale) instead.
    override fun onDoubleTap(e: MotionEvent): Boolean {
      doubleTaps++
      return true
    }

    override fun onDoubleTapEvent(e: MotionEvent): Boolean {
      if (e.actionMasked == MotionEvent.ACTION_UP && !scaledSinceDown) {
        // The zoom waits for a third tap (a triple tap bookmarks the page).
        val target = if (zoom > 1.2f) 1f else 2.5f
        val x = e.x
        val y = e.y
        pendingZoom?.let { main.removeCallbacks(it) }
        val run = Runnable {
          pendingZoom = null
          animateZoom(target, x, y)
        }
        pendingZoom = run
        tripleX = x
        tripleY = y
        main.postDelayed(run, TRIPLE_TAP_MS)
      }
      return true
    }

    override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
      // Choosing a place: whatever is there.
      if (tool == "place") {
        emitPagePress(e.x, e.y, long = false)
        return true
      }
      if (selection != null) {
        clearSelection()
        return true
      }
      if (tool == "none") {
        val corner = ribbonAt(e.x, e.y)
        if (corner != null) {
          toggleBookmarkAt(corner)
          return true
        }
      }
      if (formFilling && tool == "none" && handleFormTap(e.x, e.y)) return true
      val hit = annotationAt(e.x, e.y)
      if (hit?.kind == "ink" && signatureEditing) {
        beginEdit(hit)
        return true
      }
      if (editing != null) {
        endEdit()
        return true
      }
      if (hit != null) {
        onAnnotationPress(mapOf("annotation" to AnnotationStore.toMap(hit), "anchor" to anchorOf(hitRects[hit.id] ?: RectF(e.x, e.y, e.x, e.y))))
        return true
      }
      if (tool == "none" && pressTarget(e.x, e.y)) return true
      emitPagePress(e.x, e.y, long = false)
      return true
    }

    override fun onLongPress(e: MotionEvent) {
      if (tool == "ink" || scaling) return
      val page = pageAt(e.x, e.y)
      if (page < 0) return
      val (nx, ny) = normalized(page, e.x, e.y)
      withTextPage(page) { text ->
        val i = text?.charAt(nx, ny) ?: -1
        if (text == null || i < 0) {
          emitPagePress(e.x, e.y, long = true)
          return@withTextPage
        }
        val word = text.wordAt(i)
        selection = Selection(page, text, word.first, word.last)
        performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
        emitSelection()
        invalidate()
      }
    }
  })

  private val scaleDetector = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
    override fun onScaleBegin(d: ScaleGestureDetector): Boolean {
      scaling = true
      return true
    }

    override fun onScale(d: ScaleGestureDetector): Boolean {
      scaledSinceDown = true
      zoomAround((zoom * d.scaleFactor).coerceIn(1f, maxZoom), d.focusX, d.focusY)
      return true
    }

    override fun onScaleEnd(d: ScaleGestureDetector) {
      scaling = false
      invalidate() // at rest: tiles for the new zoom
    }
  })

  private var touches = 0
  private var doubleTaps = 0
  private var pendingZoom: Runnable? = null
  private var tripleX = 0f
  private var tripleY = 0f
  /** The third tap of a triple tap is down: its events are not gestures. */
  private var tripleDown = false
  private val TRIPLE_TAP_MS = 220L

  /** A pinch or a one-finger zoom (double tap held and dragged) happened since the finger went down. */
  private var scaledSinceDown = false

  override fun onTouchEvent(event: MotionEvent): Boolean {
    touches++
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      parent?.requestDisallowInterceptTouchEvent(true)
      scaledSinceDown = false
      touching = true
    } else if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
      // Auto scrolling waits a moment after a touch.
      touching = false
      resumeAt = android.os.SystemClock.uptimeMillis() + 1500
      pageTimer = 0f.takeIf { paged && autoPage != currentPage() } ?: pageTimer
    }
    if (handleEditTouch(event)) return true
    if (handleMinimapTouch(event)) return true
    // A third tap soon after a double tap, near it: a triple tap.
    if (event.actionMasked == MotionEvent.ACTION_DOWN && pendingZoom != null && hypot(event.x - tripleX, event.y - tripleY) < 48 * density) {
      main.removeCallbacks(pendingZoom!!)
      pendingZoom = null
      tripleDown = true
      return true
    }
    if (tripleDown) {
      if (event.actionMasked == MotionEvent.ACTION_UP) {
        tripleDown = false
        toggleBookmarkAt(pageAt(tripleX, tripleY))
      } else if (event.actionMasked == MotionEvent.ACTION_CANCEL) tripleDown = false
      return true
    }
    if (handleSelectionTouch(event)) return true
    scaleDetector.onTouchEvent(event)
    if (tool == "ink" && handleInkTouch(event)) return true
    if (!scaleDetector.isInProgress) gestures.onTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_UP && paged && zoom <= 1.01f && scroller.isFinished && zoomAnimator == null && !minimapDragging) {
      // Released between pages without a fling: settle on the nearest one.
      settleOnPage()
    }
    return true
  }

  private fun zoomAround(newZoom: Float, fx: Float, fy: Float) {
    val k = newZoom / zoom
    scrollXf = (scrollXf + fx) * k - fx
    scrollYf = (scrollYf + fy) * k - fy
    zoom = newZoom
    clampScroll()
    invalidate()
  }

  private fun animateZoom(target: Float, fx: Float, fy: Float) {
    zoomAnimator?.cancel()
    zoomAnimator = ValueAnimator.ofFloat(zoom, target).apply {
      duration = 220
      interpolator = DecelerateInterpolator()
      addUpdateListener { zoomAround(it.animatedValue as Float, fx, fy) }
      addListener(object : android.animation.AnimatorListenerAdapter() {
        override fun onAnimationEnd(animation: android.animation.Animator) {
          zoomAnimator = null
          // Back to the whole page in horizontal mode: settle on one page,
          // not between two (the release that would snap came before).
          if (paged && zoom <= 1.01f && pages.isNotEmpty()) settleOnPage()
          invalidate()
        }
      })
      start()
    }
  }

  /* --- for tests: the real gesture path, without a finger ---------------------------- */

  /** Two taps at (x, y) in view pixels, through the gesture detector, as a finger would. */
  fun simulateDoubleTap(x: Float, y: Float) {
    val t0 = android.os.SystemClock.uptimeMillis()
    val taps = listOf(0L to MotionEvent.ACTION_DOWN, 60L to MotionEvent.ACTION_UP, 160L to MotionEvent.ACTION_DOWN, 220L to MotionEvent.ACTION_UP)
    for ((dt, action) in taps) {
      postDelayed({
        val downAt = if (dt < 160) t0 else t0 + 160
        val e = MotionEvent.obtain(downAt, t0 + dt, action, x, y, 0)
        dispatchTouchEvent(e)
        e.recycle()
      }, dt)
    }
  }

  /** Zoom, scroll, and where a screen point falls (page, normalized), to check zooming keeps it put. */
  fun viewState(x: Float, y: Float): Map<String, Any?> {
    val page = pageAt(x, y)
    val (nx, ny) = if (page >= 0) normalized(page, x, y) else (0f to 0f)
    return mapOf(
      "zoom" to zoom.toDouble(), "scrollX" to scrollXf.toDouble(), "scrollY" to scrollYf.toDouble(),
      "width" to width, "height" to height, "mode" to mode.name.lowercase(), "page" to currentPage(),
      "pointPage" to page, "pointX" to nx.toDouble(), "pointY" to ny.toDouble(),
      // Horizontal mode at 1×: is a page exactly in view?
      "pageAligned" to (!paged || zoom > 1.01f || if (horizontal) abs(scrollXf - pageOffset(currentPage()).first) < 1 else abs(scrollYf - currentPage() * height) < 1),
      "touches" to touches, "doubleTaps" to doubleTaps,
    )
  }

  private fun animateScroll(x: Float, y: Float) {
    scrollerShiftX = 0f
    scrollerShiftY = 0f
    scroller.startScroll(scrollXf.toInt(), scrollYf.toInt(), (x - scrollXf).toInt(), (y - scrollYf).toInt(), 260)
    postInvalidateOnAnimation()
  }

  /** How far the layout moved the scroll since the scroller started (relayoutKeepingView). */
  private var scrollerShiftX = 0f
  private var scrollerShiftY = 0f

  override fun computeScroll() {
    if (scroller.computeScrollOffset()) {
      scrollXf = scroller.currX + scrollerShiftX
      scrollYf = scroller.currY + scrollerShiftY
      clampScroll()
      postInvalidateOnAnimation()
    }
  }

  private fun normalized(page: Int, x: Float, y: Float): Pair<Float, Float> {
    val r = screenRect(page)
    return ((x - r.left) / r.width()) to ((y - r.top) / r.height())
  }

  private fun emitPagePress(x: Float, y: Float, long: Boolean) {
    val page = pageAt(x, y)
    if (page < 0) return
    val (nx, ny) = normalized(page, x, y)
    onPagePress(mapOf("page" to page, "x" to nx.toDouble(), "y" to ny.toDouble(), "long" to long, "tool" to tool))
  }

  private fun anchorOf(r: RectF) = mapOf(
    "x" to (r.left / density).toDouble(), "y" to (r.top / density).toDouble(),
    "width" to (r.width() / density).toDouble(), "height" to (r.height() / density).toDouble(),
  )

  /* --- text and selection ------------------------------------------------------------ */

  private val textPages = LruCache<Int, TextPage>(12)

  /** The text layer of a page, loaded on the render thread the first time. */
  private fun withTextPage(page: Int, then: (TextPage?) -> Unit) {
    textPages.get(page)?.let { return then(it) }
    val r = renderer ?: return then(null)
    r.withDocument({ d -> TextPage(Pdfium.pageText(d.handle, page) ?: "", Pdfium.pageChars(d.handle, page) ?: FloatArray(0)) }) { t, _ ->
      if (t != null) textPages.put(page, t)
      then(t)
    }
  }

  private class Selection(val page: Int, val text: TextPage, var anchor: Int, var focus: Int) {
    val start get() = min(anchor, focus)
    val end get() = max(anchor, focus)
    fun rects() = text.rects(start, end)
    fun string() = text.textOf(start, end)
  }

  private var selection: Selection? = null
  /** 1 dragging the start handle, 2 the end handle. */
  private var draggingHandle = 0
  private val selectionPaint = Paint().apply { color = Color.argb(70, 26, 115, 232) }
  private val handlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(26, 115, 232) }

  fun clearSelection() {
    if (selection == null) return
    selection = null
    draggingHandle = 0
    onSelectionChange(mapOf("page" to -1))
    invalidate()
  }

  private fun selectionScreenRects(s: Selection): List<RectF> {
    val page = screenRect(s.page)
    return s.rects().map { r ->
      RectF(page.left + r.left * page.width(), page.top + r.top * page.height(), page.left + r.right * page.width(), page.top + r.bottom * page.height())
    }
  }

  private fun handlePoints(s: Selection): Pair<Pair<Float, Float>, Pair<Float, Float>>? {
    val rs = selectionScreenRects(s)
    if (rs.isEmpty()) return null
    return (rs.first().left to rs.first().bottom) to (rs.last().right to rs.last().bottom)
  }

  private fun emitSelection() {
    val s = selection ?: return
    val rs = selectionScreenRects(s)
    val union = RectF(rs.firstOrNull() ?: RectF()).also { u -> rs.forEach { u.union(it) } }
    onSelectionChange(
      mapOf(
        "page" to s.page, "text" to s.string(),
        "rects" to s.rects().map { listOf(it.left.toDouble(), it.top.toDouble(), it.right.toDouble(), it.bottom.toDouble()) },
        "anchor" to anchorOf(union),
        "canCopy" to (doc?.rights?.get("canCopy") != false),
      ),
    )
  }

  private fun handleSelectionTouch(e: MotionEvent): Boolean {
    val s = selection ?: return false
    when (e.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        val (a, b) = handlePoints(s) ?: return false
        val reach = 28 * density
        draggingHandle = when {
          hypot(e.x - b.first, e.y - b.second - 8 * density) < reach -> 2
          hypot(e.x - a.first, e.y - a.second - 8 * density) < reach -> 1
          else -> 0
        }
        return draggingHandle != 0
      }
      MotionEvent.ACTION_MOVE -> {
        if (draggingHandle == 0) return false
        val page = screenRect(s.page)
        // The finger sits under the handle: aim a little above it.
        val nx = (e.x - page.left) / page.width()
        val ny = (e.y - 16 * density - page.top) / page.height()
        val i = s.text.charAt(nx, ny, 0.05f)
        if (i >= 0) {
          if (draggingHandle == 1) {
            if (s.anchor <= s.focus) s.anchor = i else s.focus = i
          } else {
            if (s.anchor <= s.focus) s.focus = i else s.anchor = i
          }
          invalidate()
        }
        return true
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        if (draggingHandle == 0) return false
        draggingHandle = 0
        emitSelection()
        return true
      }
    }
    return draggingHandle != 0
  }

  /** Highlights the selection (and keeps a note with it). Returns the annotation. */
  fun highlightSelection(color: String?, note: String?): Map<String, Any?>? {
    val s = selection ?: return null
    val d = doc ?: return null
    val a = store.put(
      AnnotationStore.Annotation(
        id = "", doc = d.docKey, page = s.page, kind = "highlight",
        color = AnnotationStore.parseColor(color), rects = s.rects(), text = s.string(), note = note ?: "",
      ),
    )
    clearSelection()
    return AnnotationStore.toMap(a)
  }

  fun selectionText(): String? = selection?.string()

  /** Selects the word at (x, y) of a page, normalized, as a long press there would. */
  fun selectAt(page: Int, x: Float, y: Float, done: (Boolean) -> Unit) {
    if (page !in pages.indices) return done(false)
    withTextPage(page) { text ->
      val i = text?.charAt(x, y) ?: -1
      if (text == null || i < 0) return@withTextPage done(false)
      val word = text.wordAt(i)
      selection = Selection(page, text, word.first, word.last)
      emitSelection()
      invalidate()
      done(true)
    }
  }

  /** Extends the selection to the end of the line or sentence it is on (for tests and accessibility). */
  fun extendSelection(chars: Int) {
    val s = selection ?: return
    s.focus = (s.focus + chars).coerceIn(0, s.text.count - 1)
    emitSelection()
    invalidate()
  }

  /** The text of a page in reading order, as paragraphs and headings (reading mode). */
  fun pageBlocks(page: Int, done: (Map<String, Any?>?, Throwable?) -> Unit) {
    if (page !in pages.indices) return done(null, IllegalArgumentException("No page ${page + 1}"))
    withTextPage(page) { t ->
      if (t == null) done(null, IllegalStateException("No text for page ${page + 1}"))
      else if (t.isSparse && !t.isScan && !t.isGarbled) withDocument({ d -> Pdfium.imageShare(d.handle, page) }) { share, _ ->
        // A line of text over a scan (a footer, a stamp): the page is in the image.
        done(blocksOf(page, t, scan = (share ?: 0f) > 0.5f), null)
      }
      else done(blocksOf(page, t, t.isScan), null)
    }
  }

  private fun blocksOf(page: Int, t: TextPage, scan: Boolean): Map<String, Any?> =
    mapOf(
      "page" to page, "scan" to scan, "unreadable" to (!scan && t.isGarbled),
      "reader" to number, "aspect" to (doc?.aspect(page) ?: 1.414f).toDouble(),
      "blocks" to if (scan || t.isGarbled) emptyList() else t.blocks(),
    )

  /* --- search ---------------------------------------------------------------------------- */

  /** Where the hits of the current search are, per page (normalized rects), and the one chosen. */
  private var searchHits: Map<Int, List<RectF>> = emptyMap()
  private var searchCurrent: Pair<Int, List<RectF>>? = null
  private val hitPaint = Paint().apply { color = Color.argb(90, 255, 152, 0) }
  private val hitCurrentPaint = Paint().apply { color = Color.argb(150, 255, 112, 0) }
  private val hitCurrentBorder = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    color = Color.rgb(230, 81, 0)
    strokeWidth = 2 * resources.displayMetrics.density
  }

  /** Searches pages from..to (inclusive) on the render thread; hits as maps for JS. */
  fun searchPages(from: Int, to: Int, query: String, done: (List<Map<String, Any?>>?, Throwable?) -> Unit) {
    val r = renderer ?: return done(null, IllegalStateException("No document"))
    r.withDocument({ d ->
      val out = ArrayList<Map<String, Any?>>()
      val last = minOf(to, d.pageCount - 1)
      for (page in maxOf(0, from)..last) {
        val text = textPages.get(page) ?: TextPage(Pdfium.pageText(d.handle, page) ?: "", Pdfium.pageChars(d.handle, page) ?: FloatArray(0))
        for (hit in TextSearch.find(text, query)) {
          out += mapOf(
            "page" to page, "start" to hit.first, "end" to hit.last,
            "rects" to text.rects(hit.first, hit.last).map { listOf(it.left.toDouble(), it.top.toDouble(), it.right.toDouble(), it.bottom.toDouble()) },
            "snippet" to TextSearch.snippet(text, hit),
          )
          if (out.size >= 2000) return@withDocument out
        }
      }
      out
    }, done)
  }

  /** Draws the hits (from searchPages) on the pages; `current` is the index of the chosen one. */
  fun setSearchHits(hits: List<Map<String, Any?>>?, current: Int?) {
    val byPage = HashMap<Int, ArrayList<RectF>>()
    var chosen: Pair<Int, List<RectF>>? = null
    hits?.forEachIndexed { i, h ->
      val page = (h["page"] as? Number)?.toInt() ?: return@forEachIndexed
      @Suppress("UNCHECKED_CAST")
      val rects = (h["rects"] as? List<List<Number>>)?.map { RectF(it[0].toFloat(), it[1].toFloat(), it[2].toFloat(), it[3].toFloat()) } ?: emptyList()
      byPage.getOrPut(page) { ArrayList() } += rects
      if (i == current) chosen = page to rects
    }
    searchHits = byPage
    searchCurrent = chosen
    chosen?.let { (page, rects) -> rects.firstOrNull()?.let { scrollToRect(page, it) } }
    invalidate()
  }

  /** Brings a spot of a page into view: a third of the way down the screen, between the bars. */
  private fun scrollToRect(page: Int, r: RectF) {
    if (page !in pages.indices) return
    val p = pages[page]
    if (paged) {
      scrollToPage(page, animated = true)
      return
    }
    val y = (p.top + r.top * p.height()) * zoom
    val free = height - insetTop - insetBottom
    val x = if (zoom > 1.01f) (p.left + r.centerX() * p.width()) * zoom - width / 2f else scrollXf
    animateScroll(x, y - insetTop - free / 3f)
  }

  private fun drawSearchHits(canvas: Canvas, page: Int, onScreen: RectF) {
    val list = searchHits[page] ?: return
    val cur = searchCurrent?.takeIf { it.first == page }?.second
    for (q in list) {
      val rect = RectF(onScreen.left + q.left * onScreen.width(), onScreen.top + q.top * onScreen.height(), onScreen.left + q.right * onScreen.width(), onScreen.top + q.bottom * onScreen.height())
      if (cur != null && cur.any { it == q }) {
        canvas.drawRect(rect, hitCurrentPaint)
        canvas.drawRect(rect, hitCurrentBorder)
      } else canvas.drawRect(rect, hitPaint)
    }
  }

  /** The table of contents: [{ title, page, level }]. */
  fun outline(done: (List<Map<String, Any?>>?, Throwable?) -> Unit) {
    val r = renderer ?: return done(null, IllegalStateException("No document"))
    r.withDocument({ d ->
      (Pdfium.outline(d.handle) ?: "").split('\n').filter { it.isNotEmpty() }.mapNotNull { line ->
        val parts = line.split('\t', limit = 3)
        if (parts.size < 3) null
        else mapOf("level" to (parts[0].toIntOrNull() ?: 0), "page" to (parts[1].toIntOrNull() ?: -1).takeIf { it in 0 until d.pageCount }, "title" to parts[2].trim())
      }
    }, done)
  }

  /* --- annotations ----------------------------------------------------------------------- */

  private var annotations: Map<Int, List<AnnotationStore.Annotation>> = emptyMap()
  /** Where each annotation was last drawn, for taps. */
  private val hitRects = HashMap<String, RectF>()
  private val noteLayouts = LruCache<String, StaticLayout>(64)

  private fun loadAnnotations() {
    val key = doc?.docKey ?: return
    io.execute {
      val list = store.list(key)
      main.post {
        if (doc?.docKey != key) return@post
        // Strokes on their way to the database are ahead of this list: it is read again after them.
        if (pendingInk > 0) return@post
        annotations = list.groupBy { it.page }
        followEdit()
        noteLayouts.evictAll()
        invalidate()
      }
    }
  }

  private fun annotationAt(x: Float, y: Float): AnnotationStore.Annotation? {
    val slop = 6 * density
    val id = hitRects.entries.lastOrNull { (_, r) -> RectF(r).apply { inset(-slop, -slop) }.contains(x, y) }?.key ?: return null
    return annotations.values.asSequence().flatten().firstOrNull { it.id == id && it.kind != "ink" || it.id == id && tool != "ink" }
  }

  private val highlightPaint = Paint()
  private val inkPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }
  private val noteFill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(255, 245, 157) }
  private val noteBorder = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.rgb(249, 168, 37)
    style = Paint.Style.STROKE
  }
  private val noteText = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(51, 41, 0) }
  private val noteShadow = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(60, 0, 0, 0) }
  private val noteLines = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeCap = Paint.Cap.ROUND }

  /**
   * How notes written on a page show: `icon` (default) a small sticky note
   * where it was placed, which keeps the page readable (tap it to read or
   * edit); `text` a compact card with the start of the note.
   */
  private var noteDisplay = "icon"
  fun setNoteDisplay(value: String?) {
    noteDisplay = if (value == "text") "text" else "icon"
    invalidate()
  }

  /** A darker shade of a note's color, for its border and lines. */
  private fun shade(c: Int, k: Float = 0.62f) = Color.rgb((Color.red(c) * k).toInt(), (Color.green(c) * k).toInt(), (Color.blue(c) * k).toInt())

  /**
   * A sticky note icon of `size` px centered at (cx, cy): a rounded square
   * with a folded corner and three lines of "writing".
   */
  private fun drawNoteIcon(canvas: Canvas, cx: Float, cy: Float, size: Float, color: Int): RectF {
    val r = RectF(cx - size / 2, cy - size / 2, cx + size / 2, cy + size / 2)
    val fold = size * 0.3f
    val corner = size * 0.16f
    val body = Path().apply {
      moveTo(r.left + corner, r.top)
      lineTo(r.right - fold, r.top)
      lineTo(r.right, r.top + fold)
      lineTo(r.right, r.bottom - corner)
      quadTo(r.right, r.bottom, r.right - corner, r.bottom)
      lineTo(r.left + corner, r.bottom)
      quadTo(r.left, r.bottom, r.left, r.bottom - corner)
      lineTo(r.left, r.top + corner)
      quadTo(r.left, r.top, r.left + corner, r.top)
      close()
    }
    canvas.save()
    canvas.translate(size * 0.05f, size * 0.07f)
    canvas.drawPath(body, noteShadow)
    canvas.restore()
    noteFill.color = color
    canvas.drawPath(body, noteFill)
    noteBorder.color = shade(color)
    noteBorder.strokeWidth = max(1f, size * 0.05f)
    canvas.drawPath(body, noteBorder)
    // The folded corner.
    noteFill.color = shade(color, 0.85f)
    canvas.drawPath(Path().apply {
      moveTo(r.right - fold, r.top)
      lineTo(r.right - fold, r.top + fold)
      lineTo(r.right, r.top + fold)
      close()
    }, noteFill)
    noteLines.color = shade(color, 0.55f)
    noteLines.strokeWidth = max(1f, size * 0.07f)
    val x0 = r.left + size * 0.22f
    for ((k, end) in listOf(0.62f, 0.78f, 0.55f).withIndex()) {
      val y = r.top + size * (0.38f + k * 0.19f)
      canvas.drawLine(x0, y, r.left + size * end, y, noteLines)
    }
    return r
  }
  private val bookmarkPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(229, 57, 53) }

  // By the points themselves (an array is equal only to itself): no key to build for each stroke of each frame.
  private val strokePaths = LruCache<FloatArray, Pair<Path, RectF>>(1500)

  private fun strokePath(s: FloatArray, aspect: Float): Pair<Path, RectF> {
    strokePaths.get(s)?.let { return it }
    val path = SignaturePad.inkPath(s, 1000f, 1000f * aspect)
    val box = RectF()
    path.computeBounds(box, true)
    // A straight or dotted stroke still has an area (an empty box would be lost in a union).
    box.inset(-0.5f, -0.5f)
    return (path to box).also { strokePaths.put(s, it) }
  }

  private fun drawAnnotations(canvas: Canvas, page: Int, r: RectF) {
    val list = annotations[page] ?: emptyList()
    val pw = r.width()
    val ph = r.height()
    fun px(x: Float) = r.left + x * pw
    fun py(y: Float) = r.top + y * ph
    for (a in list) {
      // Being moved: it is on a layer of its own.
      if (a.id == editing?.id) continue
      when (a.kind) {
        "highlight" -> {
          highlightPaint.color = (a.color and 0xFFFFFF) or (0x66 shl 24)
          val b = RectF(Float.MAX_VALUE, Float.MAX_VALUE, -Float.MAX_VALUE, -Float.MAX_VALUE)
          for (q in a.rects) {
            val s = RectF(px(q.left), py(q.top), px(q.right), py(q.bottom))
            canvas.drawRect(s, highlightPaint)
            b.union(s)
          }
          if (a.note.isNotEmpty() && a.rects.isNotEmpty()) {
            // A small note mark at the end of the highlight.
            val last = a.rects.last()
            val size = (0.032f * pw).coerceIn(16 * density, 28 * density)
            val cy = py((last.top + last.bottom) / 2)
            val m = drawNoteIcon(canvas, min(px(last.right) + size * 0.75f, r.right - size * 0.55f), cy, size, (a.color and 0xFFFFFF) or (0xFF shl 24))
            b.union(m)
          }
          hitRects[a.id] = b
        }
        "ink" -> {
          // Paths in page units (the width is 1000), kept: zooming and scrolling only change the matrix.
          val k = pw / 1000f
          val b = RectF()
          inkPaint.color = a.color
          inkPaint.strokeWidth = max(1f / k, a.inkWidth * 1000f)
          canvas.save()
          canvas.translate(r.left, r.top)
          canvas.scale(k, k)
          for (s in a.strokes) {
            if (s.size < 2) continue
            val (path, box) = strokePath(s, ph / pw)
            canvas.drawPath(path, inkPaint)
            if (b.isEmpty) b.set(box) else b.union(box)
          }
          canvas.restore()
          hitRects[a.id] = RectF(r.left + b.left * k, r.top + b.top * k, r.left + b.right * k, r.top + b.bottom * k)
        }
        "note" -> {
          val color = (a.color and 0xFFFFFF) or (0xFF shl 24)
          if (noteDisplay == "icon") {
            // A sticky note where it was placed: the page stays readable.
            val size = (0.05f * pw).coerceIn(24 * density, 36 * density)
            val cx = clamp(px(a.x), r.left + size / 2, r.right - size / 2)
            val cy = clamp(py(a.y), r.top + size / 2, r.bottom - size / 2)
            hitRects[a.id] = drawNoteIcon(canvas, cx, cy, size, color)
          } else {
            // The start of the note on a compact card, at the same place.
            val cardW = (0.36f * pw).coerceAtLeast(120 * density).coerceAtMost(pw * 0.9f)
            val pad = (0.014f * pw).coerceAtLeast(6 * density)
            noteText.textSize = (0.024f * pw).coerceIn(10 * density, 18 * density)
            noteText.color = shade(color, 0.25f)
            val textW = (cardW - pad * 2).roundToInt().coerceAtLeast(10)
            val key = "${a.id}:${a.updatedAt}:$textW:${noteText.textSize.toInt()}"
            val layout = noteLayouts.get(key) ?: StaticLayout.Builder.obtain(a.note, 0, a.note.length, noteText, textW)
              .setAlignment(Layout.Alignment.ALIGN_NORMAL).setMaxLines(5).setEllipsize(TextUtils.TruncateAt.END).build()
              .also { noteLayouts.put(key, it) }
            val h = layout.height + pad * 2
            val left = clamp(px(a.x) - pad, r.left, r.right - cardW)
            val top = clamp(py(a.y) - pad, r.top, r.bottom - h)
            val card = RectF(left, top, left + cardW, top + h)
            canvas.save()
            canvas.translate(2 * density, 3 * density)
            canvas.drawRoundRect(card, pad, pad, noteShadow)
            canvas.restore()
            noteFill.color = (color and 0xFFFFFF) or (0xF2 shl 24)
            canvas.drawRoundRect(card, pad, pad, noteFill)
            // A colored edge on the left, like a sticky note's glue strip.
            noteFill.color = shade(color, 0.8f)
            canvas.drawRoundRect(RectF(card.left, card.top, card.left + pad * 0.6f, card.bottom), pad, pad, noteFill)
            canvas.save()
            canvas.translate(card.left + pad * 1.2f, card.top + pad)
            layout.draw(canvas)
            canvas.restore()
            hitRects[a.id] = card
          }
        }
        "bookmark" -> {
          val b = ribbonRect(r)
          canvas.drawPath(ribbonPath(b), bookmarkPaint)
          cornerRects[page] = b
        }
      }
    }
    // Not bookmarked: the ribbon as an outline, to tap.
    if (bookmarkCorner && list.none { it.kind == "bookmark" }) {
      val b = ribbonRect(r)
      val night = pageTheme == "night"
      ribbonGhost.color = if (night) Color.argb(70, 255, 255, 255) else Color.argb(36, 0, 0, 0)
      ribbonOutline.color = if (night) Color.argb(150, 255, 255, 255) else Color.argb(110, 60, 64, 67)
      ribbonOutline.strokeWidth = 1.5f * density
      val path = ribbonPath(b)
      canvas.drawPath(path, ribbonGhost)
      canvas.drawPath(path, ribbonOutline)
      cornerRects[page] = b
    } else if (!bookmarkCorner && list.none { it.kind == "bookmark" }) cornerRects.remove(page)
    // The selection, with its two handles.
    val s = selection
    if (s != null && s.page == page) {
      val rs = selectionScreenRects(s)
      rs.forEach { canvas.drawRect(it, selectionPaint) }
      if (rs.isNotEmpty()) {
        val rad = 7 * density
        canvas.drawRect(rs.first().left - 1.5f * density, rs.first().top, rs.first().left, rs.first().bottom, handlePaint)
        canvas.drawCircle(rs.first().left, rs.first().bottom + rad, rad, handlePaint)
        canvas.drawRect(rs.last().right, rs.last().top, rs.last().right + 1.5f * density, rs.last().bottom, handlePaint)
        canvas.drawCircle(rs.last().right, rs.last().bottom + rad, rad, handlePaint)
      }
    }
  }

  /* --- handwriting ------------------------------------------------------------------------ */

  private var inkPage = -1
  /** The ink annotation being written on each page while the ink tool is on. */
  private val inkSession = HashMap<Int, String>()

  private fun handleInkTouch(e: MotionEvent): Boolean {
    if (e.pointerCount > 1 || scaleDetector.isInProgress) {
      // Two fingers: zoom and scroll, not writing.
      endInk()
      return false
    }
    when (e.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        val page = pageAt(e.x, e.y)
        if (page < 0) return true
        // Every point as it comes, not once a frame.
        requestUnbufferedDispatch(e)
        inkPage = page
        screenRect(page, inkRect)
        inkCount = 0
        inkLayer.begin(e.x, e.y, inkColor, max(1f, inkWidth * inkRect.width()))
        addInkPoint(e.x, e.y)
      }
      MotionEvent.ACTION_MOVE -> {
        if (inkPage < 0) return true
        for (h in 0 until e.historySize) addInkPoint(e.getHistoricalX(h), e.getHistoricalY(h))
        addInkPoint(e.x, e.y)
        inkLayer.postInvalidateOnAnimation()
      }
      MotionEvent.ACTION_UP -> {
        if (inkPage >= 0 && inkCount > 0) {
          addInkPoint(e.x, e.y)
          saveStroke(inkPage, inkBuffer.copyOf(inkCount))
        }
        endInk()
      }
      MotionEvent.ACTION_CANCEL -> endInk()
    }
    return true
  }

  private val inkRect = RectF()
  private var inkBuffer = FloatArray(1024)
  private var inkCount = 0

  private fun endInk() {
    inkCount = 0
    inkPage = -1
    inkLayer.clear()
  }

  private fun addInkPoint(x: Float, y: Float) {
    val nx = ((x - inkRect.left) / inkRect.width()).coerceIn(0f, 1f)
    val ny = ((y - inkRect.top) / inkRect.height()).coerceIn(0f, 1f)
    val n = inkCount
    // Skip points closer than a pixel to the last one.
    if (n >= 2 && abs((nx - inkBuffer[n - 2]) * inkRect.width()) < 1 && abs((ny - inkBuffer[n - 1]) * inkRect.height()) < 1) return
    if (n + 2 > inkBuffer.size) inkBuffer = inkBuffer.copyOf(n * 2)
    inkBuffer[n] = nx
    inkBuffer[n + 1] = ny
    inkCount = n + 2
    if (n > 0) inkLayer.add(inkRect.left + nx * inkRect.width(), inkRect.top + ny * inkRect.height())
  }

  /** Strokes shown but not in the database yet. */
  private var pendingInk = 0

  private fun saveStroke(page: Int, stroke: FloatArray) {
    val d = doc ?: return
    val color = inkColor
    val width = inkWidth
    // On the page at once; the database follows.
    val here = annotations[page].orEmpty()
    // A long text by hand is kept in parts: each stroke writes its whole annotation again.
    val current = inkSession[page]?.let { id -> here.firstOrNull { it.id == id } }?.takeIf { it.strokes.size < 120 }
    val shown = current?.copy(strokes = current.strokes + listOf(stroke))
      ?: AnnotationStore.Annotation(id = java.util.UUID.randomUUID().toString(), doc = d.docKey, page = page, kind = "ink", color = color, strokes = listOf(stroke), inkWidth = width, text = if (signatureEditing) SIGNATURE else "")
    inkSession[page] = shown.id
    annotations = annotations + (page to (here.filter { it.id != shown.id } + shown))
    invalidate()
    keep {
      val old = store.get(shown.id)
      store.put(if (old != null && !old.deleted) old.copy(strokes = old.strokes + listOf(stroke)) else shown.copy(strokes = listOf(stroke)))
    }
  }

  /** When this view last changed an annotation itself: it is on screen before it is in the database. */
  private var ownChangeAt = 0L

  private fun keep(write: () -> Unit) {
    pendingInk++
    ownChangeAt = android.os.SystemClock.uptimeMillis()
    io.execute {
      try {
        write()
      } catch (t: Throwable) {
        android.util.Log.e("ExpoPdfReader", "could not save a change", t)
      }
      main.post {
        pendingInk--
        ownChangeAt = android.os.SystemClock.uptimeMillis()
        if (pendingInk == 0) reloadSoon()
      }
    }
  }

  /* --- signatures: placed, moved, resized --------------------------------------------------- */

  private val onSignatureEdit by EventDispatcher()

  /** On: a tap on a signature (or any handwriting) takes hold of it. Handwriting written meanwhile is a signature. */
  /* --- AcroForm fields ---------------------------------------------------------------
     The PDFium bridge (android/src/main/cpp/pdfreader.cpp) reads, sets and renders
     fields; here a tap becomes an edit, and the module reads and exports. The iOS
     counterpart is PdfReaderForms.swift over the same bridge. */

  private var formFilling = false
  private var formFieldCache: List<Map<String, Any?>>? = null
  fun setEnableFormFilling(value: Boolean?) { formFilling = value ?: false }

  private fun formTypeName(t: Int) = when (t) {
    2 -> "checkbox"
    3 -> "radio"
    4 -> "combo"
    5 -> "list"
    6 -> "text"
    7 -> "signature"
    else -> "unknown"
  }

  private fun b64d(s: String): String =
    if (s.isEmpty()) "" else String(android.util.Base64.decode(s, android.util.Base64.DEFAULT), Charsets.UTF_16LE)

  private fun fieldString(v: Any?): String = when (v) {
    is Boolean -> if (v) "true" else "false"
    null -> ""
    else -> v.toString()
  }

  /** One serialized line (see pdfreader.cpp fieldLine) to the shape JS expects. */
  private fun parseFieldLine(line: String): Map<String, Any?>? {
    if (line.isEmpty()) return null
    val t = line.split('\t')
    if (t.size < 6) return null
    var i = 0
    val type = t[i++].toIntOrNull() ?: return null
    val flags = t[i++].toIntOrNull() ?: 0
    val name = b64d(t[i++])
    val value = b64d(t[i++])
    val nOpts = t[i++].toIntOrNull() ?: 0
    val options = ArrayList<String>(nOpts)
    repeat(nOpts) { if (i < t.size) options.add(b64d(t[i++])) }
    val nBoxes = if (i < t.size) t[i++].toIntOrNull() ?: 0 else 0
    val widgets = ArrayList<Map<String, Any?>>(nBoxes)
    repeat(nBoxes) {
      val parts = if (i < t.size) t[i++].split(',') else return@repeat
      if (parts.size == 5) {
        val page = parts[0].toIntOrNull() ?: return@repeat
        val l = parts[1].toFloatOrNull() ?: return@repeat
        val top = parts[2].toFloatOrNull() ?: return@repeat
        val r = parts[3].toFloatOrNull() ?: return@repeat
        val b = parts[4].toFloatOrNull() ?: return@repeat
        widgets.add(mapOf("page" to page, "x" to l.toDouble(), "y" to top.toDouble(), "width" to (r - l).toDouble(), "height" to (b - top).toDouble()))
      }
    }
    val out = HashMap<String, Any?>()
    out["name"] = name
    out["type"] = formTypeName(type)
    out["value"] = value
    out["flags"] = flags  // internal (multiline hint); stripped by forJs before it reaches JS
    out["isRequired"] = flags and 2 != 0
    out["isReadOnly"] = flags and 1 != 0
    out["widgets"] = widgets
    if (type == 2 || type == 3) out["isChecked"] = value.isNotEmpty() && value != "Off"
    if (type == 3 || type == 4 || type == 5) out["options"] = options
    return out
  }

  private fun parseFormFields(s: String?): List<Map<String, Any?>> =
    s?.lineSequence()?.filter { it.isNotEmpty() }?.mapNotNull { parseFieldLine(it) }?.toList() ?: emptyList()

  /** The public shape: without the internal flags field. */
  private fun forJs(f: Map<String, Any?>) = f - "flags"

  /** A page's content changed (a field was filled): re-rasterize it, drop cached values. */
  private fun refreshPage(page: Int) {
    renderer?.invalidate(page)
    formFieldCache = null
    invalidate()
  }

  fun getFormFields(done: (List<Map<String, Any?>>?, Throwable?) -> Unit) {
    withDocument({ d ->
      val fields = parseFormFields(Pdfium.formFields(d.handle)).map { forJs(it) }
      main.post { formFieldCache = fields }
      fields
    }, done)
  }

  fun setFormFieldValues(values: Map<String, Any?>, done: (Map<String, Any?>?, Throwable?) -> Unit) {
    withDocument({ d ->
      val fields = parseFormFields(Pdfium.formFields(d.handle)).associateBy { it["name"] as String }
      // Validate every requested field first: all-or-none.
      for ((name, raw) in values) {
        val f = fields[name] ?: throw CodedException("invalid-argument", "No form field named “$name”", null)
        if (f["isReadOnly"] == true) throw CodedException("not-permitted", "Form field “$name” is read-only", null)
        val type = f["type"]
        if ((type == "checkbox" || type == "radio") && raw !is Boolean && raw !is String && raw !is Number)
          throw CodedException("invalid-argument", "Field “$name” takes a boolean or string", null)
      }
      val pages = HashSet<Int>()
      for ((name, raw) in values) {
        if (Pdfium.setFormField(d.handle, name, fieldString(raw))) {
          @Suppress("UNCHECKED_CAST")
          (fields[name]?.get("widgets") as? List<Map<String, Any?>>)?.forEach { w -> (w["page"] as? Int)?.let { pages.add(it) } }
        }
      }
      main.post {
        formFieldCache = null
        pages.forEach { refreshPage(it) }
      }
      mapOf("updated" to values.size)
    }, done)
  }

  fun exportDocument(filePath: String?, done: (Map<String, Any?>?, Throwable?) -> Unit) {
    withDocument({ d ->
      val src = d.path ?: throw CodedException("not-supported", "This document is streamed or sealed; exporting a filled copy needs a local file", null)
      val out = if (!filePath.isNullOrEmpty()) filePath else {
        val f = File(src)
        File(f.parentFile, f.nameWithoutExtension + "-filled-" + (System.currentTimeMillis() / 1000) + ".pdf").absolutePath
      }
      if (File(out).canonicalPath == File(src).canonicalPath) throw CodedException("ERR_FILE", "The output must be a new file, not the document itself", null)
      if (!Pdfium.saveIncremental(d.handle, out)) throw CodedException("ERR_FILE", "Could not write the filled document", null)
      mapOf("filePath" to out)
    }, done)
  }

  /** True if a fillable field was at the point and the tap was handled. */
  private fun handleFormTap(x: Float, y: Float): Boolean {
    val d = doc ?: return false
    val page = pageAt(x, y)
    if (page < 0) return false
    val (nx, ny) = normalized(page, x, y)
    val field = Pdfium.formFieldAt(d.handle, page, nx, ny)?.let { parseFieldLine(it) } ?: return false
    when (field["type"]) {
      "checkbox", "radio" -> {
        val after = Pdfium.clickFormField(d.handle, page, nx, ny)
        if (after != null) {
          refreshPage(page)
          parseFieldLine(after)?.let { onFormChange(mapOf("field" to forJs(it))) }
        }
      }
      "text" -> presentTextEditor(field, page, nx, ny)
      "combo", "list" -> presentChoiceEditor(field, page, nx, ny)
      else -> return false
    }
    return true
  }

  private fun applyAndEmit(name: String, value: String, page: Int, nx: Float, ny: Float) {
    val d = doc ?: return
    if (Pdfium.setFormField(d.handle, name, value)) {
      refreshPage(page)
      Pdfium.formFieldAt(d.handle, page, nx, ny)?.let { parseFieldLine(it) }?.let { onFormChange(mapOf("field" to forJs(it))) }
    }
  }

  private fun presentTextEditor(field: Map<String, Any?>, page: Int, nx: Float, ny: Float) {
    val ctx = appContext.currentActivity ?: context
    val name = field["name"] as? String ?: ""
    val input = android.widget.EditText(ctx).apply {
      setText(field["value"] as? String ?: "")
      setSelection(text?.length ?: 0)
      if ((field["flags"] as? Int ?: 0) and (1 shl 12) == 0) setSingleLine()
    }
    val pad = (16 * density).toInt()
    val frame = android.widget.FrameLayout(ctx).apply { setPadding(pad, pad / 2, pad, 0); addView(input) }
    android.app.AlertDialog.Builder(ctx)
      .setTitle(if (name.isEmpty()) "Field" else name)
      .setView(frame)
      .setPositiveButton("Done") { _, _ -> applyAndEmit(name, input.text.toString(), page, nx, ny) }
      .setNegativeButton("Cancel", null)
      .show()
  }

  private fun presentChoiceEditor(field: Map<String, Any?>, page: Int, nx: Float, ny: Float) {
    val ctx = appContext.currentActivity ?: context
    val name = field["name"] as? String ?: ""
    @Suppress("UNCHECKED_CAST")
    val options = (field["options"] as? List<String>) ?: emptyList()
    if (options.isEmpty()) return
    val checked = options.indexOf(field["value"] as? String ?: "")
    android.app.AlertDialog.Builder(ctx)
      .setTitle(if (name.isEmpty()) "Choose" else name)
      .setSingleChoiceItems(options.toTypedArray(), checked) { dialog, which ->
        applyAndEmit(name, options[which], page, nx, ny)
        dialog.dismiss()
      }
      .setNegativeButton("Cancel", null)
      .show()
  }

  private var signatureEditing = false
  fun setSignatureEditing(value: Boolean?) {
    signatureEditing = value ?: false
    if (!signatureEditing) endEdit()
    inkSession.clear()
  }

  /** The annotation held, its page, and its box there (normalized). */
  private var editing: AnnotationStore.Annotation? = null
  private var editPage = 0
  private val editBox = RectF()
  /** Its strokes in a box 1000 wide. */
  private val editPaths = ArrayList<Path>()
  private var editAspect = 1f
  private var editPen = 1f

  /** Where the held annotation is on screen. */
  private fun editRect(out: RectF = RectF()): RectF {
    if (editPage !in pages.indices) return out.apply { setEmpty() }
    val p = screenRect(editPage, out)
    val w = p.width()
    val h = p.height()
    out.set(p.left + editBox.left * w, p.top + editBox.top * h, p.left + editBox.right * w, p.top + editBox.bottom * h)
    return out
  }

  private fun inkBox(a: AnnotationStore.Annotation): RectF {
    val b = RectF(Float.MAX_VALUE, Float.MAX_VALUE, -Float.MAX_VALUE, -Float.MAX_VALUE)
    for (s in a.strokes) for (k in 0 until s.size - 1 step 2) {
      b.left = min(b.left, s[k]); b.right = max(b.right, s[k])
      b.top = min(b.top, s[k + 1]); b.bottom = max(b.bottom, s[k + 1])
    }
    val p = pages[a.page]
    b.inset(-a.inkWidth / 2, -a.inkWidth / 2 * p.width() / p.height())
    return b
  }

  private fun beginEdit(a: AnnotationStore.Annotation) {
    if (a.page !in pages.indices || a.strokes.none { it.size >= 2 }) return
    val p = pages[a.page]
    val b = inkBox(a)
    editing = a
    editPage = a.page
    editBox.set(b)
    editAspect = (b.height() * p.height()) / (b.width() * p.width())
    editPen = a.inkWidth / b.width() * 1000f
    editPaths.clear()
    for (s in a.strokes) if (s.size >= 2) {
      editPaths += SignaturePad.inkPath(FloatArray(s.size) { k -> if (k % 2 == 0) (s[k] - b.left) / b.width() else (s[k] - b.top) / b.height() }, 1000f, 1000f * editAspect)
    }
    onSignatureEdit(mapOf("id" to a.id, "page" to a.page))
    invalidate()
    editLayer.invalidate()
  }

  fun endEdit() {
    // Called by setters, which may run before all of this is set up.
    if (editing == null) return
    editing = null
    editMode = 0
    editPaths.clear()
    onSignatureEdit(mapOf("id" to "", "page" to -1))
    invalidate()
    editLayer.invalidate()
  }

  /** The annotations were read again: the held one may be elsewhere (undo), or gone. */
  private fun followEdit() {
    val e = editing ?: return
    if (editMode != 0) return
    val now = annotations.values.asSequence().flatten().firstOrNull { it.id == e.id }
    if (now == null) endEdit() else if (now.updatedAt != e.updatedAt) beginEdit(now)
  }

  /** Puts a kept signature (SignatureStore) in the middle of what is on screen, held. */
  fun placeSignature(m: Map<String, Any?>): String? {
    val d = doc ?: return null
    if (pages.isEmpty()) return null
    val strokes = SignaturePad.readStrokes(m)
    if (strokes.isEmpty()) return null
    endEdit()
    val page = currentPage()
    val p = screenRect(page)
    val aspect = ((m["aspect"] as? Number)?.toFloat() ?: 0.4f).coerceIn(0.02f, 20f)
    // A third of the page wide, as on paper; not smaller than fingers can hold, not taller than a fifth of it.
    var w = max(0.34f * p.width(), min(96 * density, 0.8f * p.width()))
    if (w * aspect > 0.2f * p.height()) w = 0.2f * p.height() / aspect
    val h = w * aspect
    val seen = RectF(max(p.left, 0f), max(p.top, insetTop), min(p.right, width.toFloat()), min(p.bottom, height - insetBottom))
    val l = clamp(seen.centerX() - w / 2, p.left, p.right - w)
    val t = clamp(seen.centerY() - h / 2, p.top, p.bottom - h)
    val a = AnnotationStore.Annotation(
      id = java.util.UUID.randomUUID().toString(), doc = d.docKey, page = page, kind = "ink", text = SIGNATURE,
      color = AnnotationStore.parseColor(m["color"] as? String, Color.rgb(13, 71, 161)),
      strokes = strokes.map { s -> FloatArray(s.size) { k -> if (k % 2 == 0) (l + s[k] * w - p.left) / p.width() else (t + s[k] * h - p.top) / p.height() } },
      inkWidth = ((m["pen"] as? Number)?.toFloat() ?: 0.01f) * w / p.width(),
    )
    annotations = annotations + (page to (annotations[page].orEmpty() + a))
    keep { store.put(a) }
    beginEdit(a)
    performHapticFeedback(android.view.HapticFeedbackConstants.CONTEXT_CLICK)
    return a.id
  }

  /** Goes to an annotation; holds it when signatures are being edited. */
  fun showAnnotation(id: String): Boolean {
    val a = annotations.values.asSequence().flatten().firstOrNull { it.id == id } ?: return false
    if (a.page !in pages.indices) return false
    endEdit()
    val box = if (a.kind == "ink") inkBox(a) else a.bounds()
    if (paged) scrollToPage(a.page, animated = false)
    else {
      val p = pages[a.page]
      scroller.forceFinished(true)
      if (zoom > 1.01f) scrollXf = (p.left + box.centerX() * p.width()) * zoom - width / 2f
      scrollYf = (p.top + box.centerY() * p.height()) * zoom - insetTop - (height - insetTop - insetBottom) / 2
      clampScroll()
    }
    if (a.kind == "ink" && signatureEditing) beginEdit(a)
    invalidate()
    return true
  }

  fun deleteHeld() {
    val a = editing ?: return
    endEdit()
    annotations = annotations + (a.page to annotations[a.page].orEmpty().filter { it.id != a.id })
    invalidate()
    onSignatureEdit(mapOf("id" to "", "page" to a.page, "deleted" to a.id))
    keep { store.delete(a.id) }
  }

  /** 1 moving, 2 resizing by its corner, 3 pinching, 4 on the delete button. */
  private var editMode = 0
  private val editStart = RectF()
  private var editDownX = 0f
  private var editDownY = 0f
  private var editSpan = 1f
  private var editMoved = false

  /** The frame drawn around it, with room to hold it. */
  private fun editFrame(): RectF = editRect().apply {
    inset(-8 * density, -8 * density)
    val more = (40 * density - height()) / 2
    if (more > 0) inset(0f, -more)
  }

  private fun handleEditTouch(e: MotionEvent): Boolean {
    if (editing == null) {
      editMode = 0
      return false
    }
    when (e.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        val f = editFrame()
        val reach = 26 * density
        editMode = when {
          hypot(e.x - f.right, e.y - f.top) < reach -> 4
          hypot(e.x - f.right, e.y - f.bottom) < reach -> 2
          f.contains(e.x, e.y) -> 1
          else -> 0
        }
        if (editMode == 0) return false
        scroller.forceFinished(true)
        editRect(editStart)
        editDownX = e.x
        editDownY = e.y
        editMoved = false
        return true
      }
      MotionEvent.ACTION_POINTER_DOWN -> if (editMode == 1 || editMode == 2) {
        editMode = 3
        editRect(editStart)
        editSpan = max(1f, hypot(e.getX(0) - e.getX(1), e.getY(0) - e.getY(1)))
      }
      MotionEvent.ACTION_POINTER_UP -> if (editMode == 3 && e.pointerCount <= 2) {
        // On with the finger that stays.
        val i = if (e.actionIndex == 0) 1 else 0
        editMode = 1
        editRect(editStart)
        editDownX = e.getX(i)
        editDownY = e.getY(i)
      }
      MotionEvent.ACTION_MOVE -> {
        if (editMode == 0) return false
        val dx = e.x - editDownX
        val dy = e.y - editDownY
        if (!editMoved && editMode != 3 && hypot(dx, dy) < 4 * density) return true
        editMoved = true
        when (editMode) {
          1 -> moveEdit(editStart.left + dx, editStart.top + dy)
          2 -> sizeEdit(editStart.left, editStart.top, editStart.width() + (dx + dy / editAspect) / 2)
          3 -> if (e.pointerCount >= 2) {
            val w = editStart.width() * hypot(e.getX(0) - e.getX(1), e.getY(0) - e.getY(1)) / editSpan
            sizeEdit(editStart.centerX() - w / 2, editStart.centerY() - w * editAspect / 2, w)
          }
        }
        editLayer.postInvalidateOnAnimation()
      }
      MotionEvent.ACTION_UP -> {
        val m = editMode
        editMode = 0
        if (m == 0) return false
        if (m == 4) {
          if (!editMoved) deleteHeld()
        } else if (editMoved) saveEdit()
      }
      MotionEvent.ACTION_CANCEL -> {
        if (editMode == 0) return false
        editMode = 0
        if (editMoved) saveEdit()
      }
    }
    return editMode != 0 || e.actionMasked == MotionEvent.ACTION_UP || e.actionMasked == MotionEvent.ACTION_CANCEL
  }

  /** Its top left to (l, t) on screen: onto another page when its middle is there. */
  private fun moveEdit(l: Float, t: Float) {
    val w = editStart.width()
    val h = editStart.height()
    val under = pageAt(l + w / 2, t + h / 2)
    if (under >= 0) editPage = under
    val p = screenRect(editPage)
    val x = clamp(l, p.left, p.right - w)
    val y = clamp(t, p.top, p.bottom - h)
    editBox.set((x - p.left) / p.width(), (y - p.top) / p.height(), (x + w - p.left) / p.width(), (y + h - p.top) / p.height())
  }

  private fun sizeEdit(l: Float, t: Float, width: Float) {
    val p = screenRect(editPage)
    // It stays on the page, and large enough to hold again.
    val most = min(p.width(), p.height() / editAspect)
    var w = width.coerceIn(min(32 * density, most), most)
    if (editMode == 2) w = min(w, max(min(p.right - l, (p.bottom - t) / editAspect), min(32 * density, most)))
    val h = w * editAspect
    val x = clamp(l, p.left, p.right - w)
    val y = clamp(t, p.top, p.bottom - h)
    editBox.set((x - p.left) / p.width(), (y - p.top) / p.height(), (x + w - p.left) / p.width(), (y + h - p.top) / p.height())
  }

  private fun saveEdit() {
    val a = editing ?: return
    val b = inkBox(a)
    val moved = a.copy(
      page = editPage,
      strokes = a.strokes.map { s ->
        FloatArray(s.size) { k ->
          if (k % 2 == 0) editBox.left + (s[k] - b.left) / b.width() * editBox.width() else editBox.top + (s[k] - b.top) / b.height() * editBox.height()
        }
      },
      inkWidth = a.inkWidth * editBox.width() / b.width(),
      updatedAt = System.currentTimeMillis(),
    )
    editing = moved
    annotations = annotations + (a.page to annotations[a.page].orEmpty().filter { it.id != a.id })
    annotations = annotations + (moved.page to (annotations[moved.page].orEmpty() + moved))
    if (moved.page != a.page) onSignatureEdit(mapOf("id" to moved.id, "page" to moved.page))
    keep { store.put(moved) }
  }

  /** The held signature: only this is drawn again while it moves, not the pages. */
  private inner class EditLayer(context: Context) : android.view.View(context) {
    private val ink = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeCap = Paint.Cap.ROUND
      strokeJoin = Paint.Join.ROUND
    }
    private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      color = Color.rgb(26, 115, 232)
    }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val glyph = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeCap = Paint.Cap.ROUND
      color = Color.WHITE
    }

    init {
      isClickable = false
      importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    override fun onDraw(canvas: Canvas) {
      val a = editing ?: return
      canvas.clipRect(0, 0, width, height)
      val d = resources.displayMetrics.density
      val r = editRect()
      val k = r.width() / 1000f
      if (k <= 0) return
      canvas.save()
      canvas.translate(r.left, r.top)
      canvas.scale(k, k)
      ink.color = a.color
      ink.strokeWidth = max(1f / k, editPen)
      for (p in editPaths) canvas.drawPath(p, ink)
      canvas.restore()
      val f = editFrame()
      edge.strokeWidth = 1.5f * d
      fill.color = Color.argb(18, 26, 115, 232)
      canvas.drawRoundRect(f, 4 * d, 4 * d, fill)
      canvas.drawRoundRect(f, 4 * d, 4 * d, edge)
      glyph.strokeWidth = 2 * d
      val rad = 12 * d
      val g = 4.5f * d
      fill.color = Color.rgb(198, 40, 40)
      canvas.drawCircle(f.right, f.top, rad, fill)
      canvas.drawLine(f.right - g, f.top - g, f.right + g, f.top + g, glyph)
      canvas.drawLine(f.right - g, f.top + g, f.right + g, f.top - g, glyph)
      fill.color = Color.rgb(26, 115, 232)
      canvas.drawCircle(f.right, f.bottom, rad, fill)
      canvas.drawLine(f.right - g, f.bottom - g, f.right + g, f.bottom + g, glyph)
      canvas.drawLine(f.right + g, f.bottom + g, f.right + g, f.bottom - g * 0.2f, glyph)
      canvas.drawLine(f.right + g, f.bottom + g, f.right - g * 0.2f, f.bottom + g, glyph)
    }
  }

  /* --- reading progress ------------------------------------------------------------------- */

  private var read = BitSet()
  private var progressDirty = false
  private val saveProgress = Runnable { saveProgressNow() }

  private fun markRead(visible: List<Int>) {
    var changed = false
    for (i in visible) if (!read.get(i)) {
      read.set(i)
      changed = true
    }
    if (changed || currentPage() != lastSavedPage) {
      progressDirty = true
      main.removeCallbacks(saveProgress)
      main.postDelayed(saveProgress, 1500)
    }
  }

  private var lastSavedPage = -1

  private fun saveProgressNow() {
    main.removeCallbacks(saveProgress)
    val d = doc ?: return
    if (!progressDirty || pages.isEmpty()) return
    progressDirty = false
    val p = AnnotationStore.Progress(d.docKey, currentPage(), d.pageCount, read.clone() as BitSet, System.currentTimeMillis())
    lastSavedPage = p.page
    io.execute { store.saveProgress(p) }
  }

  /* --- minimap ------------------------------------------------------------------------------ */

  private var minimapDragging = false
  private var minimapPage = -1
  private val minimapBg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(46, 0, 0, 0) }
  private val minimapRead = Paint().apply { color = Color.argb(150, 26, 115, 232) }
  private val minimapNote = Paint().apply { color = Color.rgb(251, 192, 45) }
  private val minimapMark = Paint().apply { color = Color.rgb(229, 57, 53) }
  private val minimapView = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.rgb(26, 115, 232)
    style = Paint.Style.STROKE
    strokeWidth = 2 * density
  }
  private val bubblePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = BUBBLE }
  private val bubbleText = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    textSize = 14 * density
    textAlign = Paint.Align.CENTER
  }

  /*
   * The minimap: the whole document on one thin rail along the edge (the
   * bottom in horizontal mode), so a glance tells how far the reader is and
   * how much is left:
   *
   *  - what is read is filled, what is not stays light; chapters (the
   *    outline) are ticks; bookmarks, notes and highlights are dots beside it;
   *    search hits are orange ticks;
   *  - the thumb is what is on screen; while scrolling, a label beside it
   *    says the page and how far into the document that is;
   *  - drag it (or touch anywhere on the rail) to go anywhere: a card shows
   *    the page you will land on, its chapter, and how much of the book is
   *    read. Moving the finger away from the rail while dragging slows the
   *    scrub down (half, then a quarter), for one page at a time in a long book;
   *  - with `minimapAutoHide` (full screen) it shows while scrolling and fades
   *    out after.
   */
  private var minimapAutoHide = false
  fun setMinimapAutoHide(value: Boolean?) {
    minimapAutoHide = value == true
    railActiveAt = android.os.SystemClock.uptimeMillis()
    invalidate()
  }

  /** The outline, for the chapter ticks and the card: (page, title, level). */
  private var chapters: List<Triple<Int, String, Int>> = emptyList()
  private fun loadChapters() {
    outline { list, _ ->
      chapters = list?.mapNotNull { m ->
        val page = m["page"] as? Int ?: return@mapNotNull null
        Triple(page, m["title"] as? String ?: "", m["level"] as? Int ?: 0)
      } ?: emptyList()
      invalidate()
    }
  }

  private var railActiveAt = 0L
  private var railLastX = Float.NaN
  private var railLastY = Float.NaN
  /** Where the thumb is, as a fraction of the document (its top), during a drag. */
  private var railPos = 0f
  private var railTouchLast = 0f
  private var railSpeed = 1f

  private val railTrack = Paint(Paint.ANTI_ALIAS_FLAG)
  private val railRead = Paint(Paint.ANTI_ALIAS_FLAG)
  private val railTick = Paint()
  private val railThumb = Paint(Paint.ANTI_ALIAS_FLAG)
  private val railThumbBorder = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = 1.5f * density
  }
  private val railHit = Paint().apply { color = Color.rgb(255, 112, 0) }
  private val railLabel = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    textSize = 12 * density
    textAlign = Paint.Align.CENTER
  }
  private val cardTitle = android.text.TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    textSize = 14 * this@PdfReaderView.density
    isFakeBoldText = true
  }
  private val cardText = android.text.TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.argb(220, 255, 255, 255)
    textSize = 12.5f * this@PdfReaderView.density
  }
  private val cardBar = Paint(Paint.ANTI_ALIAS_FLAG)

  private fun accent() = colorAccent ?: when (pageTheme) {
    "night" -> Color.rgb(138, 180, 248)
    "sepia" -> Color.rgb(160, 82, 45)
    else -> Color.rgb(26, 115, 232)
  }

  private fun minimapTrack(): RectF {
    val thick = (if (minimapDragging) 12 else 8) * density
    return if (mode == Mode.VERTICAL) {
      // Right to left: on the left edge, where scroll bars go.
      if (rtl) RectF(8 * density, insetTop + 14 * density, 8 * density + thick, height - insetBottom - 14 * density)
      else RectF(width - thick - 8 * density, insetTop + 14 * density, width - 8 * density, height - insetBottom - 14 * density)
    } else {
      RectF(20 * density, height - insetBottom - thick - 10 * density, width - 20 * density, height - insetBottom - 10 * density)
    }
  }

  /** The rail's length, and a document fraction as a point along it. */
  private fun railLength(t: RectF) = if (mode == Mode.VERTICAL) t.height() else t.width()
  private fun railAt(t: RectF, fraction: Float) = if (mode == Mode.VERTICAL) t.top + fraction * t.height() else if (rtl) t.right - fraction * t.width() else t.left + fraction * t.width()

  /** A span a..b along the rail, as a rect across it. */
  private fun railSpan(t: RectF, a: Float, b: Float, outset: Float = 0f) =
    if (mode == Mode.VERTICAL) RectF(t.left - outset, min(a, b), t.right + outset, max(a, b)) else RectF(min(a, b), t.top - outset, max(a, b), t.bottom + outset)

  /** `d` px from the vertical rail towards the middle of the screen. */
  private fun inward(t: RectF, d: Float) = if (rtl) t.right + d else t.left - d

  /** Where page i starts, as a fraction of the document. */
  private fun pageFraction(i: Int): Float = if (mode == Mode.VERTICAL && !snapToPage) {
    if (contentH <= 0) 0f else pages[i.coerceIn(0, pages.size - 1)].top / contentH
  } else i.toFloat() / pages.size

  /** What is on screen: first and last fractions of the document. */
  private fun screenFractions(): Pair<Float, Float> = if (mode == Mode.VERTICAL && !snapToPage) {
    val total = contentH * zoom
    if (total <= 0) 0f to 1f else (scrollYf / total).coerceIn(0f, 1f) to ((scrollYf + height) / total).coerceIn(0f, 1f)
  } else {
    val p = currentPage()
    p.toFloat() / pages.size to (p + 1f) / pages.size
  }

  private fun chapterOf(page: Int): String? = chapters.lastOrNull { it.first <= page }?.second?.takeIf { it.isNotBlank() }

  private fun drawMinimap(canvas: Canvas) {
    if (!minimap || pages.size < 2) return
    val now = android.os.SystemClock.uptimeMillis()
    // Scrolled since the last frame: the rail wakes up.
    if (scrollXf != railLastX || scrollYf != railLastY) {
      if (!railLastX.isNaN()) railActiveAt = now
      railLastX = scrollXf
      railLastY = scrollYf
    }
    val idle = now - railActiveAt
    val alpha = when {
      minimapDragging -> 1f
      !minimapAutoHide -> 1f
      idle < 1200 -> 1f
      idle < 1500 -> 1f - (idle - 1200) / 300f
      else -> 0f
    }
    if (minimapAutoHide && alpha > 0f && !minimapDragging) postInvalidateDelayed(if (idle < 1200) 1200 - idle else 16)
    if (alpha <= 0f) return
    val night = pageTheme == "night"
    val accent = accent()
    val t = minimapTrack()
    val vertical = mode == Mode.VERTICAL
    // A layer only while fading: it costs a full-screen buffer.
    val layer = if (alpha < 1f) canvas.saveLayerAlpha(0f, 0f, width.toFloat(), height.toFloat(), (alpha * 255).toInt()) else canvas.save()
    val radius = t.width().coerceAtMost(t.height()) / 2

    // The rail: unread light, read filled.
    railTrack.color = colorTrack ?: if (night) Color.argb(110, 255, 255, 255) else Color.argb(70, 60, 64, 67)
    canvas.drawRoundRect(t, radius, radius, railTrack)
    railRead.color = Color.argb(if (night) 170 else 150, Color.red(accent), Color.green(accent), Color.blue(accent))
    canvas.save()
    val clip = android.graphics.Path().apply { addRoundRect(t, radius, radius, android.graphics.Path.Direction.CW) }
    canvas.clipPath(clip)
    var i = read.nextSetBit(0)
    while (i in pages.indices) {
      var j = i
      while (j + 1 < pages.size && read.get(j + 1)) j++
      val a = railAt(t, pageFraction(i))
      var b = railAt(t, if (j + 1 < pages.size) pageFraction(j + 1) else 1f)
      if (abs(b - a) < 1.5f) b = a + (if (b >= a) 1.5f else -1.5f)
      canvas.drawRect(railSpan(t, a, b), railRead)
      i = read.nextSetBit(j + 1)
    }
    // Search hits.
    for (page in searchHits.keys) {
      if (page !in pages.indices) continue
      val p = railAt(t, pageFraction(page) + 0.5f * ((if (page + 1 < pages.size) pageFraction(page + 1) else 1f) - pageFraction(page)))
      canvas.drawRect(railSpan(t, p - density, p + density), railHit)
    }
    canvas.restore()

    // Chapters: ticks across the rail (top level only when there are many).
    railTick.color = if (night) Color.argb(200, 255, 255, 255) else Color.argb(170, 32, 33, 36)
    val top = chapters.count { it.third == 0 }
    for ((page, _, level) in chapters) {
      if (page !in pages.indices || page == 0) continue
      if (level > 0 && top > 1) continue
      val p = railAt(t, pageFraction(page))
      if (vertical) canvas.drawRect(if (rtl) t.left else t.left - 3 * density, p - 0.75f * density, if (rtl) t.right + 3 * density else t.right, p + 0.75f * density, railTick)
      else canvas.drawRect(p - 0.75f * density, t.top - 3 * density, p + 0.75f * density, t.bottom, railTick)
    }

    // Bookmarks (red) and notes or highlights (yellow) beside the rail.
    val dot = 2.6f * density
    for ((page, list) in annotations) {
      if (page !in pages.indices) continue
      val p = railAt(t, pageFraction(page) + 0.5f * ((if (page + 1 < pages.size) pageFraction(page + 1) else 1f) - pageFraction(page)))
      if (list.any { it.kind == "bookmark" }) {
        if (vertical) canvas.drawCircle(inward(t, 7 * density), p, dot, minimapMark) else canvas.drawCircle(p, t.top - 7 * density, dot, minimapMark)
      }
      if (list.any { it.kind != "bookmark" }) {
        if (vertical) canvas.drawCircle(inward(t, 14 * density), p, dot, minimapNote) else canvas.drawCircle(p, t.top - 14 * density, dot, minimapNote)
      }
    }

    // The thumb: what is on screen.
    val (f0, f1) = screenFractions()
    val minLen = 26 * density
    val pad = 2.5f * density
    val thumb = if (vertical) {
      var a = railAt(t, f0)
      var b = railAt(t, f1)
      if (b - a < minLen) {
        val c = (a + b) / 2
        a = clamp(c - minLen / 2, t.top, t.bottom - minLen)
        b = a + minLen
      }
      RectF(t.left - pad, a, t.right + pad, b)
    } else {
      var a = min(railAt(t, f0), railAt(t, f1))
      var b = max(railAt(t, f0), railAt(t, f1))
      if (b - a < minLen) {
        val c = (a + b) / 2
        a = clamp(c - minLen / 2, t.left, t.right - minLen)
        b = a + minLen
      }
      RectF(a, t.top - pad, b, t.bottom + pad)
    }
    railThumb.color = accent
    railThumbBorder.color = if (night) Color.rgb(30, 31, 34) else Color.WHITE
    val tr = (if (vertical) thumb.width() else thumb.height()) / 2
    canvas.drawRoundRect(thumb, tr, tr, railThumb)
    canvas.drawRoundRect(thumb, tr, tr, railThumbBorder)

    val page = if (minimapDragging && minimapPage >= 0) minimapPage else currentPage()
    if (!minimapDragging && idle < 1200 && railActiveAt > 0 && (!scroller.isFinished || idle < 1200)) {
      // While scrolling: where this is.
      val where = label("railBubble", "page" to page + 1, "count" to pages.size, "percent" to ((page + 1) * 100f / pages.size).toInt())
      val w = railLabel.measureText(where) + 16 * density
      val h = 24 * density
      // Next to the thumb, a small gap away from it.
      val gap = 8 * density
      val box = if (vertical) {
        val cy = clamp(thumb.centerY(), h / 2, height - h / 2)
        if (rtl) RectF(t.right + gap, cy - h / 2, t.right + gap + w, cy + h / 2)
        else RectF(t.left - w - gap, cy - h / 2, t.left - gap, cy + h / 2)
      } else {
        val cx = clamp(thumb.centerX(), w / 2, width - w / 2)
        RectF(cx - w / 2, t.top - h - gap, cx + w / 2, t.top - gap)
      }
      canvas.drawRoundRect(box, h / 2, h / 2, bubblePaint)
      canvas.drawText(where, box.centerX(), box.centerY() + 4.3f * density, railLabel)
    }
    canvas.restoreToCount(layer)

    if (minimapDragging && minimapPage >= 0) drawRailCard(canvas, t, thumb, minimapPage)
  }

  /** While dragging: the page you will land on, its chapter, and how much of the book is read. */
  private fun drawRailCard(canvas: Canvas, t: RectF, thumb: RectF, page: Int) {
    val r = renderer
    val bitmap = r?.thumbCache?.get(page)
    if (bitmap == null) r?.wantThumb(page, render = true)
    // Neighbors too, so a slow scrub finds them ready.
    if (page + 1 < pages.size) r?.wantThumb(page + 1, render = true)
    if (page > 0) r?.wantThumb(page - 1, render = true)
    val vertical = mode == Mode.VERTICAL
    val cw = 180 * density
    val innerW = cw - 20 * density
    val imgH = (innerW * (doc?.aspect(page) ?: 1.414f)).coerceAtMost(190 * density)
    val imgW = imgH / (doc?.aspect(page) ?: 1.414f)
    val chapter = chapterOf(page)
    val ch = 10 * density + imgH + 10 * density + (if (chapter != null) 22 * density else 0f) + 20 * density + 20 * density + 18 * density + (if (railSpeed < 1f) 22 * density else 0f) + 12 * density
    val card = if (vertical) {
      val top = clamp(thumb.centerY() - ch / 2, insetTop + 6 * density, height - insetBottom - ch - 6 * density)
      if (rtl) RectF(t.right + 30 * density, top, t.right + 30 * density + cw, top + ch) else RectF(t.left - cw - 30 * density, top, t.left - 30 * density, top + ch)
    } else {
      val left = clamp(thumb.centerX() - cw / 2, 6 * density, width - cw - 6 * density)
      RectF(left, t.top - ch - 30 * density, left + cw, t.top - 30 * density)
    }
    canvas.drawRoundRect(card, 14 * density, 14 * density, bubblePaint)
    var y = card.top + 10 * density
    val img = RectF(card.centerX() - imgW / 2, y, card.centerX() + imgW / 2, y + imgH)
    if (bitmap != null) canvas.drawBitmap(bitmap, null, img, pagePaint) else canvas.drawRect(img, placeholder)
    y += imgH + 10 * density
    val left = card.left + 10 * density
    if (chapter != null) {
      val c = android.text.TextUtils.ellipsize(chapter, cardTitle, innerW, android.text.TextUtils.TruncateAt.END).toString()
      canvas.drawText(c, left, y + 15 * density, cardTitle)
      y += 22 * density
    }
    canvas.drawText(label("cardPage", "page" to page + 1, "count" to pages.size), left, y + 13 * density, if (chapter == null) cardTitle else cardText)
    y += 20 * density
    val done = read.cardinality()
    val pct = (done * 100f / pages.size).toInt()
    canvas.drawText(label("cardRead", "percent" to pct, "read" to done, "count" to pages.size), left, y + 13 * density, cardText)
    y += 22 * density
    // The book as a bar: what is read, and where this page is.
    val bar = RectF(left, y, card.right - 10 * density, y + 5 * density)
    cardBar.color = Color.argb(70, Color.red(railLabel.color), Color.green(railLabel.color), Color.blue(railLabel.color))
    canvas.drawRoundRect(bar, 2.5f * density, 2.5f * density, cardBar)
    cardBar.color = accent()
    canvas.drawRoundRect(RectF(bar.left, bar.top, bar.left + bar.width() * done / pages.size, bar.bottom), 2.5f * density, 2.5f * density, cardBar)
    cardBar.color = Color.WHITE
    val at = bar.left + bar.width() * (page + 0.5f) / pages.size
    canvas.drawRect(at - density, bar.top - 3 * density, at + density, bar.bottom + 3 * density, cardBar)
    y += 16 * density
    if (railSpeed < 1f) canvas.drawText(label(if (railSpeed <= 0.25f) "scrubQuarter" else "scrubHalf"), left, y + 13 * density, cardText)
  }

  private fun handleMinimapTouch(e: MotionEvent): Boolean {
    if (!minimap || pages.size < 2) return false
    val t = minimapTrack()
    val vertical = mode == Mode.VERTICAL
    // Hidden in full screen: only a scroll brings it back.
    val hidden = minimapAutoHide && android.os.SystemClock.uptimeMillis() - railActiveAt > 1500
    when (e.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        if (hidden) return false
        // A bookmark ribbon near the rail keeps its taps.
        if (ribbonAt(e.x, e.y) != null) return false
        val hit = if (vertical) (if (rtl) e.x <= t.right + 18 * density else e.x >= t.left - 18 * density) && e.y in (t.top - 10 * density)..(t.bottom + 10 * density)
        else e.y >= t.top - 28 * density && e.y <= t.bottom + 12 * density && e.x in (t.left - 10 * density)..(t.right + 10 * density)
        if (!hit) return false
        minimapDragging = true
        scroller.forceFinished(true)
        clearSelection()
        val (f0, f1) = screenFractions()
        val along = if (vertical) (e.y - t.top) / t.height() else if (rtl) (t.right - e.x) / t.width() else (e.x - t.left) / t.width()
        // On the thumb: grab it where it is. Elsewhere: the thumb comes under the finger.
        railPos = if (along in f0..f1) f0 else (along - (f1 - f0) / 2).coerceIn(0f, 1f)
        railTouchLast = if (vertical) e.y else e.x
        railSpeed = 1f
        railSeek()
        return true
      }
      MotionEvent.ACTION_MOVE -> if (minimapDragging) {
        // Away from the rail: finer steps.
        val away = if (vertical) (if (rtl) e.x - t.right else t.left - e.x) else t.top - e.y
        railSpeed = when {
          away > 150 * density -> 0.25f
          away > 70 * density -> 0.5f
          else -> 1f
        }
        val pos = if (vertical) e.y else e.x
        // Right to left, horizontally: the rail runs from the right.
        val step = (pos - railTouchLast) / railLength(t) * (if (!vertical && rtl) -1f else 1f)
        railPos = (railPos + step * railSpeed).coerceIn(0f, 1f)
        railTouchLast = pos
        railSeek()
        return true
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> if (minimapDragging) {
        minimapDragging = false
        if (paged && minimapPage >= 0) scrollToPage(minimapPage, animated = false)
        minimapPage = -1
        railActiveAt = android.os.SystemClock.uptimeMillis()
        invalidate()
        return true
      }
    }
    return false
  }

  /** For tests: a swipe from (x0, y0) to (x1, y1), fractions of the view, in `ms`, as a finger would. */
  fun simulateSwipe(x0: Float, y0: Float, x1: Float, y1: Float, ms: Int) {
    val down = android.os.SystemClock.uptimeMillis()
    val steps = 8
    fun send(action: Int, f: Float, t: Long) {
      val e = MotionEvent.obtain(down, t, action, (x0 + (x1 - x0) * f) * width, (y0 + (y1 - y0) * f) * height, 0)
      dispatchTouchEvent(e)
      e.recycle()
    }
    send(MotionEvent.ACTION_DOWN, 0f, down)
    for (k in 1..steps) send(MotionEvent.ACTION_MOVE, k / steps.toFloat(), down + ms * k / steps)
    send(MotionEvent.ACTION_UP, 1f, down + ms)
  }

  /** For tests: a finger on the minimap, `along` it (0..1) and `away` from it (dp); action 0 down, 2 move, 1 up. */
  private var railDownAt = 0L
  fun simulateRail(action: Int, along: Float, away: Float) {
    val t = minimapTrack()
    val now = android.os.SystemClock.uptimeMillis()
    if (action == MotionEvent.ACTION_DOWN) railDownAt = now
    val x = if (mode == Mode.VERTICAL) (if (rtl) t.centerX() + away * density else t.centerX() - away * density) else if (rtl) t.right - along * t.width() else t.left + along * t.width()
    val y = if (mode == Mode.VERTICAL) t.top + along * t.height() else t.centerY() - away * density
    val e = MotionEvent.obtain(railDownAt, now, action, x, y, 0)
    dispatchTouchEvent(e)
    e.recycle()
  }

  private fun railSeek() {
    if (mode == Mode.VERTICAL && !snapToPage) {
      scrollYf = railPos * contentH * zoom
      clampScroll()
      minimapPage = currentPage()
    } else {
      minimapPage = (railPos * pages.size).toInt().coerceIn(0, pages.size - 1)
      scrollToPage(minimapPage, animated = false)
    }
    railActiveAt = android.os.SystemClock.uptimeMillis()
    invalidate()
  }

  /* --- drawing ------------------------------------------------------------------------- */

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val r = renderer ?: return
    if (pages.isEmpty()) return
    // React Native does not clip children: pages above the view would draw over its neighbors.
    canvas.clipRect(0, 0, width, height)
    val moving = !scroller.isFinished || scaling || zoomAnimator != null || minimapDragging
    val visible = visiblePages()
    val wants = ArrayList<PageRenderer.Key>()
    hitRects.clear()
    cornerRects.clear()

    for (i in visible) {
      val p = pages[i]
      dst.set(p.left * zoom - scrollXf, p.top * zoom - scrollYf, p.right * zoom - scrollXf, p.bottom * zoom - scrollYf)
      val pageRect = RectF(dst)
      val baseKey = PageRenderer.Key(i, p.width().roundToInt())
      wants += baseKey
      val base = r.cache.get(baseKey)
      if (base != null) {
        canvas.drawBitmap(base, null, dst, pagePaint)
      } else {
        // Until the page renders: its stored thumbnail if it was seen before.
        val thumb = r.thumbCache.get(i)
        if (thumb != null) canvas.drawBitmap(thumb, null, dst, pagePaint)
        else {
          canvas.drawRect(dst, placeholder)
          canvas.drawText("${i + 1}", dst.centerX(), dst.centerY(), labelPaint)
          r.wantThumb(i)
        }
        // Could not load it (offline, server down, quota): say so, it retries.
        r.failures[i]?.let { f ->
          canvas.drawText(label("pageRetrying", "page" to i + 1), dst.centerX(), dst.centerY() + 24 * density, labelPaint)
          label("pageError", "page" to i + 1, "message" to f.message).take(60).takeIf { it.isNotEmpty() }?.let {
            canvas.drawText(it, dst.centerX(), dst.centerY() + 44 * density, labelPaint)
          }
        }
      }
      // Zoomed and at rest: sharp tiles over the stretched page.
      if (zoom > 1.15f && !moving) drawTiles(canvas, r, i, RectF(pageRect), wants)
      drawSearchHits(canvas, i, pageRect)
      drawTargets(canvas, i, pageRect)
      drawAnnotations(canvas, i, pageRect)
      doc?.watermark?.takeIf { it.isNotEmpty() }?.let { drawWatermark(canvas, it, RectF(pageRect)) }
    }
    drawMinimap(canvas)
    drawPageTimer(canvas)
    // Last, over everything: the invisible mark that names the license.
    doc?.mark?.draw(canvas, width, height)
    val onScreen = wants.size
    // Neighbors after the visible pages: two before, three after.
    val first = visible.firstOrNull() ?: 0
    val last = visible.lastOrNull() ?: 0
    for (i in (last + 1)..min(last + 3, pages.size - 1)) wants += PageRenderer.Key(i, pages[i].width().roundToInt())
    for (i in (first - 1) downTo max(first - 2, 0)) wants += PageRenderer.Key(i, pages[i].width().roundToInt())
    r.want(wants, onScreen)
    resolveSizesNear(first, last)

    // Pages that stayed on screen count as read.
    if (!moving) {
      markRead(visible)
      // Not while the pages move by themselves: each takes a 14 MB render and a
      // scan for codes, which pile up behind a fast auto scroll. One at a time otherwise.
      if (!autoScroll && tool != "ink" && targetsLoading.isEmpty()) visible.firstOrNull { it !in targets }?.let { p ->
        val now = android.os.SystemClock.uptimeMillis()
        val at = Triple(scrollXf, scrollYf, zoom)
        if (restSince == 0L || at != restAt) {
          restSince = now
          restAt = at
        }
        val wait = restSince + TARGETS_AFTER_MS - now
        if (wait <= 0) loadTargets(p) else postInvalidateDelayed(wait)
      }
    } else {
      restSince = 0L
    }

    val page = currentPage()
    if (page != lastPage) {
      pageTurned(lastPage, page)
      lastPage = page
      onPageChange(mapOf("page" to page, "pageCount" to pages.size, "readPages" to read.cardinality()))
      updateA11y()
    }
  }

  private fun drawWatermark(canvas: Canvas, text: String, page: RectF) {
    canvas.save()
    canvas.clipRect(page)
    canvas.rotate(-30f, page.centerX(), page.centerY())
    val stepY = 140 * density * zoom.coerceAtMost(2f)
    val stepX = watermarkPaint.measureText(text) + 80 * density
    var y = page.top - page.height() / 2
    var row = 0
    while (y < page.bottom + page.height() / 2) {
      var x = page.left - page.width() / 2 + (row % 2) * stepX / 2
      while (x < page.right + page.width() / 2) {
        canvas.drawText(text, x, y, watermarkPaint)
        x += stepX
      }
      y += stepY
      row++
    }
    canvas.restore()
  }

  private fun visiblePages(): List<Int> {
    // Not open (yet): taps come all the same.
    if (pages.isEmpty()) return emptyList()
    val left = scrollXf / zoom
    val top = scrollYf / zoom
    val right = (scrollXf + width) / zoom
    val bottom = (scrollYf + height) / zoom
    val center = currentPage()
    val out = ArrayList<Int>()
    // Pages are ordered along the scroll axis: walk out from the current one.
    var i = center
    while (i >= 0 && pages[i].bottom >= top && pages[i].right >= left) { out.add(0, i); i-- }
    i = center + 1
    while (i < pages.size && pages[i].top <= bottom && pages[i].left <= right) { out.add(i); i++ }
    // Most urgent first: the current page, then the others.
    out.remove(center)
    out.add(0, center)
    return out.filter { RectF.intersects(pages[it], RectF(left, top, right, bottom)) }
  }

  /* --- accessibility ----------------------------------------------------------------- */

  /** Rebuilds the a11y tree for the pages on screen and loads their text. */
  private fun updateA11y() {
    visiblePages().forEach { ensureA11yText(it) }
    a11yHelper.invalidateRoot()
  }

  /** Page text for the a11y node, loaded once on the render thread. */
  private fun ensureA11yText(page: Int) {
    if (a11yText.containsKey(page)) return
    a11yText[page] = "" // reserve, so one request per page
    withTextPage(page) { t ->
      a11yText[page] = t?.text?.trim().orEmpty()
      a11yHelper.invalidateVirtualView(page)
    }
  }

  private fun a11yLabelFor(page: Int): String {
    val label = a11yLabel.replace("{page}", (page + 1).toString()).replace("{pageCount}", pages.size.toString())
    val text = a11yText[page]?.takeIf { it.isNotBlank() } ?: return label
    return "$label. $text"
  }

  private inner class PdfA11yHelper : ExploreByTouchHelper(this@PdfReaderView) {
    override fun getVirtualViewAt(x: Float, y: Float): Int {
      val page = pageAt(x, y)
      return if (page >= 0) page else INVALID_ID
    }

    override fun getVisibleVirtualViews(ids: MutableList<Int>) {
      visiblePages().sorted().forEach { ids.add(it) }
    }

    override fun onPopulateNodeForVirtualView(id: Int, node: AccessibilityNodeInfoCompat) {
      node.contentDescription = a11yLabelFor(id)
      node.className = "android.widget.TextView"
      node.isFocusable = true
      val r = RectF()
      screenRect(id, r)
      val bounds = Rect(
        r.left.toInt().coerceIn(0, width),
        r.top.toInt().coerceIn(0, height),
        r.right.toInt().coerceIn(0, width),
        r.bottom.toInt().coerceIn(0, height),
      )
      if (bounds.width() <= 0 || bounds.height() <= 0) bounds.set(0, 0, 1, 1)
      node.setBoundsInParent(bounds)
    }

    override fun onPerformActionForVirtualView(id: Int, action: Int, arguments: android.os.Bundle?) = false

    override fun onInitializeAccessibilityNodeInfo(host: android.view.View, info: AccessibilityNodeInfoCompat) {
      super.onInitializeAccessibilityNodeInfo(host, info)
      // Page by page with TalkBack's scroll gestures.
      info.isScrollable = pages.size > 1
      if (currentPage() < pages.size - 1) info.addAction(AccessibilityNodeInfoCompat.ACTION_SCROLL_FORWARD)
      if (currentPage() > 0) info.addAction(AccessibilityNodeInfoCompat.ACTION_SCROLL_BACKWARD)
    }

    override fun performAccessibilityAction(host: android.view.View, action: Int, args: android.os.Bundle?): Boolean {
      when (action) {
        AccessibilityNodeInfoCompat.ACTION_SCROLL_FORWARD -> if (currentPage() < pages.size - 1) { goToPage(currentPage() + 1, false); return true }
        AccessibilityNodeInfoCompat.ACTION_SCROLL_BACKWARD -> if (currentPage() > 0) { goToPage(currentPage() - 1, false); return true }
      }
      return super.performAccessibilityAction(host, action, args)
    }
  }

  private fun drawTiles(canvas: Canvas, r: PageRenderer, page: Int, onScreen: RectF, wants: MutableList<PageRenderer.Key>) {
    // Rendered width of the page at this zoom, in steps of 25% so a small
    // pinch does not throw away every tile.
    val level = (floor(zoom * 4) / 4f).coerceAtLeast(1.25f)
    val pageW = (pages[page].width() * level).roundToInt()
    val pageH = (pageW * (pages[page].height() / pages[page].width())).roundToInt()
    val scale = onScreen.width() / pageW
    // Part of the page on screen, in rendered pixels.
    val vx0 = ((0 - onScreen.left) / scale).coerceAtLeast(0f)
    val vy0 = ((0 - onScreen.top) / scale).coerceAtLeast(0f)
    val vx1 = ((width - onScreen.left) / scale).coerceAtMost(pageW.toFloat())
    val vy1 = ((height - onScreen.top) / scale).coerceAtMost(pageH.toFloat())
    if (vx1 <= vx0 || vy1 <= vy0) return
    var ty = (vy0 / tileSize).toInt() * tileSize
    while (ty < vy1) {
      var tx = (vx0 / tileSize).toInt() * tileSize
      while (tx < vx1) {
        val key = PageRenderer.Key(page, pageW, tx, ty, tileSize)
        wants.add(0, key)
        r.cache.get(key)?.let { tile ->
          src.set(0, 0, tile.width, tile.height)
          dst.set(
            onScreen.left + tx * scale,
            onScreen.top + ty * scale,
            onScreen.left + (tx + tile.width) * scale,
            onScreen.top + (ty + tile.height) * scale,
          )
          canvas.drawBitmap(tile, src, dst, pagePaint)
        }
        tx += tileSize
      }
      ty += tileSize
    }
  }

  /* --- pages drawn by other views (PdfPageImage) ------------------------------------------- */

  /** Views showing a page of this reader: redrawn when it is. Null while View's constructor runs. */
  private val followers: MutableSet<android.view.View>? = java.util.Collections.newSetFromMap(java.util.WeakHashMap())
  fun addFollower(v: android.view.View) { followers?.add(v) }
  fun removeFollower(v: android.view.View) { followers?.remove(v) }

  override fun invalidate() {
    super.invalidate()
    followers?.forEach { it.invalidate() }
    // It moves with the pages.
    @Suppress("UNNECESSARY_SAFE_CALL")
    if (editing != null) editLayer?.invalidate()
  }

  fun renderPage(page: Int, w: Int, h: Int, still: () -> Boolean, done: (Bitmap?, String?) -> Unit) {
    val r = renderer
    if (r == null || page !in pages.indices) return done(null, null)
    r.renderImage(page, w, h, still, done)
  }

  /** A page as the reader shows it, marks included, in `box` of another view. */
  fun drawPageImage(canvas: Canvas, page: Int, box: RectF, bitmap: Bitmap?) {
    if (page !in pages.indices) return
    val image = bitmap ?: renderer?.thumbCache?.get(page)
    if (image == null) canvas.drawRect(box, placeholder) else canvas.drawBitmap(image, null, box, pagePaint)
    // Where the annotations are is for touches on this view: kept as it is.
    val hits = HashMap(hitRects)
    val corners = HashMap(cornerRects)
    val ribbon = bookmarkCorner
    bookmarkCorner = false
    drawAnnotations(canvas, page, RectF(box))
    bookmarkCorner = ribbon
    hitRects.clear()
    hitRects.putAll(hits)
    cornerRects.clear()
    cornerRects.putAll(corners)
    doc?.watermark?.takeIf { it.isNotEmpty() }?.let { drawWatermark(canvas, it, RectF(box)) }
    doc?.mark?.draw(canvas, box.width().roundToInt(), box.height().roundToInt())
  }

  /** A number to find this reader by, from another view. */
  private val number = ++numbers

  init {
    byNumber[number] = java.lang.ref.WeakReference(this)
  }

  companion object {
    /** The readers that hold FLAG_SECURE on each window (secureWindow). */
    private val securing = java.util.WeakHashMap<android.view.Window, MutableSet<PdfReaderView>>()
    /** The reader's own words, in English; `labels` from JS replaces any of them. */
    val LABELS = mapOf(
      "railBubble" to "{page} · {percent}%",
      "cardPage" to "Page {page} of {count}",
      "cardRead" to "Read {percent}% · {read} of {count} pages",
      "scrubHalf" to "Half-speed scrubbing",
      "scrubQuarter" to "Quarter-speed scrubbing",
      "pageRetrying" to "Can't load this page, retrying…",
      "pageError" to "{message}",
    )
    /** The minimap's bubble and card, unless the app gives its own color. */
    private val BUBBLE = Color.argb(245, 32, 33, 36)
    /** The `text` of handwriting that is a signature. */
    const val SIGNATURE = "signature"

    private var numbers = 0
    private val byNumber = HashMap<Int, java.lang.ref.WeakReference<PdfReaderView>>()

    fun byId(id: Int): PdfReaderView? = byNumber[id]?.get()
  }

  /* --- for the module ---------------------------------------------------------------------- */

  val currentDocument: ReaderDocument? get() = doc
  fun currentPageIndex() = currentPage()

  /** A file and a plain URL always print; a sealed book only when its license grants it. */
  val canPrint: Boolean
    get() = doc?.let { it.licenseId == null || it.rights["canPrint"] == true } ?: false

  /**
   * Prints the open document through [PdfPrint]. A file prints straight from its
   * path; a URL or a sealed book is read in full into a temporary file first.
   */
  fun printDocument(activity: android.app.Activity, jobName: String?, done: (Boolean) -> Unit, fail: (Throwable) -> Unit) {
    val d = doc ?: return fail(IllegalStateException("No document is open"))
    if (!canPrint) return fail(SecurityException("Printing is not allowed for this book"))
    val name = jobName ?: d.path?.substringAfterLast('/') ?: "Document"
    val path = d.path
    if (path != null) {
      activity.runOnUiThread { PdfPrint.print(activity, java.io.File(path), name, done) }
      return
    }
    io.execute {
      try {
        val tmp = java.io.File.createTempFile("print-", ".pdf", context.cacheDir)
        java.io.FileOutputStream(tmp).use { out ->
          var pos = 0L
          val chunk = 1 shl 20
          while (pos < d.length) {
            val n = minOf(chunk.toLong(), d.length - pos).toInt()
            val part = d.read(pos, n)
            if (part.isEmpty()) break
            out.write(part)
            pos += part.size
          }
        }
        activity.runOnUiThread { PdfPrint.print(activity, tmp, name) { ok -> tmp.delete(); done(ok) } }
      } catch (e: Throwable) {
        activity.runOnUiThread { fail(e) }
      }
    }
  }

  /** Runs on the render thread with the open document. */
  fun <T> withDocument(work: (ReaderDocument) -> T, done: (T?, Throwable?) -> Unit) {
    val r = renderer ?: return done(null, IllegalStateException("No document"))
    r.withDocument(work, done)
  }
}
