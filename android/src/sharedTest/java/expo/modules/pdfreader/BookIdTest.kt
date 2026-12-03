package expo.modules.pdfreader

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** A book id from JavaScript (a deep link, a list) is never a path. */
class BookIdTest {
  @Test
  fun serverIdsPass() {
    // The server's ids: 9 random bytes in base64url.
    for (id in listOf("fbe7wSki9YLU", "a-b_C9", "x".repeat(64))) assertEquals(id, BookId.check(id))
  }

  @Test
  fun pathsAndOddTextAreRefused() {
    for (id in listOf("", "../../../files", "..", "a/b", "a\\b", "a.b", "%2e%2e", "a b", "a\u0000", "é", "x".repeat(65))) {
      assertFalse(id, BookId.isValid(id))
      assertThrows(IllegalArgumentException::class.java) { BookId.check(id) }
    }
  }

  @Test
  fun clearingARefusedBookNeverLeavesTheCache() {
    // An app's folders: cache/expo-pdf-reader/thumbs, and files/ beside cache/.
    val app = Files.createTempDirectory("app").toFile()
    val cache = File(app, "cache").apply { File(this, "expo-pdf-reader/thumbs/abc").mkdirs() }
    val files = File(app, "files").apply { mkdirs() }
    File(files, "license-key.txt").writeText("keep me")

    SealedRangeSource.clearBook(cache, "../../../files")

    assertTrue(File(files, "license-key.txt").exists())
    assertTrue(File(cache, "expo-pdf-reader/thumbs/abc").exists())
    app.deleteRecursively()
  }

  @Test
  fun thumbnailsOfAPathAreRefused() {
    val root = Files.createTempDirectory("thumbs").toFile()
    assertThrows(IllegalArgumentException::class.java) { ThumbnailStore(root, "../x", null) }
    root.deleteRecursively()
  }
}
