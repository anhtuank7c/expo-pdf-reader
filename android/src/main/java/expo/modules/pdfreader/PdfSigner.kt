package expo.modules.pdfreader

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.security.KeyChain
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.zip.Deflater

/**
 * Signing PDFs on the phone. Both write an incremental update: the original
 * bytes stay as they are, so the signatures already in the document still
 * verify.
 *
 *  - Handwritten: the reader's ink strokes become vector paths in the page
 *    content (through PDFium).
 *  - Digital (PAdES, ETSI.CAdES.detached): a signature field with a visible
 *    stamp, and a CMS signature made with a certificate installed in Android
 *    (KeyChain: the user picks it, the key never leaves the system) or a
 *    PKCS #12 file and its password.
 */
object PdfSigner {
  /* --- handwritten ------------------------------------------------------------------------ */

  /**
   * Writes ink annotations into the PDF at [input] and saves it as [output]:
   * each page gets one more content stream with its strokes. Only that is
   * appended. (PDFium's own incremental save wrote every object again: the
   * copy was twice the size of the file.)
   */
  fun burnInk(input: String, output: String, inks: List<AnnotationStore.Annotation>, password: String = "", progress: (Float) -> Unit = {}) {
    val file = File(input)
    val pdf = try {
      PdfFile(file, password)
    } catch (e: PdfFile.Refused) {
      throw e
    } catch (e: Exception) {
      // Damaged in a way only PDFium repairs: through PDFium, if that stays reasonable.
      require(file.length() < 64L shl 20) { "This PDF is damaged, and too large to repair on the phone" }
      return burnInkWithPdfium(input, output, inks)
    }
    pdf.use {
      if (pdf.crypt?.canModify == false) throw PdfFile.Refused("The owner of this PDF does not allow changing its pages")
      val up = PdfUpdate(file, pdf)
      for ((index, list) in inks.groupBy { it.page }) {
        val ref = pdf.pageRef(index)
        val page = pdf.obj(ref.num) as PdfFile.Dict
        val place = Place(pageBox(pdf, ref), rotation(pdf, ref))
        val save = up.newNumber()
        val strokes = up.newNumber()
        // The page's own content between q and Q: what it does to the coordinates ends with it.
        up.addStream(save, "", "q\n".toByteArray())
        up.addStream(strokes, "", ("\nQ\n" + list.joinToString("") { inkContent(it, place) }).toByteArray(Charsets.ISO_8859_1))
        val own: List<Any> = when (val c = page["Contents"]) {
          is PdfFile.Arr -> c.items
          is PdfFile.Ref -> (pdf.obj(c.num) as? PdfFile.Arr)?.items ?: listOf(c)
          else -> emptyList()
        }
        page["Contents"] = PdfFile.Arr((listOf(PdfFile.Ref(save, 0)) + own + PdfFile.Ref(strokes, 0)).toMutableList())
        up.add(ref.num, pdf.genOf(ref.num), pdf.serialize(ref.num, page))
      }
      up.write(File(output), null, progress)
    }
    check(input, output, 0)
  }

  /** A stroke as the reader draws it: curves through the middles of its points. */
  private fun inkContent(a: AnnotationStore.Annotation, p: Place): String {
    val sb = StringBuilder("q 1 J 1 j ")
    sb.append("${n(Color.red(a.color) / 255f)} ${n(Color.green(a.color) / 255f)} ${n(Color.blue(a.color) / 255f)} RG ${n(a.inkWidth * p.displayedWidth)} w\n")
    for (s in a.strokes) {
      if (s.size < 2) continue
      val pts = (0 until s.size / 2).map { p.map(s[it * 2], s[it * 2 + 1]) }
      fun at(x: Float, y: Float) = "${n(x)} ${n(y)}"
      sb.append(at(pts[0].first, pts[0].second)).append(" m ")
      if (pts.size == 1) sb.append(at(pts[0].first + 0.01f, pts[0].second)).append(" l ")
      var (x, y) = pts[0]
      for (k in 1 until pts.size) {
        val (cx, cy) = pts[k - 1]
        val ex = (cx + pts[k].first) / 2
        val ey = (cy + pts[k].second) / 2
        // A quadratic curve, as the cubic PDF has.
        sb.append(at(x + (cx - x) * 2 / 3, y + (cy - y) * 2 / 3)).append(' ').append(at(ex + (cx - ex) * 2 / 3, ey + (cy - ey) * 2 / 3)).append(' ').append(at(ex, ey)).append(" c\n")
        x = ex
        y = ey
      }
      if (pts.size > 1) sb.append(at(pts.last().first, pts.last().second)).append(" l ")
      sb.append("S\n")
    }
    return sb.append("Q\n").toString()
  }

