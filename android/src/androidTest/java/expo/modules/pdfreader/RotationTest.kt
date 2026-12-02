package expo.modules.pdfreader

import android.graphics.RectF
import android.os.SystemClock
import androidx.test.platform.app.InstrumentationRegistry
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.CatalystInstance
import com.facebook.react.bridge.ReactApplicationContext
import expo.modules.core.ModuleRegistry
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.ModulesProvider
import expo.modules.kotlin.modules.Module
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.lang.ref.WeakReference
import kotlin.math.max

/** The view itself, without React Native: a new size keeps the page. */
@Suppress("DEPRECATION")
class RotationTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val file = File(instrumentation.targetContext.cacheDir, "rotation.pdf")
  // AppContext keeps it weakly.
  private lateinit var react: ReactApplicationContext
  private lateinit var view: PdfReaderView

  /** React Native that has no modules: the events of the view go nowhere. */
  private class NoReact(c: android.content.Context) : BridgeReactContext(c) {
    private val none = java.lang.reflect.Proxy.newProxyInstance(CatalystInstance::class.java.classLoader, arrayOf(CatalystInstance::class.java)) { _, _, _ -> null } as CatalystInstance
    override fun getCatalystInstance() = none
  }

  private fun <T> main(body: () -> T): T {
    var r: Result<T>? = null
    instrumentation.runOnMainSync { r = runCatching(body) }
    return r!!.getOrThrow()
  }

  private fun <T> field(name: String): T {
    @Suppress("UNCHECKED_CAST")
    return PdfReaderView::class.java.getDeclaredField(name).apply { isAccessible = true }.get(view) as T
  }

  private fun size(w: Int, h: Int) = main { view.layout(0, 0, w, h) }
  private fun page() = main { view.currentPageIndex() }

  @Before fun open() {
    file.writeBytes(pdf(30))
    main {
      react = NoReact(instrumentation.targetContext)
      val app = AppContext(
        object : ModulesProvider { override fun getModulesMap(): Map<Class<out Module>, String?> = emptyMap() },
        ModuleRegistry(emptyList(), emptyList()), WeakReference(react),
      )
      view = PdfReaderView(react, app)
      view.setDetectCodes(false)
    }
  }

  @After fun close() {
    main { field<PageRenderer?>("renderer")?.close() }
    file.delete()
  }

  /** A book that could not be opened: the reader is there, with no page. */
  @Test fun gesturesWithNoPage() {
    for (mode in listOf("vertical", "horizontal")) for (rtl in listOf(false, true)) {
      main {
        view.setMode(mode)
        view.setPageDirection(if (rtl) "rtl" else "ltr")
      }
      size(W, H)
      fun touch(vararg at: Triple<Long, Int, Float>) {
        val t0 = SystemClock.uptimeMillis()
        for ((dt, action, y) in at) {
          SystemClock.sleep(max(0, t0 + dt - SystemClock.uptimeMillis()))
          main {
            val e = android.view.MotionEvent.obtain(t0, SystemClock.uptimeMillis(), action, W / 2f, y, 0)
            view.dispatchTouchEvent(e)
            e.recycle()
          }
        }
        SystemClock.sleep(700)
      }
      val y = H / 2f
      val (down, up, move) = listOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP, android.view.MotionEvent.ACTION_MOVE)
      touch(Triple(0, down, y), Triple(60, up, y))
      touch(Triple(0, down, y), Triple(40, up, y), Triple(140, down, y), Triple(180, up, y))
      touch(Triple(0, down, y), Triple(900, up, y))
      touch(Triple(0, down, y), Triple(30, move, y - 80), Triple(60, move, y - 200), Triple(80, up, y - 260))
      assertEquals(0, page())
    }
  }

  private fun show(mode: String = "vertical", snap: Boolean = false, rtl: Boolean = false) {
    main {
      view.setMode(mode)
      view.setSnapToPage(snap)
      view.setPageDirection(if (rtl) "rtl" else "ltr")
      view.setSource(mapOf("uri" to file.path))
    }
    size(W, H)
    val until = SystemClock.uptimeMillis() + 20_000
    while (main { field<Array<RectF>>("pages").size } != 30) {
      assertTrue("opens", SystemClock.uptimeMillis() < until)
      Thread.sleep(50)
    }
  }

  /** Turned and turned back on [page]. */
  private fun check(page: Int) {
    assertEquals("before", page, page())
    size(H, W)
    assertEquals("landscape", page, page())
    size(W, H)
    assertEquals("portrait again", page, page())
  }

  private fun turn(vararg pages: Int) = pages.forEach {
    main { view.goToPage(it, false) }
    check(it)
  }

  @Test fun horizontalPages() { show("horizontal"); turn(18, 4, 25, 0, 29) }
  @Test fun rightToLeft() { show("horizontal", rtl = true); turn(18, 4, 25, 0, 29) }
  @Test fun verticalPages() { show(snap = true); turn(18, 4, 25, 0, 29) }
  @Test fun continuous() { show(); turn(18, 4, 25, 0, 29) }

  /** The middle of the screen just after and just before the top of a page. */
  @Test fun continuousAtABoundary() {
    show()
    for (p in listOf(13, 7, 21)) for ((dy, expected) in listOf(5f to p, -40f to p - 1)) {
      main {
        val f = PdfReaderView::class.java.getDeclaredField("scrollYf").apply { isAccessible = true }
        f.setFloat(view, field<Array<RectF>>("pages")[p].top + dy - H / 2f)
      }
      check(expected)
    }
  }

  private fun scroll(name: String) = PdfReaderView::class.java.getDeclaredField(name).apply { isAccessible = true }

  /** The middle of the view on [page], in fractions of it. */
  private fun center(page: Int): Pair<Float, Float> = main {
    val p = field<Array<RectF>>("pages")[page]
    val zoom = field<Float>("zoom")
    Pair(((field<Float>("scrollXf") + view.width / 2f) / zoom - p.left) / p.width(), ((field<Float>("scrollYf") + view.height / 2f) / zoom - p.top) / p.height())
  }

  private fun put(page: Int, x: Float, y: Float) = main {
    val p = field<Array<RectF>>("pages")[page]
    val zoom = field<Float>("zoom")
    scroll("scrollXf").setFloat(view, (p.left + x * p.width()) * zoom - view.width / 2f)
    scroll("scrollYf").setFloat(view, (p.top + y * p.height()) * zoom - view.height / 2f)
  }

  private fun keeps(page: Int, x: Float, y: Float) {
    put(page, x, y)
    for (turned in listOf(true, false, true, false)) {
      if (turned) size(H, W) else size(W, H)
      val c = center(page)
      assertEquals("x, turned: $turned", x, c.first, 0.01f)
      assertEquals("y, turned: $turned", y, c.second, 0.01f)
    }
  }

  /** The text being read stays in the middle of the screen. */
  @Test fun continuousKeepsThePlaceOnThePage() {
    show()
    for (y in listOf(0.05f, 0.3f, 0.8f, 0.98f)) keeps(12, 0.5f, y)
  }

  @Test fun continuousZoomedInKeepsThePlace() {
    show()
    main { scroll("zoom").setFloat(view, 2.5f) }
    for (y in listOf(0.1f, 0.5f, 0.9f)) keeps(12, 0.4f, y)
  }

  /** A page shown from its top is, after a rotation too. */
  @Test fun continuousKeepsTheTop() {
    show()
    for (page in listOf(0, 12)) {
      main { view.goToPage(page, false) }
      for (turned in listOf(true, false)) {
        if (turned) size(H, W) else size(W, H)
        val top = main { field<Float>("scrollYf") - (field<Array<RectF>>("pages")[page].top - field<Float>("gap")) }
        assertEquals("page $page, turned: $turned", 0f, top, 1f)
      }
    }
  }

  private companion object {
    const val W = 720
    const val H = 1280

    /** Empty A4 pages. */
    fun pdf(n: Int): ByteArray {
      val objects = listOf("<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Count $n/Kids[${(3 until 3 + n).joinToString(" ") { "$it 0 R" }}]>>") +
        List(n) { "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>" }
      val s = StringBuilder("%PDF-1.4\n")
      val at = objects.mapIndexed { i, o -> s.length.also { s.append("${i + 1} 0 obj$o\nendobj\n") } }
      val xref = s.length
      s.append("xref\n0 ${objects.size + 1}\n0000000000 65535 f \n")
      at.forEach { s.append("%010d 00000 n \n".format(java.util.Locale.US, it)) }
      s.append("trailer<</Size ${objects.size + 1}/Root 1 0 R>>\nstartxref\n$xref\n%%EOF\n")
      return s.toString().toByteArray(Charsets.US_ASCII)
    }
  }
}
