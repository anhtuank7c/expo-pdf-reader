package expo.modules.pdfreader

/**
 * How fast this reader reads, learned while they read, for auto scrolling
 * and auto page turning.
 *
 *  - Pages with text: words per minute, for every document (a person's
 *    reading speed hardly depends on the book). A page then takes its own
 *    number of words at that speed: a dense page scrolls slower than a page
 *    with a picture and a caption.
 *  - Scans (no text layer): seconds per page, per document, since pages of
 *    one book are alike and books differ.
 *
 * Learned from pages read one after the other (not skipped, not left open):
 * the time spent on each, smoothed (each sample counts for a fifth). Faster
 * or slower in auto mode tunes the same numbers, so the next book starts at
 * the reader's own pace.
 */
class ReadingPace(private val store: AnnotationStore) {
  companion object {
    const val DEFAULT_WPM = 200f
    const val DEFAULT_SCAN_SECONDS = 45f
    /** Below this many words a page counts as a picture page: scan pace. */
    const val MIN_WORDS = 30
    private const val WEIGHT = 0.2f
  }

  /** Set by the reader (faster, slower): any pace is meant. Learned ones cannot be absurd. */
  private var chosen = store.meta("pace:chosen") != null

  @Volatile var wpm: Float = (store.meta("pace:wpm")?.toFloatOrNull() ?: DEFAULT_WPM).let { if (chosen) it else it.coerceAtLeast(120f) }
    private set
  @Volatile var samples: Int = store.meta("pace:samples")?.toIntOrNull() ?: 0
    private set
  private val scan = HashMap<String, Float>()

  fun scanSeconds(doc: String): Float = synchronized(scan) {
    scan.getOrPut(doc) { (store.meta("pace:scan:$doc")?.toFloatOrNull() ?: DEFAULT_SCAN_SECONDS).let { if (chosen) it else it.coerceAtMost(60f) } }
  }

  /** Seconds a page should take: by its words, or the document's scan pace. */
  fun secondsFor(doc: String, words: Int?): Float =
    if (words != null && words >= MIN_WORDS) (words / wpm * 60f).coerceIn(6f, 900f) else scanSeconds(doc)

  /** A page read from start to end in [seconds]. */
  fun learn(doc: String, words: Int?, seconds: Float) {
    // Skimmed, or left open: several times the usual is a phone put down, not slow reading.
    if (seconds < 4f || seconds > secondsFor(doc, words) * 3) return
    if (words != null && words >= MIN_WORDS) {
      val sample = (words / (seconds / 60f)).coerceIn(60f, 900f)
      wpm = wpm * (1 - WEIGHT) + sample * WEIGHT
      store.setMeta("pace:wpm", wpm.toString())
    } else {
      val s = synchronized(scan) {
        val v = scanSeconds(doc) * (1 - WEIGHT) + seconds * WEIGHT
        scan[doc] = v
        v
      }
      store.setMeta("pace:scan:$doc", s.toString())
    }
    samples++
    store.setMeta("pace:samples", samples.toString())
  }

  /** The reader asked for faster (factor > 1) or slower. */
  fun adjust(doc: String, factor: Float) {
    if (!factor.isFinite() || factor <= 0f) return
    chosen = true
    wpm = (wpm * factor).coerceIn(60f, 900f)
    synchronized(scan) { scan[doc] = (scanSeconds(doc) / factor).coerceIn(5f, 900f) }
  }

  /** Writes the pace down (off the main thread). */
  fun save(doc: String) {
    store.setMeta("pace:chosen", "1")
    store.setMeta("pace:wpm", wpm.toString())
    store.setMeta("pace:scan:$doc", scanSeconds(doc).toString())
  }

  fun toMap(doc: String) = mapOf(
    "wordsPerMinute" to wpm.toDouble(), "scanSecondsPerPage" to scanSeconds(doc).toDouble(), "samples" to samples,
  )
}
