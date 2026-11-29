package expo.modules.pdfreader

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.RandomAccessFile
import java.security.MessageDigest

/**
 * An incremental update: a few objects and a cross reference after the bytes
 * of the original, which are copied as they are, a block at a time (a file of
 * hundreds of MB never sits in memory). Written to a side file and renamed
 * when complete, so a full disk or a killed app leaves no broken copy.
 */
class PdfUpdate(private val input: File, private val pdf: PdfFile) {
  private class Item(val num: Int, val gen: Int, val bytes: ByteArray)

  private val items = ArrayList<Item>()
  private var next = pdf.size
  fun newNumber() = next++

  fun add(num: Int, gen: Int, body: ByteArray) {
    items += Item(num, gen, "$num $gen obj\n".toByteArray(Charsets.ISO_8859_1) + body + "\nendobj\n".toByteArray(Charsets.ISO_8859_1))
  }
  fun add(num: Int, gen: Int, body: String) = add(num, gen, body.toByteArray(Charsets.ISO_8859_1))
  fun addStream(num: Int, dict: String, data: ByteArray) =
    (pdf.crypt?.stream(data, num, 0) ?: data).let { d -> add(num, 0, "<<$dict/Length ${d.size}>>\nstream\n".toByteArray(Charsets.ISO_8859_1) + d + "\nendstream".toByteArray(Charsets.ISO_8859_1)) }

  /** A text string in the new object [num]. */
  fun text(num: Int, s: String) = PdfFile.textString(s).let { pdf.crypt?.string(it, num, 0) ?: it }

  /** Where a signature goes: the hex between the < > of /Contents, and the numbers of /ByteRange. */
  class Hole(val num: Int, val contentsBytes: Int, val sign: (hash: ByteArray) -> ByteArray)

  fun write(output: File, hole: Hole? = null, progress: (Float) -> Unit = {}) {
    val length = pdf.bytes.size
    val head = if (length > 0 && pdf.bytes.at(length - 1) != '\n'.code) 1 else 0
    val base = length + head
    val body = ByteArrayOutputStream()
    val offsets = ArrayList<Triple<Int, Int, Long>>()
    var holeAt = -1
    for (i in items) {
      if (hole != null && i.num == hole.num) holeAt = body.size()
      offsets += Triple(i.num, i.gen, base + body.size())
      body.write(i.bytes)
    }
    val update = body.toByteArray()
    val tail = xref(offsets, base + update.size)
    val total = base + update.size + tail.size
    // PDF signatures count bytes in 32 bits here and in most readers.
    require(total < Int.MAX_VALUE) { "The file is too large (2 GB at most)" }
    val dir = output.absoluteFile.parentFile!!
    val free = dir.usableSpace
    require(free > total + (32L shl 20)) { "Not enough free space: the copy needs ${total shr 20} MB, ${free shr 20} MB are free" }

    var from = -1L // the hole, in the whole file: '<' … '>'
    var to = -1L
    if (hole != null) {
      val text = String(update, Charsets.ISO_8859_1)
      val lt = text.indexOf("/Contents<", holeAt) + "/Contents".length
      from = base + lt
      to = from + hole.contentsBytes * 2 + 2
      val range = "0 ${pad(from)} ${pad(to)} ${pad(total - to)}".toByteArray(Charsets.ISO_8859_1)
      range.copyInto(update, text.indexOf("[0 $PLACEHOLDER", holeAt) + 1)
    }

    val part = File(dir, output.name + ".part")
    try {
      RandomAccessFile(part, "rw").use { out ->
        out.setLength(0)
        val md = hole?.let { MessageDigest.getInstance("SHA-256") }
        val buf = ByteArray(1 shl 18)
        FileInputStream(input).use { s ->
          var done = 0L
          var told = 0
          while (true) {
            val n = s.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            md?.update(buf, 0, n)
            done += n
            val pct = if (length > 0) (done * 100 / length).toInt() else 100
            if (pct >= told + 2) {
              told = pct
              progress(pct / 100f)
            }
          }
          check(done == length) { "The file changed while it was read" }
        }
        val end = (if (head == 1) byteArrayOf('\n'.code.toByte()) else ByteArray(0)) + update + tail
        out.write(end)
        if (hole != null) {
          md!!.update(end, 0, (from - length).toInt())
          md.update(end, (to - length).toInt(), (total - to).toInt())
          val cms = hole.sign(md.digest())
          require(cms.size <= hole.contentsBytes) { "Signature too large (${cms.size} bytes)" }
          out.seek(from + 1)
          val hex = StringBuilder(cms.size * 2)
          cms.forEach { hex.append("%02X".format(it.toInt() and 0xFF)) }
          out.write(hex.toString().toByteArray(Charsets.ISO_8859_1))
        }
        out.fd.sync()
      }
      check(part.renameTo(output)) { "Could not save ${output.name}" }
    } catch (t: Throwable) {
      part.delete()
      throw t
    }
  }