  /** PDF has no exponents: 1.0E-4 is not a number there. */
  private fun n(v: Float) = String.format(Locale.US, "%.3f", v)

  private fun burnInkWithPdfium(input: String, output: String, inks: List<AnnotationStore.Annotation>) {
    val handle = Pdfium.openPath(input, null)
    require(handle != 0L) { "PDFium could not open the document (error ${Pdfium.lastError()})" }
    try {
      for (a in inks) {
        val points = FloatArray(a.strokes.sumOf { it.size })
        var k = 0
        a.strokes.forEach { s -> s.copyInto(points, k); k += s.size }
        val counts = a.strokes.map { it.size / 2 }.toIntArray()
        require(Pdfium.addInk(handle, a.page, points, counts, a.color, a.inkWidth)) { "Could not draw on page ${a.page + 1}" }
      }
      require(Pdfium.saveIncremental(handle, output)) { "Could not save $output" }
    } finally {
      Pdfium.close(handle)
    }
  }

  /** The copy opens, with the same pages and [more] signatures than the original; or it is deleted. */
  private fun check(input: String, output: String, more: Int) {
    fun look(path: String): Pair<Int, Int>? {
      val h = Pdfium.openPath(path, null)
      if (h == 0L) return null
      try {
        return Pdfium.pageCount(h) to Pdfium.signatureCount(h)
      } finally {
        Pdfium.close(h)
      }
    }
    val a = look(input)
    val b = look(output)
    if (a == null || b == null || a.first != b.first || a.second + more != b.second) {
      File(output).delete()
      throw IllegalStateException("The copy did not come out right, and was deleted; the original is untouched")
    }
  }

  /* --- digital ------------------------------------------------------------------------------ */

  class Identity(val key: PrivateKey, val chain: List<X509Certificate>)

  /**
   * Long-term-validation material to embed as a PDF Document Security Store: the
   * certificates of every chain (the signer's own, the CA, the TSA) and the
   * CRLs covering them, as DER. With it the signature verifies offline after
   * the short-lived signing cert expires (PAdES-LT).
   */
  class Dss(val certs: List<ByteArray>, val crls: List<ByteArray>)

  /** The certificate the user installed in Android and allowed this app to use. Not on the main thread. */
  fun fromKeyChain(context: Context, alias: String): Identity {
    val key = KeyChain.getPrivateKey(context, alias) ?: throw IllegalStateException("No access to the key \"$alias\"")
    val chain = KeyChain.getCertificateChain(context, alias)?.toList() ?: throw IllegalStateException("No certificate for \"$alias\"")
    return Identity(key, chain)
  }

  /** Certificates from PEM (the server-issued signing cert first, then the CA chain). */
  fun parseChain(pem: List<String>): List<X509Certificate> {
    val cf = CertificateFactory.getInstance("X.509")
    return pem.map { cf.generateCertificate(ByteArrayInputStream(it.toByteArray(Charsets.US_ASCII))) as X509Certificate }
  }

  /** A PKCS #12 (.p12, .pfx) file: the first key in it. */
  fun fromPkcs12(path: String, password: String): Identity {
    val ks = KeyStore.getInstance("PKCS12")
    FileInputStream(path).use { ks.load(it, password.toCharArray()) }
    val alias = ks.aliases().toList().firstOrNull { ks.isKeyEntry(it) } ?: throw IllegalArgumentException("No key in $path")
    val key = ks.getKey(alias, password.toCharArray()) as PrivateKey
    val chain = ks.getCertificateChain(alias).map { it as X509Certificate }
    return Identity(key, chain)
  }

