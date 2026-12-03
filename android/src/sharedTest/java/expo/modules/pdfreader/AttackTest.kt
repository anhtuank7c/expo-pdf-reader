package expo.modules.pdfreader

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.cert.X509Certificate
import java.util.Random

/**
 * Crafted documents, signatures, codes and texts. The same tests run on the
 * computer (testDebugUnitTest) and on Android (connectedDebugAndroidTest),
 * whose certificate and cipher providers are others.
 */
class AttackTest {
  @get:Rule val folder = TemporaryFolder()

  companion object {
    // Keys take a moment to make: once for all the tests.
    private val root by lazy { Forge.cert("Test Root", ca = true) }
    private val intermediate by lazy { Forge.cert("Test Intermediate", root, ca = true) }
    private val leaf by lazy { Forge.cert("Leaf", intermediate, ca = false) }
    private val forged by lazy { Forge.cert("Someone Else", leaf, ca = false) }
    private val alone by lazy { Forge.cert("Alone", ca = false) }
    private val elliptic by lazy { Forge.cert("Elliptic", intermediate, ca = false, ec = true) }
    private val chain get() = listOf(intermediate.cert)
  }

  /** Ends in a value or an exception: not a loop, a full stack or a full memory. */
  private fun survives(seconds: Long = 20, work: () -> Unit) {
    var error: Throwable? = null
    val t = Thread(null, { try { work() } catch (e: Throwable) { error = e } }, "attack", 1 shl 19)
    t.isDaemon = true
    t.start()
    t.join(seconds * 1000)
    if (t.isAlive) fail("it does not end")
    val e = error
    if (e is Error) throw AssertionError("it crashes", e)
  }

  private fun check(f: PdfSignatures.Found, b: ByteArray, vararg roots: X509Certificate) =
    PdfSignatures.check(listOf(f), b.size.toLong(), { p, n -> b.copyOfRange(p.toInt(), p.toInt() + n) }, roots.toList())[0]

  private fun check(s: Forge.Signed, vararg roots: X509Certificate) = check(s.found, s.bytes, *roots)

  /* --- what must go on working ------------------------------------------------------- */

  @Test fun genuineSignaturesAreValid() {
    for (id in listOf(leaf, elliptic, alone)) {
      val r = check(Forge.signed(id, chain))
      assertEquals(r.toString(), "valid", r["integrity"])
      assertEquals(true, r["coversWholeDocument"])
    }
  }

  @Test fun signersNamedByKeyIdentifier() {
    for (attributes in listOf(true, false)) {
      assertEquals("valid", check(Forge.signed(leaf, chain, byKeyId = true, attributes = attributes))["integrity"])
    }
  }

  @Test fun appendedRevisionsAreTold() {
    val s = Forge.signed(leaf, chain)
    val r = check(s.found, s.bytes + "\nmore".toByteArray())
    assertEquals("valid", r["integrity"])
    assertEquals(false, r["coversWholeDocument"])
  }

  @Test fun changedBytesAreInvalid() {
    val s = Forge.signed(leaf, chain)
    for (at in listOf(30, s.range[2] + 5)) {
      val b = s.bytes.clone()
      b[at] = (b[at] + 1).toByte()
      assertEquals("invalid", check(s.found, b)["integrity"])
    }
  }

  /* --- signature wrapping -------------------------------------------------------------- */

  private fun wrapped(range: IntArray, at: Int, extra: ByteArray) {
    val s = Forge.signed(leaf, chain)
    val b = s.bytes.copyOfRange(0, at) + extra + s.bytes.copyOfRange(at, s.bytes.size)
    assertEquals("invalid", check(PdfSignatures.Found(s.contents, range, emptyMap()), b)["integrity"])
  }

  @Test fun hexHiddenInTheGap() = Forge.signed(leaf, chain).range.let { wrapped(intArrayOf(0, it[1], it[2] + 1000, it[3]), it[1] + 5, ByteArray(1000) { 0x41 }) }

  @Test fun objectHiddenInTheGap() {
    val extra = "99 0 obj<</Evil true>>endobj ".toByteArray()
    Forge.signed(leaf, chain).range.let { wrapped(intArrayOf(0, it[1], it[2] + extra.size, it[3]), it[2], extra) }
  }