  /** The cross reference of the update: a table, or a stream when the file uses streams. */
  private fun xref(offsets: List<Triple<Int, Int, Long>>, at: Long): ByteArray {
    val trailer = PdfFile.Dict()
    pdf.trailer["Root"]?.let { trailer["Root"] = it }
    pdf.trailer["Info"]?.let { trailer["Info"] = it }
    pdf.trailer["Encrypt"]?.let { trailer["Encrypt"] = it }
    trailer["ID"] = pdf.trailer["ID"] ?: run {
      val id = PdfFile.Raw("<" + java.util.UUID.randomUUID().toString().replace("-", "") + ">")
      PdfFile.Arr(mutableListOf(id, id))
    }
    trailer["Prev"] = PdfFile.Raw(pdf.startXref.toString())
    val out = ByteArrayOutputStream()
    fun text(s: String) = out.write(s.toByteArray(Charsets.ISO_8859_1))
    if (!pdf.lastXrefIsStream) {
      val sorted = offsets.sortedBy { it.first }
      text("xref\n")
      for ((start, count) in runs(sorted.map { it.first })) {
        text("$start $count\n")
        sorted.filter { it.first in start until start + count }.forEach { text("%010d %05d n\r\n".format(java.util.Locale.US, it.third, it.second)) }
      }
      trailer["Size"] = PdfFile.Raw(next.toString())
      text("trailer\n" + PdfFile.write(trailer) + "\nstartxref\n$at\n%%EOF\n")
      return out.toByteArray()
    }
    val self = next
    val all = (offsets + Triple(self, 0, at)).sortedBy { it.first }
    val data = ByteArrayOutputStream()
    for ((_, gen, off) in all) {
      data.write(1)
      for (shift in intArrayOf(24, 16, 8, 0)) data.write((off ushr shift).toInt())
      data.write(gen ushr 8)
      data.write(gen)
    }
    fun ints(v: List<Int>) = PdfFile.Arr(v.map { PdfFile.Raw("$it") as Any }.toMutableList())
    trailer["Type"] = PdfFile.Name("XRef")
    trailer["Size"] = PdfFile.Raw((self + 1).toString())
    trailer["W"] = ints(listOf(1, 4, 2))
    trailer["Index"] = ints(runs(all.map { it.first }).flatMap { listOf(it.first, it.second) })
    trailer["Length"] = PdfFile.Raw(data.size().toString())
    text("$self 0 obj\n" + PdfFile.write(trailer) + "\nstream\n")
    out.write(data.toByteArray())
    text("\nendstream\nendobj\nstartxref\n$at\n%%EOF\n")
    return out.toByteArray()
  }

  private fun runs(nums: List<Int>): List<Pair<Int, Int>> {
    val out = ArrayList<Pair<Int, Int>>()
    for (n in nums.sorted()) {
      val last = out.lastOrNull()
      if (last != null && last.first + last.second == n) out[out.size - 1] = last.first to last.second + 1
      else out += n to 1
    }
    return out
  }

  companion object {
    const val PLACEHOLDER = "**********"
    /** A number left-aligned in the 10-character placeholder. */
    private fun pad(n: Long) = n.toString().padEnd(PLACEHOLDER.length, ' ')
  }
}