  class Options(
    val page: Int,
    /** Where the stamp goes, normalized to the displayed page; empty for an invisible signature. */
    val rect: RectF?,
    val reason: String = "",
    val location: String = "",
    val contact: String = "",
    /** The stamp's words: signedBy {name}, date {date}, reason {reason}, and dateFormat. */
    val stamp: Map<String, String> = emptyMap(),
  )

  /** The stamp's words when the app gives none (Vietnamese, like the certificates it was made for). */
  val STAMP = mapOf("signedBy" to "Ký bởi: {name}", "date" to "Ngày ký: {date}", "reason" to "Lý do: {reason}", "dateFormat" to "dd/MM/yyyy HH:mm")

  private const val CONTENTS_BYTES = 16384

  /**
   * Signs [input] into [output]. Returns the signer's name. [timestamp], given
   * the SHA-256 of the signature value, may return an RFC-3161 token to embed
   * (PAdES-T); without one the signature is CAdES-BES.
   */
  /** A timestamp was asked for but the TSA did not answer: keep what we have. */
  class NoTimestamp : Exception()

  fun signDigital(context: Context, input: String, output: String, id: Identity, o: Options, dss: Dss? = null, archival: Boolean = false, password: String = "", timestamp: (ByteArray) -> ByteArray? = { null }, progress: (Float) -> Unit = {}): String {
    val file = File(input)
    val work = if (archival) "$output.lt" else output
    val signer = id.chain.first()
    val subject = PdfSignatures.names(signer.subjectX500Principal.encoded)
    val name = subject["CN"] ?: subject["O"] ?: "?"
    val now = Date()
    PdfFile(file, password).use { pdf ->
      if (pdf.crypt?.canSign == false) throw PdfFile.Refused("The owner of this PDF does not allow adding signatures")
      val up = PdfUpdate(file, pdf)
      val pageRef = pdf.pageRef(o.page)
      val page = pdf.obj(pageRef.num) as PdfFile.Dict
      val rotate = rotation(pdf, pageRef)
      val place = Place(pageBox(pdf, pageRef), rotate)
      val sigNum = up.newNumber()
      val widgetNum = up.newNumber()

      // 1. The signature dictionary, with room for the CMS blob.
      val sig = StringBuilder("<</Type/Sig/Filter/Adobe.PPKLite/SubFilter/ETSI.CAdES.detached")
        .append("/ByteRange[0 ${PdfUpdate.PLACEHOLDER} ${PdfUpdate.PLACEHOLDER} ${PdfUpdate.PLACEHOLDER}]")
        .append("/Contents<").append("0".repeat(CONTENTS_BYTES * 2)).append(">")
        .append("/M").append(PdfFile.Raw("(" + PdfSignatures.pdfDate(now) + ")").let { pdf.crypt?.string(it, sigNum, 0) ?: it })
        .append("/Name").append(up.text(sigNum, name))
      if (o.reason.isNotEmpty()) sig.append("/Reason").append(up.text(sigNum, o.reason))
      if (o.location.isNotEmpty()) sig.append("/Location").append(up.text(sigNum, o.location))
      if (o.contact.isNotEmpty()) sig.append("/ContactInfo").append(up.text(sigNum, o.contact))
      up.add(sigNum, 0, sig.append(">>").toString())

      // 2. The visible stamp: drawn by Android (Vietnamese text included) and
      // embedded as an image in the widget's appearance.
      val rect = o.rect?.let { place.rect(it) }
      var apNum = -1
      if (rect != null) {
        apNum = up.newNumber()
        val imageNum = up.newNumber()
        val maskNum = up.newNumber()
        val w = rect.width()
        val h = rect.height()
        // As seen on the displayed (rotated) page.
        val (dw, dh) = if (rotate == 90 || rotate == 270) h to w else w to h
        val stamp = drawStamp(name, subject["O"], subject["UID"], now, o.reason, STAMP + o.stamp, (dw * 3).toInt().coerceIn(60, 1800), (dh * 3).toInt().coerceIn(30, 900))
        addImage(up, stamp, imageNum, maskNum)
        // The appearance shows the page upright: undo the page rotation.
        val matrix = when (rotate) {
          90 -> "0 1 -1 0 ${n(w)} 0 cm "
          180 -> "-1 0 0 -1 ${n(w)} ${n(h)} cm "
          270 -> "0 -1 1 0 0 ${n(h)} cm "
          else -> ""
        }
        up.addStream(apNum, "/Type/XObject/Subtype/Form/BBox[0 0 ${n(w)} ${n(h)}]/Resources<</XObject<</Im0 $imageNum 0 R>>>>", "q ${matrix}${n(dw)} 0 0 ${n(dh)} 0 0 cm /Im0 Do Q".toByteArray())
      }

      // 3. The signature field, as a widget on the page.
      val r = rect ?: RectF(0f, 0f, 0f, 0f)
      val widget = StringBuilder("<</Type/Annot/Subtype/Widget/FT/Sig/F 132/T").append(up.text(widgetNum, "Signature${System.currentTimeMillis() % 100000}"))
        .append("/V $sigNum 0 R/P $pageRef/Rect[${n(r.left)} ${n(r.top)} ${n(r.right)} ${n(r.bottom)}]")
      if (apNum > 0) widget.append("/AP<</N $apNum 0 R>>")
      up.add(widgetNum, 0, widget.append(">>").toString())

      // 4. The page lists the widget among its annotations.
      val widgetRef = PdfFile.Ref(widgetNum, 0)
      when (val annots = page["Annots"]) {
        is PdfFile.Ref -> {
          val arr = pdf.obj(annots.num) as PdfFile.Arr
          arr.items += widgetRef
          up.add(annots.num, pdf.genOf(annots.num), pdf.serialize(annots.num, arr))
        }
        else -> {
          val arr = (annots as? PdfFile.Arr) ?: PdfFile.Arr()
          arr.items += widgetRef
          page["Annots"] = arr
          up.add(pageRef.num, pdf.genOf(pageRef.num), pdf.serialize(pageRef.num, page))
        }
      }

      // 5. The form lists the field, and says the document is signed.
      val catalog = pdf.obj(pdf.rootRef.num) as PdfFile.Dict
      var catalogDirty = false
      fun addField(form: PdfFile.Dict) {
        form["SigFlags"] = PdfFile.Raw("3")
        when (val f = form["Fields"]) {
          is PdfFile.Ref -> {
            val arr = pdf.obj(f.num) as PdfFile.Arr
            arr.items += widgetRef
            up.add(f.num, pdf.genOf(f.num), pdf.serialize(f.num, arr))
          }
          is PdfFile.Arr -> f.items += widgetRef
          else -> form["Fields"] = PdfFile.Arr(mutableListOf(widgetRef))
        }
      }
      when (val form = catalog["AcroForm"]) {
        is PdfFile.Ref -> {
          val d = pdf.obj(form.num) as PdfFile.Dict
          addField(d)
          up.add(form.num, pdf.genOf(form.num), pdf.serialize(form.num, d))
        }
        else -> {
          val d = (form as? PdfFile.Dict) ?: PdfFile.Dict()
          addField(d)
          catalog["AcroForm"] = d
          catalogDirty = true
        }
      }

      // 6. Long-term validation (PAdES-LT): a Document Security Store holding
      // the certificates and CRLs the signature needs, so it verifies offline
      // after the short-lived signing cert expires. The DSS is part of this
      // same update, so the signature covers (and thus protects) it.
      if (dss != null && (dss.certs.isNotEmpty() || dss.crls.isNotEmpty())) {
        fun streams(items: List<ByteArray>) = items.map { der ->
          val num = up.newNumber()
          up.addStream(num, "", der)
          PdfFile.Ref(num, 0)
        }
        val securityStore = PdfFile.Dict()
        streams(dss.certs).takeIf { it.isNotEmpty() }?.let { securityStore["Certs"] = PdfFile.Arr(it.toMutableList()) }
        streams(dss.crls).takeIf { it.isNotEmpty() }?.let { securityStore["CRLs"] = PdfFile.Arr(it.toMutableList()) }
        catalog["DSS"] = securityStore
        catalogDirty = true
      }

      if (catalogDirty) up.add(pdf.rootRef.num, pdf.genOf(pdf.rootRef.num), pdf.serialize(pdf.rootRef.num, catalog))
      up.write(File(work), PdfUpdate.Hole(sigNum, CONTENTS_BYTES) { Cms.sign(it, id.key, id.chain, timestamp) }, progress)
    }
    check(input, work, 1)
    // With archival, append a document timestamp over the PAdES-LT revision
    // into `output` (PAdES-LTA). A TSA that will not answer leaves PAdES-LT.
    if (archival) {
      try {
        addDocTimestamp(work, output, timestamp)
        File(work).delete()
      } catch (e: NoTimestamp) {
        if (!File(work).renameTo(File(output))) {
          File(work).delete()
          throw IllegalStateException("Could not finalize the signature")
        }
      } catch (e: Exception) {
        File(work).delete()
        throw e
      }
    }
    return name
  }

