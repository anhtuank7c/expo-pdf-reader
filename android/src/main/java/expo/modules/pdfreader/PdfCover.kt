package expo.modules.pdfreader

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/** The cover of a document (Covers), fading in; nothing while it loads or if it has none. */
class PdfCover(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onShown by EventDispatcher()
  private var source: Map<String, Any?>? = null
  private var bitmap: Bitmap? = null
  private val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
  private val box = RectF()
  private val main = Handler(Looper.getMainLooper())

  init {
    setWillNotDraw(false)
  }

  fun setSource(value: Map<String, Any?>?) {
    if (value == source) return
    source = value
    bitmap = value?.let { runCatching { Covers.cached(it) }.getOrNull() }
    invalidate()
    if (bitmap != null) post { onShown(emptyMap<String, Any>()) }
    if (value != null && bitmap == null && isAttachedToWindow) load(value)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    val s = source
    if (s != null && bitmap == null) {
      bitmap = runCatching { Covers.cached(s) }.getOrNull()
      if (bitmap == null) load(s) else post { onShown(emptyMap<String, Any>()) }
    }
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    bitmap = null
  }

  private fun load(value: Map<String, Any?>) {
    val ctx = context.applicationContext
    Covers.io.execute {
      val b = try {
        Covers.bitmap(ctx, value)
      } catch (_: Throwable) {
        // Offline, no access, not a PDF: the library shows its own cover.
        null
      } ?: return@execute
      main.post {
        if (source != value || !isAttachedToWindow) return@post
        bitmap = b
        paint.alpha = 0
        android.animation.ValueAnimator.ofInt(0, 255).apply {
          duration = 220
          addUpdateListener {
            paint.alpha = it.animatedValue as Int
            invalidate()
          }
          addListener(object : android.animation.AnimatorListenerAdapter() {
            override fun onAnimationEnd(animation: android.animation.Animator) {
              onShown(emptyMap<String, Any>())
            }
          })
          start()
        }
      }
    }
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val b = bitmap ?: return
    box.set(0f, 0f, width.toFloat(), height.toFloat())
    canvas.drawBitmap(b, null, box, paint)
  }
}
