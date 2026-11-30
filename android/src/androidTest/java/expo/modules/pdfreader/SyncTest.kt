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

  @Test fun aServerWithoutTheListWorksAsBefore() {
    store.put(AnnotationStore.Annotation("", doc, 0, "bookmark", 0))
    AnnotationSync.sync("sync:test:$doc", store) { JSONObject("""{"now":9}""") }
    assertTrue(store.dirty().first.isEmpty())
  }
}