  /**
   * Appends a document timestamp (PAdES-LTA): a `/DocTimeStamp` signature whose
   * `/Contents` is an RFC-3161 token over the whole document so far (the
   * signature and its DSS included), in its own incremental update. The token
   * imprints the SHA-256 of the signed byte ranges. `timestamp` returning null
   * (TSA unreachable) throws [NoTimestamp], so the caller keeps the document.
   */
  fun addDocTimestamp(input: String, output: String, timestamp: (ByteArray) -> ByteArray?, dss: Dss? = null, password: String = "", progress: (Float) -> Unit = {}) {
    val file = File(input)
    PdfFile(file, password).use { pdf ->
      if (pdf.crypt?.canSign == false) throw PdfFile.Refused("The owner of this PDF does not allow adding signatures")
      val up = PdfUpdate(file, pdf)
      val pageRef = pdf.pageRef(0)
      val page = pdf.obj(pageRef.num) as PdfFile.Dict
      val sigNum = up.newNumber()
      val widgetNum = up.newNumber()

      // The DocTimeStamp dictionary, with room for the RFC-3161 token.
      val sig = StringBuilder("<</Type/DocTimeStamp/Filter/Adobe.PPKLite/SubFilter/ETSI.RFC3161")
        .append("/ByteRange[0 ${PdfUpdate.PLACEHOLDER} ${PdfUpdate.PLACEHOLDER} ${PdfUpdate.PLACEHOLDER}]")
        .append("/Contents<").append("0".repeat(CONTENTS_BYTES * 2)).append(">")
      up.add(sigNum, 0, sig.append(">>").toString())

      // An invisible signature field holds it (how a verifier finds a timestamp).
      val widget = StringBuilder("<</Type/Annot/Subtype/Widget/FT/Sig/F 132/T").append(up.text(widgetNum, "Timestamp${System.currentTimeMillis() % 100000}"))
        .append("/V $sigNum 0 R/P $pageRef/Rect[0 0 0 0]")
      up.add(widgetNum, 0, widget.append(">>").toString())

      val widgetRef = PdfFile.Ref(widgetNum, 0)
      when (val annots = page["Annots"]) {
        is PdfFile.Ref -> {
          val arr = pdf.obj(annots.num) as PdfFile.Arr
          arr.items += widgetRef
          up.add(annots.num, pdf.genOf(annots.num), pdf.serialize(annots.num, arr))
        }
        else -> {
          val arr = (annots as? PdfFile.Arr) ?: PdfFile.Arr()
          arr.items += widgetRef
          page["Annots"] = arr
          up.add(pageRef.num, pdf.genOf(pageRef.num), pdf.serialize(pageRef.num, page))
        }
      }

      val catalog = pdf.obj(pdf.rootRef.num) as PdfFile.Dict
      var catalogDirty = false
      fun addField(form: PdfFile.Dict) {
        form["SigFlags"] = PdfFile.Raw("3")
        when (val f = form["Fields"]) {
          is PdfFile.Ref -> {
            val arr = pdf.obj(f.num) as PdfFile.Arr
            arr.items += widgetRef
            up.add(f.num, pdf.genOf(f.num), pdf.serialize(f.num, arr))
          }
          is PdfFile.Arr -> f.items += widgetRef
          else -> form["Fields"] = PdfFile.Arr(mutableListOf(widgetRef))
        }
      }
      when (val form = catalog["AcroForm"]) {
        is PdfFile.Ref -> {
          val d = pdf.obj(form.num) as PdfFile.Dict
          addField(d)
          up.add(form.num, pdf.genOf(form.num), pdf.serialize(form.num, d))
        }
        else -> {
          val d = (form as? PdfFile.Dict) ?: PdfFile.Dict()
          addField(d)
          catalog["AcroForm"] = d
          catalogDirty = true
        }
      }
      // Fresh validation material (renewal): extend the Document Security
      // Store, keeping what is already there, so the previous timestamp's
      // certificates keep their revocation data under the new timestamp.
      if (dss != null && (dss.certs.isNotEmpty() || dss.crls.isNotEmpty())) {
        fun streams(items: List<ByteArray>) = items.map { der ->
          val num = up.newNumber()
          up.addStream(num, "", der)
          PdfFile.Ref(num, 0) as Any
        }
        var certRefs = mutableListOf<Any>()
        var crlRefs = mutableListOf<Any>()
        (pdf.resolve(catalog["DSS"]) as? PdfFile.Dict)?.let { existing ->
          (pdf.resolve(existing["Certs"]) as? PdfFile.Arr)?.let { certRefs = it.items.toMutableList() }
          (pdf.resolve(existing["CRLs"]) as? PdfFile.Arr)?.let { crlRefs = it.items.toMutableList() }
        }
        if (certRefs.isEmpty()) certRefs = streams(dss.certs).toMutableList() // seed only when none were embedded
        crlRefs.addAll(streams(dss.crls))
        val store = PdfFile.Dict()
        if (certRefs.isNotEmpty()) store["Certs"] = PdfFile.Arr(certRefs)
        if (crlRefs.isNotEmpty()) store["CRLs"] = PdfFile.Arr(crlRefs)
        catalog["DSS"] = store
        catalogDirty = true
      }

      if (catalogDirty) up.add(pdf.rootRef.num, pdf.genOf(pdf.rootRef.num), pdf.serialize(pdf.rootRef.num, catalog))

      // The /Contents is the bare RFC-3161 token over the byte-range digest.
      up.write(File(output), PdfUpdate.Hole(sigNum, CONTENTS_BYTES) { hash -> timestamp(hash) ?: throw NoTimestamp() }, progress)
    }
    check(input, output, 1)
  }

