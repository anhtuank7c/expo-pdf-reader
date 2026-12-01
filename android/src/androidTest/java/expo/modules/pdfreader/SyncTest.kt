package expo.modules.pdfreader

import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.BitSet
import java.util.UUID

/** What the sync keeps, on Android's own SQLite. The answers of the server are made up. */
class SyncTest {
  private val store = AnnotationStore.get(InstrumentationRegistry.getInstrumentation().targetContext)
  private val doc = "book:" + UUID.randomUUID()

  private fun bits(vararg pages: Int) = BitSet().apply { pages.forEach { set(it) } }
  private fun at(t: Long, read: BitSet, page: Int = 1, doc: String = this.doc) = AnnotationStore.Progress(doc, page, 30, read, t)
  private fun unsent() = store.dirty().second.any { it.doc == doc }

  @Before fun nothingToSend() = store.dirty().let { (a, p) -> store.markSent(a, p) }

  @Test fun pagesOfTheSameTimeAreMerged() {
    store.saveProgress(at(100, bits(5)), dirty = false)
    assertEquals(1, store.applyRemote(emptyList(), listOf(at(100, bits(5, 20)))))
    assertEquals(bits(5, 20), store.progress(doc)!!.read)
    assertTrue(!unsent())
    assertEquals(0, store.applyRemote(emptyList(), listOf(at(100, bits(5, 20)))))
  }

  @Test fun pagesOfAnOlderPositionAreMerged() {
    store.saveProgress(at(100, bits(5)), dirty = false)
    store.applyRemote(emptyList(), listOf(at(50, bits(7), page = 9)))
    assertEquals(at(100, bits(5, 7)), store.progress(doc))
    assertTrue("the server lacks page 5", unsent())
  }

  @Test fun unsentStaysUnsent() {
    store.saveProgress(at(100, bits(5)))
    store.applyRemote(emptyList(), listOf(at(50, bits(5, 6))))
    store.applyRemote(emptyList(), listOf(at(60, bits(5, 6, 7))))
    assertTrue(unsent())
  }

  @Test fun anOpenReaderDoesNotEraseMergedPages() {
    store.saveProgress(at(100, bits(1)), dirty = false)
    store.applyRemote(emptyList(), listOf(at(100, bits(1, 2))))
    store.saveProgress(at(200, bits(1, 3)))
    assertEquals(bits(1, 2, 3), store.progress(doc)!!.read)
  }

  @Test fun aPositionReadNowIsNewerThanOneOfAClockAhead() {
    store.applyRemote(emptyList(), listOf(at(9_000, bits(1), page = 10)))
    store.saveProgress(at(500, bits(27), page = 27))
    assertEquals(at(9_001, bits(1, 27), page = 27), store.progress(doc))
    assertTrue(unsent())
    // What the server still has does not take it back.
    store.applyRemote(emptyList(), listOf(at(9_000, bits(1), page = 10)))
    assertEquals(27, store.progress(doc)!!.page)
    assertTrue(unsent())
    // A later time of this phone is kept as it is.
    store.saveProgress(at(20_000, bits(28), page = 28))
    assertEquals(20_000L, store.progress(doc)!!.updatedAt)
  }

  @Test fun whatTheServerRefusesStaysUnsent() {
    val ok = store.put(AnnotationStore.Annotation("", doc, 0, "bookmark", 0))
    val no = store.put(AnnotationStore.Annotation("", doc, 1, "bookmark", 0))
    store.saveProgress(at(1, bits(1)))
    val answer = """{"now":9,"refused":[{"id":"${no.id}","reason":"too_large"},{"id":"progress:$doc","reason":"invalid"}]}"""
    val r = AnnotationSync.sync("sync:test:$doc", store) { JSONObject(answer) }
    assertEquals(listOf(no.id), store.dirty().first.map { it.id })
    assertTrue(ok.id != no.id && unsent())
    assertEquals(1, r["sent"])
    assertEquals(listOf(mapOf("id" to no.id, "reason" to "too_large"), mapOf("id" to "progress:$doc", "reason" to "invalid")), r["refused"])
  }

  private fun note(text: String) = store.put(AnnotationStore.Annotation("", doc, 0, "note", 0, note = text))
  private fun sync(answer: (JSONObject) -> Unit) =
    AnnotationSync.sync("sync:test:$doc", store) { answer(it); JSONObject("""{"now":9}""") }

  @Test fun theServerIsToldTheTimeOfThisPhone() {
    var sentAt = 0L
    sync { sentAt = it.getLong("sentAt") }
    assertTrue("$sentAt", kotlin.math.abs(System.currentTimeMillis() - sentAt) < 10_000)
  }