  @Test fun contentBeforeTheSignedPart() = Forge.signed(leaf, chain).range.let { wrapped(intArrayOf(2, it[1], it[2] + 2, it[3]), 0, "%\n".toByteArray()) }

  @Test fun rangesOutsideTheFile() {
    val s = Forge.signed(leaf, chain)
    val r = s.range
    for (x in listOf(
      intArrayOf(0, r[1], r[2], r[3] + 50), intArrayOf(0, 10, Int.MAX_VALUE, Int.MAX_VALUE), intArrayOf(0, r[2], r[1], r[3]),
      intArrayOf(-1, r[1], r[2], r[3]), intArrayOf(0, -5, r[2], r[3]), intArrayOf(0, r[1], r[2], -1),
    )) survives { assertNotEquals("valid", check(PdfSignatures.Found(s.contents, x, emptyMap()), s.bytes)["integrity"]) }
  }

  /* --- trust ------------------------------------------------------------------------------ */

  @Test fun chainsToAGivenRootAreTrusted() {
    val s = Forge.signed(leaf, chain)
    assertEquals(true, check(s, root.cert)["trusted"])
    assertEquals(true, check(s, intermediate.cert)["trusted"])
    assertEquals(true, check(Forge.signed(alone), alone.cert)["trusted"])
  }

  @Test fun aCertificateNotMeantForSigningIsNotTrusted() {
    // A web server's certificate from a real CA, for a look-alike name: valid, not trusted.
    val web = Forge.cert("bo-tai-chinh.example", intermediate, ca = false, eku = listOf("1.3.6.1.5.5.7.3.1", "1.3.6.1.5.5.7.3.2"))
    check(Forge.signed(web, chain), root.cert).let {
      assertEquals("valid", it["integrity"])
      assertEquals(false, it["trusted"])
      assertEquals("usage", it["untrusted"])
    }
    // Encryption only (keyEncipherment).
    val encrypting = Forge.cert("Encrypt", intermediate, ca = false, keyUsage = byteArrayOf(5, 0x20))
    assertEquals("usage", check(Forge.signed(encrypting, chain), root.cert)["untrusted"])
    // Vietnamese signing tokens: clientAuth only, or with e-mail protection; document signing.
    for (eku in listOf(listOf("1.3.6.1.5.5.7.3.2"), listOf("1.3.6.1.5.5.7.3.2", "1.3.6.1.5.5.7.3.4"), listOf("1.3.6.1.5.5.7.3.36"))) {
      val token = Forge.cert("Token", intermediate, ca = false, eku = eku)
      assertEquals("$eku", true, check(Forge.signed(token, chain), root.cert)["trusted"])
    }
    assertEquals(null, check(Forge.signed(leaf, chain), root.cert)["untrusted"])
    assertEquals("issuer", check(Forge.signed(leaf, chain))["untrusted"])
  }

  @Test fun chainsToNoRootAreNot() {
    assertEquals(false, check(Forge.signed(leaf, chain))["trusted"])
    assertEquals(false, check(Forge.signed(alone), root.cert)["trusted"])
    // Its issuer is missing.
    assertEquals(false, check(Forge.signed(leaf), root.cert)["trusted"])
  }

  /** Anyone holding an ordinary certificate could otherwise sign under any name. */
  @Test fun certificatesIssuedByASignerAreNotTrusted() {
    val s = Forge.signed(forged, listOf(leaf.cert, intermediate.cert))
    assertEquals("valid", check(s, root.cert)["integrity"])
    for (r in listOf(root, intermediate)) assertEquals(false, check(s, r.cert)["trusted"])
  }

  /** Edited certificates: the signer's key still matches, their issuer's signature does not. */
  @Test fun editedCertificatesAreNotTrusted() {
    val s = Forge.signed(leaf, chain)
    // Twice: no verdict may be remembered from the genuine one.
    repeat(2) {
      assertEquals(true, check(s, root.cert)["trusted"])
      for (cn in listOf("Leaf", "Test Intermediate")) for (cert in listOf(root, intermediate)) {
        val c = s.contents.clone()
        val subject = Der.tlv(Der.UTF8, cn.toByteArray())
        val places = (0..c.size - subject.size).filter { k -> subject.indices.all { c[k + it] == subject[it] } }
        assertTrue(places.isNotEmpty())
        for (at in places) {
          val x = c.clone()
          x[at + 4] = (x[at + 4] + 1).toByte()
          val b = s.bytes.clone()
          x.joinToString("") { "%02x".format(it.toInt() and 0xFF) }.toByteArray().copyInto(b, s.range[1] + 1)
          val r = check(PdfSignatures.Found(x, s.range, emptyMap()), b, cert.cert)
          // The intermediate's own copy does not matter when it is trusted itself.
          if (cn == "Leaf") assertEquals("$r", false, r["trusted"] ?: false)
          else if (cert === root) assertEquals("$r", false, r["trusted"] ?: false)
        }
      }
    }
  }

