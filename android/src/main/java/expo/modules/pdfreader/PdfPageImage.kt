package expo.modules.pdfreader

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.os.SystemClock
import android.view.ViewTreeObserver
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * A page of the document a [PdfReaderView] has open, as an image among other
 * views: the scans of the text view. The pixels never leave native code, and
 * it draws what the reader draws over a page: the day, sepia or night colors,
 * highlights and handwriting, and the marks of a protected book.
 *
 * It holds a bitmap only near the screen, so a long list of scans costs a few
 * pages of memory.
 */
class PdfPageImage(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var readerId = 0
  private var page = -1
  private var bitmap: Bitmap? = null
  /** The reader, page and width of [bitmap], or of the request on its way. */
  private var wanted: Triple<Int, Int, Int>? = null
  private var loading = false
  /** Read by the render thread. */
  @Volatile private var near = false
  private var failure: String? = null
  private var retryAt = 0L
  private val at = IntArray(2)
  private val box = RectF()
  private val label = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.rgb(150, 150, 150)
    textAlign = Paint.Align.CENTER
    textSize = 14 * resources.displayMetrics.density
  }

  init {
    setWillNotDraw(false)
  }

  fun setReader(id: Int) {
    if (id == readerId) return
    reader()?.removeFollower(this)
    readerId = id
    if (isAttachedToWindow) reader()?.addFollower(this)
    drop()
  }

  fun setPage(value: Int) {
    if (value == page) return
    page = value
    drop()
  }

  private fun reader() = PdfReaderView.byId(readerId)

  private val beforeDraw = ViewTreeObserver.OnPreDrawListener {
    check()
    true
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnPreDrawListener(beforeDraw)
    reader()?.addFollower(this)
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(beforeDraw)
    reader()?.removeFollower(this)
    near = false
    drop()
    super.onDetachedFromWindow()
  }

  private fun drop() {
    bitmap = null
    wanted = null
    failure = null
    retryAt = 0
    invalidate()
  }

  /** Loads within a screen of the window, lets go beyond two. */
  private fun check() {
    if (width == 0 || height == 0) return
    getLocationInWindow(at)
    val screen = rootView.height
    val away = maxOf(at[1] - screen, -(at[1] + height), 0)
    near = away <= screen
    if (near) load()
    else if (away > screen * 2 && !loading) {
      bitmap = null
      wanted = null
    }
  }

  private fun load() {
    val r = reader() ?: return
    val key = Triple(readerId, page, width)
    if (loading || wanted == key || SystemClock.uptimeMillis() < retryAt) return
    wanted = key
    loading = true
    // Full width, unless the page is so long that it would not fit in memory or a texture.
    val scale = minOf(1f, sqrt(MAX_PIXELS / (width.toFloat() * height)), MAX_SIDE / height)
    val w = (width * scale).roundToInt().coerceAtLeast(1)
    val h = (height * scale).roundToInt().coerceAtLeast(1)
    r.renderPage(page, w, h, { near }) { result, error ->
      loading = false
      if (wanted == key) {
        if (result != null) {
          bitmap = result
          failure = null
        } else {
          wanted = null
          failure = error
          // No error: it left the screen before its turn.
          if (error != null) {
            retryAt = SystemClock.uptimeMillis() + RETRY_MS
            postInvalidateDelayed(RETRY_MS + 50)
          }
        }
      }
      invalidate()
    }
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val r = reader() ?: return
    box.set(0f, 0f, width.toFloat(), height.toFloat())
    canvas.save()
    canvas.clipRect(box)
    r.drawPageImage(canvas, page, box, bitmap)
    if (bitmap == null) {
      canvas.drawText("${page + 1}", box.centerX(), box.centerY(), label)
      failure?.let { canvas.drawText(it.take(60), box.centerX(), box.centerY() + label.textSize * 1.8f, label) }
    }
    canvas.restore()
  }

  private companion object {
    const val MAX_PIXELS = 8_000_000f
    const val MAX_SIDE = 4096f
    const val RETRY_MS = 3000L
  }
}