  /* --- geometry --------------------------------------------------------------------------- */

  /** A value of the page, or of the nearest ancestor that has it. */
  private fun inherited(pdf: PdfFile, ref: PdfFile.Ref, key: String): Any? {
    var d = pdf.obj(ref.num) as? PdfFile.Dict
    var depth = 0
    while (d != null && depth++ < 32) {
      d[key]?.let { return pdf.resolve(it) }
      d = (d["Parent"] as? PdfFile.Ref)?.let { pdf.obj(it.num) as? PdfFile.Dict }
    }
    return null
  }

  private fun rotation(pdf: PdfFile, ref: PdfFile.Ref) =
    (inherited(pdf, ref, "Rotate") as? PdfFile.Raw)?.text?.toIntOrNull()?.let { ((it % 360) + 360) % 360 } ?: 0

  /** What is displayed of the page: its crop box within its media box. */
  private fun pageBox(pdf: PdfFile, ref: PdfFile.Ref): RectF {
    fun box(key: String): RectF? {
      val v = (inherited(pdf, ref, key) as? PdfFile.Arr)?.items?.map { (pdf.resolve(it) as? PdfFile.Raw)?.text?.toFloatOrNull() ?: return null } ?: return null
      if (v.size < 4) return null
      return RectF(minOf(v[0], v[2]), minOf(v[1], v[3]), maxOf(v[0], v[2]), maxOf(v[1], v[3])).takeIf { it.width() > 0 && it.height() > 0 }
    }
    val media = box("MediaBox") ?: RectF(0f, 0f, 612f, 792f)
    val crop = box("CropBox") ?: return media
    return RectF(crop).takeIf { it.intersect(media) } ?: media
  }