  @Test fun rootsThatMayNotIssueGiveNoTrust() {
    // An ordinary certificate among the trusted ones vouches for itself only.
    assertEquals(false, check(Forge.signed(forged, listOf(leaf.cert, intermediate.cert)), leaf.cert)["trusted"])
    assertEquals(true, check(Forge.signed(leaf, chain), leaf.cert)["trusted"])
  }

  @Test fun manyPathsEndSoon() {
    // Authorities of one name: every one may have issued every other.
    val many = List(8) { Forge.cert("Test Intermediate", intermediate, ca = true) }.map { it.cert }
    survives { assertEquals(false, check(Forge.signed(leaf, many + chain), alone.cert)["trusted"]) }
  }

  /* --- ASN.1 -------------------------------------------------------------------------------- */

  @Test fun nestedIndefiniteLengths() {
    val b = ByteArray(400_000) { if (it % 2 == 0) 0x30 else 0x80.toByte() }
    survives { Der.parse(b) }
    survives { check(PdfSignatures.Found(b, intArrayOf(0, 1, 2, 3), emptyMap()), ByteArray(10)) }
  }

  @Test(expected = IllegalArgumentException::class)
  fun lengthsThatOverflow() {
    Der.parse(byteArrayOf(0x30, 0x84.toByte(), 0x7F, -1, -1, -1, 0, 0))
  }

  /* --- files ----------------------------------------------------------------------------------- */

  private fun file(b: ByteArray): File = folder.newFile().apply { writeBytes(b) }
  private fun open(b: ByteArray) = survives { PdfFile(file(b)).use { p -> p.resolve(p.rootRef); p.pageRef(0) } }

  private val plain: ByteArray by lazy {
    val o = StringBuilder("%PDF-1.4\n")
    val at = ArrayList<Int>()
    for (x in listOf("<</Type /Catalog /Pages 2 0 R>>", "<</Type /Pages /Kids [3 0 R] /Count 1>>", "<</Type /Page /Parent 2 0 R /MediaBox [0 0 100 100]>>")) {
      at += o.length
      o.append("${at.size} 0 obj\n$x\nendobj\n")
    }
    val xref = o.length
    o.append("xref\n0 4\n0000000000 65535 f \n")
    at.forEach { o.append("%010d 00000 n \n".format(java.util.Locale.ROOT, it)) }
    o.append("trailer\n<</Size 4 /Root 1 0 R>>\nstartxref\n$xref\n%%EOF").toString().toByteArray()
  }

  /** A file of [body] and a cross reference stream with these entries (type, field 2, field 3). */
  private fun withXref(body: String, w: String, entries: List<IntArray>, size: Int = entries.size): ByteArray {
    val rows = ByteArrayOutputStream()
    for (e in entries) rows.write(byteArrayOf(e[0].toByte(), (e[1] shr 24).toByte(), (e[1] shr 16).toByte(), (e[1] shr 8).toByte(), e[1].toByte(), (e[2] shr 8).toByte(), e[2].toByte()))
    val head = "%PDF-1.5\n$body"
    return (head + "9 0 obj<</Type/XRef/Size $size/W[$w]/Root 1 0 R/Length ${rows.size()}>>\nstream\n").toByteArray() + rows.toByteArray() +
      "\nendstream endobj\nstartxref\n${head.length}\n%%EOF".toByteArray()
  }

  @Test fun anOrdinaryFileOpens() = PdfFile(file(plain)).use { assertEquals(3, it.pageRef(0).num) }

  @Test fun offsetsOutsideTheFile() {
    for (x in listOf("-1", "-9000000000000000000", "-9223372036854775808", "9223372036854775807")) {
      open("%PDF-1.4\nxref\n0 1\n0000000000 65535 f \ntrailer\n<</Size 1/Prev $x/Root 1 0 R>>\nstartxref\n9\n%%EOF".toByteArray())
    }
  }

