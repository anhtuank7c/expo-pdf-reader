package expo.modules.pdfreader

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.view.View

/**
 * The stroke being written, on a view of its own over the pages: each touch
 * redraws only this, not the pages, their marks and the minimap. The stroke is
 * kept in short pieces, so a long one does not get slower as it grows (only
 * the last piece changes from frame to frame).
 */
class InkLayer(context: Context) : View(context) {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }
  private val done = ArrayList<Path>()
  private var cur = Path()
  private var n = 0
  private var px = 0f
  private var py = 0f
  private var mx = 0f
  private var my = 0f

  init {
    isClickable = false
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  fun begin(x: Float, y: Float, color: Int, width: Float) {
    clear()
    paint.color = color
    paint.strokeWidth = width
    px = x; py = y; mx = x; my = y
    cur.moveTo(x, y)
    cur.lineTo(x + 0.1f, y)
    n = 1
    invalidate()
  }

  fun add(x: Float, y: Float) {
    if (n == 0) return
    val ex = (px + x) / 2
    val ey = (py + y) / 2
    cur.quadTo(px, py, ex, ey)
    mx = ex; my = ey
    px = x; py = y
    if (++n % 32 == 0) {
      done += cur
      cur = Path().apply { moveTo(mx, my) }
    }
  }

  fun clear() {
    if (n == 0) return
    done.clear()
    cur = Path()
    n = 0
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    if (n == 0) return
    for (p in done) canvas.drawPath(p, paint)
    canvas.drawPath(cur, paint)
    // To the finger: the curve ends half way to the last point.
    canvas.drawLine(mx, my, px, py, paint)
  }
}