  /** From the displayed page (0..1 from its top left) to PDF user space (y goes up; a box's top is its lower edge). */
  private class Place(val box: RectF, val rotate: Int) {
    val displayedWidth get() = if (rotate == 90 || rotate == 270) box.height() else box.width()
    fun map(x: Float, y: Float): Pair<Float, Float> {
      val w = box.width()
      val h = box.height()
      return when (rotate) {
        90 -> (box.left + y * w) to (box.top + x * h)
        180 -> (box.right - x * w) to (box.top + y * h)
        270 -> (box.right - y * w) to (box.bottom - x * h)
        else -> (box.left + x * w) to (box.bottom - y * h)
      }
    }
    fun rect(n: RectF): RectF {
      val (x0, y0) = map(n.left, n.top)
      val (x1, y1) = map(n.right, n.bottom)
      return RectF(minOf(x0, x1), minOf(y0, y1), maxOf(x0, x1), maxOf(y0, y1))
    }
  }

  /* --- stamp -------------------------------------------------------------------------------- */

  private fun drawStamp(name: String, org: String?, uid: String?, at: Date, reason: String, words: Map<String, String>, w: Int, h: Int): Bitmap {
    val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    val c = Canvas(bmp)
    val border = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.rgb(200, 30, 30)
      style = Paint.Style.STROKE
      strokeWidth = h / 40f + 1
    }
    c.drawRoundRect(RectF(border.strokeWidth, border.strokeWidth, w - border.strokeWidth, h - border.strokeWidth), h / 14f, h / 14f, border)
    val lines = listOfNotNull(
      words.getValue("signedBy").replace("{name}", name),
      org?.takeIf { it != name },
      uid,
      words.getValue("date").replace("{date}", SimpleDateFormat(words.getValue("dateFormat"), Locale.US).format(at)),
      reason.takeIf { it.isNotEmpty() }?.let { words.getValue("reason").replace("{reason}", it) },
    )
    val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.rgb(200, 30, 30)
      typeface = Typeface.DEFAULT_BOLD
    }
    // The largest size that fits every line.
    var size = h / (lines.size * 1.35f + 0.6f)
    text.textSize = size
    val maxW = lines.maxOf { text.measureText(it) }
    if (maxW > w * 0.92f) size *= w * 0.92f / maxW
    text.textSize = size
    var y = (h - lines.size * size * 1.35f) / 2 + size
    for (l in lines) {
      c.drawText(l, w * 0.05f, y, text)
      y += size * 1.35f
    }
    return bmp
  }

  /** An image: RGB, and alpha as a soft mask, deflated. */
  private fun addImage(up: PdfUpdate, bmp: Bitmap, imageNum: Int, maskNum: Int) {
    val w = bmp.width
    val h = bmp.height
    val px = IntArray(w * h)
    bmp.getPixels(px, 0, w, 0, 0, w, h)
    val rgb = ByteArray(w * h * 3)
    val alpha = ByteArray(w * h)
    for (i in px.indices) {
      val p = px[i]
      val a = p ushr 24
      // Un-premultiplied by getPixels: the color as is.
      rgb[i * 3] = (p shr 16).toByte()
      rgb[i * 3 + 1] = (p shr 8).toByte()
      rgb[i * 3 + 2] = p.toByte()
      alpha[i] = a.toByte()
    }
    fun deflate(b: ByteArray): ByteArray {
      val d = Deflater(Deflater.BEST_COMPRESSION)
      d.setInput(b)
      d.finish()
      val out = java.io.ByteArrayOutputStream()
      val buf = ByteArray(65536)
      while (!d.finished()) out.write(buf, 0, d.deflate(buf))
      d.end()
      return out.toByteArray()
    }
    val common = "/Type/XObject/Subtype/Image/Width $w/Height $h/BitsPerComponent 8/Filter/FlateDecode"
    up.addStream(imageNum, "$common/ColorSpace/DeviceRGB/SMask $maskNum 0 R", deflate(rgb))
    up.addStream(maskNum, "$common/ColorSpace/DeviceGray", deflate(alpha))
  }
}