  @Test fun largeChangesAreSentInSeveralRequests() {
    val ids = (1..5).map { note("ữ".repeat(400_000)).id }
    val requests = mutableListOf<List<String>>()
    val r = sync { b ->
      assertTrue(b.toString().toByteArray().size < 8_000_000)
      requests += b.getJSONArray("annotations").let { a -> (0 until a.length()).map { a.getJSONObject(it).getString("id") } }
    }
    assertEquals(ids.sorted(), requests.flatten().sorted())
    assertTrue("${requests.size}", requests.size > 1)
    assertEquals(5, r["sent"])
    assertTrue(store.dirty().first.isEmpty())
  }

  @Test fun oneThatNoServerTakesDoesNotStopTheOthers() {
    val small = note("small")
    val huge = note("\"".repeat(1_100_000)) // a row of 1 MB, twice that in JSON
    val sent = mutableListOf<String>()
    val r = sync { b -> b.getJSONArray("annotations").let { a -> (0 until a.length()).forEach { sent += a.getJSONObject(it).getString("id") } } }
    assertEquals(listOf(small.id), sent)
    assertEquals(listOf(mapOf("id" to huge.id, "reason" to "too_large")), r["refused"])
    assertEquals(listOf(huge.id), store.dirty().first.map { it.id })
    // Its deletion gets through, without what was in it.
    store.delete(huge.id)
    var size = 0
    assertEquals(1, sync { size = it.toString().length }["sent"])
    assertTrue("$size", size < 10_000)
    assertTrue(store.dirty().first.isEmpty())
  }

  /** Android reads at most 2 MB of a row at once. */
  @Test fun aRowOver2MBIsReadWholeAndDoesNotStopTheOthers() {
    val small = note("small")
    val text = "aữ😀\u0000".repeat(300_000) // 9 bytes each: characters are cut between two pieces
    val stroke = FloatArray(20_000) { it / 20_000f }
    val huge = store.put(AnnotationStore.Annotation("", doc, 1, "ink", 0, note = text, strokes = listOf(stroke)))
    for (a in listOf(store.get(huge.id)!!, store.list(doc).single { it.id == huge.id })) {
      assertTrue(a.note == text)
      assertTrue(a.strokes.single().contentEquals(stroke))
    }
    val sent = mutableListOf<String>()
    val r = sync { b -> b.getJSONArray("annotations").let { a -> (0 until a.length()).forEach { sent += a.getJSONObject(it).getString("id") } } }
    assertEquals(listOf(small.id), sent)
    assertEquals(listOf(mapOf("id" to huge.id, "reason" to "too_large")), r["refused"])
    assertEquals(listOf("" to 0), store.dirtyOver(2 shl 20).map { it.note to it.strokes.size })
    assertEquals(emptyList<String>(), store.dirty(2 shl 20).first.map { it.id })
    store.delete(huge.id)
    assertEquals(1, sync {}["sent"])
    assertTrue(store.list(doc).none { it.id == huge.id })
    store.setMeta("big:$doc", text)
    assertTrue(store.meta("big:$doc") == text)
    store.removeMeta("big:$doc")
    assertEquals(null, store.meta("big:$doc"))
  }

  @Test fun emptyTextsAreReadEmpty() {
    val a = note("")
    assertEquals(a, store.get(a.id))
    store.setMeta("empty:$doc", "")
    assertEquals("", store.meta("empty:$doc"))
    store.removeMeta("empty:$doc")
  }

  private val ahead = System.currentTimeMillis() + 3_600_000

  /** Sent when the clock was ahead, and put right since: it must not hide what others do now. */
  @Test fun whatWasSentInTheFutureDoesNotHideWhatIsNewer() {
    val now = System.currentTimeMillis()
    store.saveProgress(at(ahead, bits(3), page = 3), dirty = false)
    store.applyRemote(emptyList(), listOf(at(now, bits(3, 8), page = 8)))
    assertEquals(at(now, bits(3, 8), page = 8), store.progress(doc))
    assertTrue(!unsent())
    val a = AnnotationStore.Annotation("f-$now", doc, 0, "note", 0, note = "old", updatedAt = ahead, createdAt = ahead)
    store.applyRemote(listOf(a), emptyList())
    store.applyRemote(listOf(a.copy(note = "new", updatedAt = now)), emptyList())
    assertEquals("new", store.get(a.id)!!.note)
  }

  @Test fun whatIsUnsentIsKeptEvenInTheFuture() {
    store.saveProgress(at(ahead, bits(3), page = 3))
    store.applyRemote(emptyList(), listOf(at(System.currentTimeMillis(), bits(3), page = 8)))
    assertEquals(3, store.progress(doc)!!.page)
    assertTrue(unsent())
  }

  @Test fun aServerWithoutTheListWorksAsBefore() {
    store.put(AnnotationStore.Annotation("", doc, 0, "bookmark", 0))
    AnnotationSync.sync("sync:test:$doc", store) { JSONObject("""{"now":9}""") }
    assertTrue(store.dirty().first.isEmpty())
  }
}
