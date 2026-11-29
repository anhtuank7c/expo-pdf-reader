package expo.modules.pdfreader

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.view.MotionEvent
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Where a signature is drawn, or (with [setShown]) shown. Nothing but the
 * strokes on it: no pages, no storage, so the pen keeps up with the finger.
 */
class SignaturePad(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onStrokes by EventDispatcher()
  private val density = resources.displayMetrics.density
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
    color = Color.rgb(13, 71, 161)
  }
  private var pen = 3.2f * density
  private val strokes = ArrayList<FloatArray>()
  private val paths = ArrayList<Path>()
  /** The stroke being drawn, over the others: they are not drawn again for it. */
  private val live = InkLayer(context)
  private var buf = FloatArray(1024)
  private var n = 0
  private var finger = -1

  private var shown: List<FloatArray>? = null
  private var shownAspect = 0.4f
  private var shownPen = 0.01f

  init {
    addView(live)
    setWillNotDraw(false)
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    live.measure(MeasureSpec.makeMeasureSpec(r - l, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(b - t, MeasureSpec.EXACTLY))
    live.layout(0, 0, r - l, b - t)
  }

  fun setColor(value: String?) {
    paint.color = AnnotationStore.parseColor(value, Color.rgb(13, 71, 161))
    invalidate()
  }

  fun setPen(value: Double?) {
    pen = (value ?: 3.2).toFloat().coerceIn(0.5f, 20f) * density
    invalidate()
  }

  fun setShown(m: Map<String, Any?>?) {
    shown = m?.let { readStrokes(it) }
    shownAspect = ((m?.get("aspect") as? Number)?.toFloat() ?: 0.4f).coerceIn(0.01f, 100f)
    shownPen = (m?.get("pen") as? Number)?.toFloat() ?: 0.01f
    invalidate()
  }

  fun clear() {
    strokes.clear()
    paths.clear()
    endStroke()
    changed()
  }

  fun undo() {
    strokes.removeLastOrNull()
    paths.removeLastOrNull()
    changed()
  }

  private fun changed() {
    invalidate()
    onStrokes(mapOf("count" to strokes.size))
  }

  /** The signature, cut to what was drawn. */
  fun result(): Map<String, Any?>? {
    if (strokes.isEmpty()) return null
    var l = Float.MAX_VALUE
    var t = Float.MAX_VALUE
    var r = -Float.MAX_VALUE
    var b = -Float.MAX_VALUE
    for (s in strokes) for (i in s.indices step 2) {
      l = min(l, s[i]); r = max(r, s[i])
      t = min(t, s[i + 1]); b = max(b, s[i + 1])
    }
    l -= pen / 2; t -= pen / 2; r += pen / 2; b += pen / 2
    val w = r - l
    val h = b - t
    return mapOf(
      "color" to AnnotationStore.colorHex(paint.color), "aspect" to (h / w).toDouble(), "pen" to (pen / w).toDouble(),
      "strokes" to strokes.map { s -> s.mapIndexed { i, v -> if (i % 2 == 0) ((v - l) / w).toDouble() else ((v - t) / h).toDouble() } },
    )
  }

  override fun onInterceptTouchEvent(ev: MotionEvent) = shown == null

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (shown != null) return false
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        parent?.requestDisallowInterceptTouchEvent(true)
        // Every point as it comes, not once a frame.
        requestUnbufferedDispatch(event)
        finger = event.getPointerId(0)
        n = 0
        live.begin(event.x, event.y, paint.color, pen)
        add(event.x, event.y)
      }
      MotionEvent.ACTION_MOVE -> {
        val i = if (finger < 0) -1 else event.findPointerIndex(finger)
        if (i < 0) return true
        for (h in 0 until event.historySize) add(event.getHistoricalX(i, h), event.getHistoricalY(i, h))
        add(event.getX(i), event.getY(i))
        live.postInvalidateOnAnimation()
      }
      // A resting palm or a second finger does not end the stroke.
      MotionEvent.ACTION_POINTER_UP -> if (event.getPointerId(event.actionIndex) == finger) finish()
      MotionEvent.ACTION_UP -> {
        if (finger >= 0) add(event.x, event.y)
        finish()
      }
      MotionEvent.ACTION_CANCEL -> finish()
    }
    return true
  }

  private fun add(x: Float, y: Float) {
    val px = x.coerceIn(0f, width.toFloat())
    val py = y.coerceIn(0f, height.toFloat())
    if (n >= 2 && abs(px - buf[n - 2]) < 1 && abs(py - buf[n - 1]) < 1) return
    if (n + 2 > buf.size) buf = buf.copyOf(n * 2)
    buf[n] = px
    buf[n + 1] = py
    n += 2
    if (n > 2) live.add(px, py)
  }

  private fun finish() {
    if (finger >= 0 && n > 0) {
      val s = buf.copyOf(n)
      strokes += s
      paths += inkPath(s, 1f, 1f)
      changed()
    }
    endStroke()
  }

  private fun endStroke() {
    finger = -1
    n = 0
    live.clear()
  }

  override fun onDraw(canvas: Canvas) {
    val show = shown
    if (show == null) {
      paint.strokeWidth = pen
      for (p in paths) canvas.drawPath(p, paint)
      return
    }
    val w = min(width.toFloat(), height / shownAspect)
    canvas.save()
    canvas.translate((width - w) / 2, (height - w * shownAspect) / 2)
    paint.strokeWidth = max(density, shownPen * w)
    for (s in show) canvas.drawPath(inkPath(s, w, w * shownAspect), paint)
    canvas.restore()
  }

  companion object {
    fun readStrokes(m: Map<*, *>): List<FloatArray> =
      (m["strokes"] as? List<*>)?.map { s -> (s as List<*>).map { (it as Number).toFloat() }.toFloatArray() }?.filter { it.size >= 2 } ?: emptyList()

    /** The stroke as a smooth path, its points multiplied by (sx, sy). */
    fun inkPath(s: FloatArray, sx: Float, sy: Float): Path {
      val path = Path()
      val count = s.size / 2
      fun x(i: Int) = s[i * 2] * sx
      fun y(i: Int) = s[i * 2 + 1] * sy
      path.moveTo(x(0), y(0))
      if (count == 1) path.lineTo(x(0) + 0.1f, y(0))
      for (i in 1 until count) path.quadTo(x(i - 1), y(i - 1), (x(i - 1) + x(i)) / 2, (y(i - 1) + y(i)) / 2)
      if (count > 1) path.lineTo(x(count - 1), y(count - 1))
      return path
    }
  }
}