/** CMS SignedData for PAdES (CAdES-BES, or -T with a timestamp): what goes into /Contents. */
object Cms {
  private const val SHA256 = "2.16.840.1.101.3.4.2.1"
  /** id-aa-timeStampToken: the RFC-3161 token, as an unsigned attribute (PAdES-T). */
  private const val TIMESTAMP_TOKEN = "1.2.840.113549.1.9.16.2.14"

  fun sign(documentHash: ByteArray, key: PrivateKey, chain: List<X509Certificate>, timestamp: (ByteArray) -> ByteArray? = { null }): ByteArray {
    val signer = chain.first()
    val digestAlg = Der.seq(Der.oid(SHA256))
    val certHash = MessageDigest.getInstance("SHA-256").digest(signer.encoded)
    val attrs = listOf(
      // contentType: data
      Der.seq(Der.oid("1.2.840.113549.1.9.3"), Der.set(Der.oid("1.2.840.113549.1.7.1"))),
      // messageDigest: the hash of the signed byte ranges
      Der.seq(Der.oid("1.2.840.113549.1.9.4"), Der.set(Der.octets(documentHash))),
      // signingCertificateV2: binds the signer's certificate (required by CAdES)
      Der.seq(
        Der.oid("1.2.840.113549.1.9.16.2.47"),
        Der.set(Der.seq(Der.seq(Der.seq(Der.octets(certHash), Der.seq(Der.seq(Der.explicit(4, signer.issuerX500Principal.encoded)), Der.integer(signer.serialNumber)))))),
      ),
    )
    // Signed as a SET, embedded as [0] IMPLICIT.
    val attrsSet = Der.set(*attrs.toTypedArray())
    val ec = key.algorithm == "EC"
    val signature = Signature.getInstance(if (ec) "SHA256withECDSA" else "SHA256withRSA").run {
      initSign(key)
      update(attrsSet)
      sign()
    }
    val sigAlg = if (ec) Der.seq(Der.oid("1.2.840.10045.4.3.2")) else Der.seq(Der.oid("1.2.840.113549.1.1.11"), Der.nul())
    val signedAttrs = attrsSet.copyOf().also { it[0] = 0xA0.toByte() }
    // A trusted timestamp over the signature value, when the TSA answers: the
    // signature then verifies even after its short-lived certificate expires.
    val tsToken = timestamp(MessageDigest.getInstance("SHA-256").digest(signature))
    val unsignedAttrs = tsToken?.let { Der.implicitSet(1, listOf(Der.seq(Der.oid(TIMESTAMP_TOKEN), Der.set(it)))) }
    val signerInfo = Der.seq(
      *listOfNotNull(
        Der.integer(1),
        Der.seq(signer.issuerX500Principal.encoded, Der.integer(signer.serialNumber)),
        digestAlg,
        signedAttrs,
        sigAlg,
        Der.octets(signature),
        unsignedAttrs,
      ).toTypedArray(),
    )
    val signedData = Der.seq(
      Der.integer(1),
      Der.set(digestAlg),
      Der.seq(Der.oid("1.2.840.113549.1.7.1")),
      Der.implicitSet(0, chain.map { it.encoded }),
      Der.set(signerInfo),
    )
    return Der.seq(Der.oid("1.2.840.113549.1.7.2"), Der.explicit(0, signedData))
  }
}