  @Test fun countsWithoutEntries() {
    open("%PDF-1.4\nxref\n0 2000000000\ntrailer\n<</Size 1>>\nstartxref\n9\n%%EOF".toByteArray())
    open(withXref("", "0 0 0", emptyList(), size = 2_000_000_000))
    open(withXref("", "-1 4 2", listOf(intArrayOf(0, 0, 0))))
    open(withXref("", "1", listOf(intArrayOf(0, 0, 0))))
  }

  @Test fun tooManyObjects() {
    val rows = ByteArrayOutputStream()
    repeat(3_000_000) { rows.write(1) }
    val z = ByteArrayOutputStream().also { o -> java.util.zip.DeflaterOutputStream(o).use { it.write(rows.toByteArray()) } }.toByteArray()
    val head = "%PDF-1.5\n9 0 obj<</Type/XRef/Size 3000000/W[1 0 0]/Root 1 0 R/Filter/FlateDecode/Length ${z.size}>>\nstream\n"
    try {
      PdfFile(file(head.toByteArray() + z + "\nendstream endobj\nstartxref\n9\n%%EOF".toByteArray())).close()
      fail("it opens")
    } catch (e: IllegalArgumentException) {
      assertEquals("too many objects", e.message)
    }
  }

  /** A stream that inflates to far more than the memory. */
  @Test fun inflationBombs() {
    val z = ByteArrayOutputStream().also { o ->
      java.util.zip.DeflaterOutputStream(o).use { d -> val k = ByteArray(1 shl 20); repeat(600) { d.write(k) } }
    }.toByteArray()
    val head = "%PDF-1.5\n9 0 obj<</Type/XRef/Size 10/W[1 4 2]/Root 1 0 R/Filter/FlateDecode/Length ${z.size}>>\nstream\n"
    try {
      PdfFile(file(head.toByteArray() + z + "\nendstream endobj\nstartxref\n9\n%%EOF".toByteArray())).close()
      fail("it opens")
    } catch (e: IllegalArgumentException) {
      assertEquals("a cross reference or object stream too large", e.message)
    }
  }

  @Test fun objectStreamsInsideThemselves() {
    val free = intArrayOf(0, 0, 0)
    open(withXref("", "1 4 2", listOf(free, intArrayOf(2, 1, 0))))
    open(withXref("", "1 4 2", listOf(free, intArrayOf(2, 2, 0), intArrayOf(2, 1, 0))))
    fun stream(d: String) = "2 0 obj<</Type/ObjStm/First 4 $d>>\nstream\n1 0 5\nendstream endobj\n"
    open(withXref(stream("/N 1/Length 1 0 R"), "1 4 2", listOf(free, intArrayOf(2, 2, 0), intArrayOf(1, 9, 0))))
    open(withXref(stream("/N 2000000000/Length 5"), "1 4 2", listOf(free, intArrayOf(2, 2, 0), intArrayOf(1, 9, 0))))
  }

  @Test fun mutatedFiles() = survives(120) {
    val random = Random(7)
    val f = folder.newFile()
    for (original in listOf(plain, withXref("", "1 4 2", listOf(intArrayOf(0, 0, 0), intArrayOf(1, 9, 0))))) repeat(400) {
      val b = original.clone()
      repeat(1 + random.nextInt(8)) { b[random.nextInt(b.size)] = (if (random.nextBoolean()) 48 + random.nextInt(10) else random.nextInt(256)).toByte() }
      f.writeBytes(b)
      try {
        PdfFile(f).use { p -> p.resolve(p.rootRef); p.pageRef(0) }
      } catch (_: Exception) {
      }
    }
  }

  @Test fun mutatedSignatures() = survives(240) {
    val random = Random(7)
    val s = Forge.signed(leaf, chain)
    repeat(1500) {
      val c = s.contents.clone()
      repeat(1 + random.nextInt(3)) { c[random.nextInt(c.size - 100)] = random.nextInt(256).toByte() }
      if (c.contentEquals(s.contents)) return@repeat
      val b = s.bytes.clone()
      c.joinToString("") { "%02x".format(it.toInt() and 0xFF) }.toByteArray().copyInto(b, s.range[1] + 1)
      val r = check(PdfSignatures.Found(c, s.range, emptyMap()), b, root.cert)
      // What is outside the signature proper may change; who signed may not.
      @Suppress("UNCHECKED_CAST")
      if (r["integrity"] == "valid" && r["trusted"] == true) assertEquals("Leaf", (r["signer"] as Map<String, Any?>)["name"])
    }
  }

  /* --- codes, text, undo ------------------------------------------------------------------------ */

  @Test fun paymentCodes() {
    assertTrue(PageTargets.payment("00-1ABCDEF").isEmpty())
    assertEquals(mapOf("name" to "SHOP", "city" to "HN", "amount" to "1000"), PageTargets.payment("0002015404100059" + "04SHOP6002HN"))
  }

  private fun page(s: String) = TextPage(s, FloatArray(s.length * 6))

  @Test fun lettersThatFoldIntoSeveral() {
    val text = "각".repeat(400) + " thue"
    assertEquals(listOf(401..404), TextSearch.find(page(text), "thue"))
  }

  @Test fun accentsStillMatterWhenTyped() {
    val p = page("thuế thue")
    assertEquals(listOf(0..3), TextSearch.find(p, "thuế"))
    assertEquals(listOf(0..3, 5..8), TextSearch.find(p, "thue"))
  }

  @Test fun linksThatHideAnAddress() {
    for (u in listOf("https://3232235777", "https://0xC0A80101/a", "https://192.168.1.1")) assertEquals(u, "caution", LinkSafety.analyze(u).level)
    assertEquals("danger", LinkSafety.analyze("https://@evil.example/").level)
    // Where IDNA2003 and browsers part: not checked as some other name.
    for (u in listOf("https://faß.de/", "https://xς.example/", "https://user@faß.de/")) assertEquals(u, "danger", LinkSafety.analyze(u).level)
    // A mail link that attaches a file of the phone: said, and left out when opened.
    assertEquals("danger", LinkSafety.analyze("mailto:a@example.com?subject=x&attach=/sdcard/key.p12").level)
    assertEquals("safe", LinkSafety.analyze("mailto:a@example.com?subject=x").level)
    assertEquals("mailto:a@example.com?subject=x", LinkSafety.forOpening("mailto:a@example.com?subject=x&Attachment=file:///data/a"))
    assertEquals("mailto:a@example.com", LinkSafety.forOpening("mailto:a@example.com?attach=/x"))
    for (u in listOf("https://example.com", "https://3232235777.example.com", "https://example.com/a@b", "https://0x.example.vn")) assertEquals(u, "safe", LinkSafety.analyze(u).level)
  }

  /** Some PDFs write an accented letter as the letter and its accents. */
  @Test fun accentsWrittenApart() {
    val apart = java.text.Normalizer.normalize("thuế thue", java.text.Normalizer.Form.NFD)
    assertEquals(11, apart.length)
    assertEquals(listOf(0..5), TextSearch.find(page(apart), "thuế"))
    assertEquals(listOf(0..5), TextSearch.find(page(apart), java.text.Normalizer.normalize("THUẾ", java.text.Normalizer.Form.NFD)))
    assertEquals(listOf(0..5, 7..10), TextSearch.find(page(apart), "thue"))
    assertEquals(listOf(0..5), TextSearch.find(page(java.text.Normalizer.normalize("한국", java.text.Normalizer.Form.NFD)), "한국"))
    // Marks without end.
    survives { TextSearch.find(page("e" + "\u0301".repeat(200_000)), "thuế") }
  }

  /** Undoing a signature whose original is gone would delete the only copy. */
  @Test fun undoKeepsTheOnlyCopy() {
    val unsafe = Class.forName("sun.misc.Unsafe").getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
    val store = unsafe.javaClass.getMethod("allocateInstance", Class::class.java).invoke(unsafe, AnnotationStore::class.java) as AnnotationStore
    val history = AnnotationHistory(store)
    val copy = folder.newFile("signed.pdf").apply { writeText("the only copy") }
    history.pushFile("doc", AnnotationHistory.FileStep("sign", File(folder.root, "gone.pdf").path, copy.path, emptyList()))
    try {
      history.undo("doc")
      fail("undone")
    } catch (e: IllegalStateException) {
      assertTrue(e.message!!.contains("gone"))
    }
    assertArrayEquals("the only copy".toByteArray(), copy.readBytes())
    assertFalse(history.state("doc")["undo"] == null)
  }
}
