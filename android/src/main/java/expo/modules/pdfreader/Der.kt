package expo.modules.pdfreader

import java.io.ByteArrayOutputStream
import java.math.BigInteger

/**
 * A minimal ASN.1 reader and DER writer: enough for CMS signatures in PDFs
 * (reading what signers produce, BER indefinite lengths included, and
 * writing our own). Not a general ASN.1 library.
 */
object Der {
  const val INTEGER = 0x02
  const val BIT_STRING = 0x03
  const val OCTET_STRING = 0x04
  const val NULL = 0x05
  const val OID = 0x06
  const val UTF8 = 0x0C
  const val PRINTABLE = 0x13
  const val IA5 = 0x16
  const val UTC_TIME = 0x17
  const val GENERALIZED_TIME = 0x18
  const val BMP = 0x1E
  const val SEQUENCE = 0x30
  const val SET = 0x31

  /** One element: [tag] is the first identifier byte (class, constructed, number < 31). */
  class El(val buf: ByteArray, val tag: Int, val start: Int, val contentStart: Int, val end: Int, val indefinite: Boolean) {
    val constructed get() = tag and 0x20 != 0
    val contextNumber get() = if (tag and 0xC0 == 0x80) tag and 0x1F else -1
    /** Content bytes (for an indefinite length, without the end-of-contents marker). */
    val value: ByteArray get() = buf.copyOfRange(contentStart, if (indefinite) end - 2 else end)
    /** The whole element as encoded. */
    val raw: ByteArray get() = buf.copyOfRange(start, end)
    val children: List<El> by lazy {
      if (!constructed) emptyList() else parseAll(buf, contentStart, if (indefinite) end - 2 else end)
    }
    operator fun get(i: Int) = children[i]
    fun child(contextTag: Int) = children.firstOrNull { it.contextNumber == contextTag }
    fun oid() = oidString(value)
    fun bigInt() = BigInteger(value)
    /** Text of a string type (UTF8, Printable, IA5, BMP…). */
    fun string(): String = when (tag) {
      BMP -> String(value, Charsets.UTF_16BE)
      UTF8 -> String(value, Charsets.UTF_8)
      else -> String(value, Charsets.ISO_8859_1)
    }
  }

  fun parse(buf: ByteArray, offset: Int = 0): El = parseAt(buf, offset, buf.size)

  fun parseAll(buf: ByteArray, from: Int, to: Int): List<El> {
    val out = ArrayList<El>()
    var i = from
    while (i < to) {
      // End-of-contents of an indefinite length: the caller stops here.
      if (buf[i].toInt() == 0 && i + 1 < to && buf[i + 1].toInt() == 0) break
      val el = parseAt(buf, i, to)
      out += el
      i = el.end
    }
    return out
  }

  private const val MAX_DEPTH = 64

  private fun parseAt(buf: ByteArray, offset: Int, limit: Int, depth: Int = 0): El {
    require(depth <= MAX_DEPTH) { "elements nested too deep" }
    var i = offset
    val tag = buf[i++].toInt() and 0xFF
    if (tag and 0x1F == 0x1F) throw IllegalArgumentException("high tag numbers are not supported")
    var len = buf[i++].toInt() and 0xFF
    if (len == 0x80) {
      // Indefinite length (BER): children until 00 00.
      if (tag and 0x20 == 0) throw IllegalArgumentException("indefinite length on a primitive")
      var j = i
      while (true) {
        if (j + 1 >= limit) throw IllegalArgumentException("unterminated indefinite length")
        if (buf[j].toInt() == 0 && buf[j + 1].toInt() == 0) break
        j = parseAt(buf, j, limit, depth + 1).end
      }
      return El(buf, tag, offset, i, j + 2, true)
    }
    if (len and 0x80 != 0) {
      val n = len and 0x7F
      if (n == 0 || n > 4) throw IllegalArgumentException("unsupported length")
      len = 0
      repeat(n) { len = (len shl 8) or (buf[i++].toInt() and 0xFF) }
    }
    if (len < 0 || len > limit - i) throw IllegalArgumentException("element overruns its parent")
    return El(buf, tag, offset, i, i + len, false)
  }

  fun oidString(v: ByteArray): String {
    val parts = ArrayList<Long>()
    var n = 0L
    for (b in v) {
      n = (n shl 7) or (b.toLong() and 0x7F)
      if (b.toInt() and 0x80 == 0) {
        if (parts.isEmpty()) {
          val first = if (n < 40) 0 else if (n < 80) 1 else 2
          parts += first.toLong()
          parts += n - first * 40
        } else parts += n
        n = 0
      }
    }
    return parts.joinToString(".")
  }

  /* --- writer ----------------------------------------------------------------------- */

  fun tlv(tag: Int, content: ByteArray): ByteArray {
    val out = ByteArrayOutputStream(content.size + 6)
    out.write(tag)
    val n = content.size
    when {
      n < 0x80 -> out.write(n)
      n < 0x100 -> { out.write(0x81); out.write(n) }
      n < 0x10000 -> { out.write(0x82); out.write(n shr 8); out.write(n) }
      n < 0x1000000 -> { out.write(0x83); out.write(n shr 16); out.write(n shr 8); out.write(n) }
      else -> { out.write(0x84); out.write(n ushr 24); out.write(n shr 16); out.write(n shr 8); out.write(n) }
    }
    out.write(content)
    return out.toByteArray()
  }

  private fun cat(items: Array<out ByteArray>): ByteArray {
    val out = ByteArrayOutputStream()
    items.forEach { out.write(it) }
    return out.toByteArray()
  }

  fun seq(vararg items: ByteArray) = tlv(SEQUENCE, cat(items))
  /** A DER SET OF: elements sorted by their encoding. */
  fun set(vararg items: ByteArray) = tlv(SET, cat(sorted(items)))
  /** [n] IMPLICIT, constructed: the content of a SET OF, sorted, under a context tag. */
  fun implicitSet(n: Int, items: List<ByteArray>) = tlv(0xA0 or n, cat(sorted(items.toTypedArray())))
  /** [n] EXPLICIT. */
  fun explicit(n: Int, inner: ByteArray) = tlv(0xA0 or n, inner)
  fun octets(v: ByteArray) = tlv(OCTET_STRING, v)
  fun integer(v: BigInteger) = tlv(INTEGER, v.toByteArray())
  fun integer(v: Int) = integer(BigInteger.valueOf(v.toLong()))
  fun nul() = byteArrayOf(NULL.toByte(), 0)

  fun oid(dotted: String): ByteArray {
    val p = dotted.split('.').map { it.toLong() }
    val out = ByteArrayOutputStream()
    fun base128(v: Long) {
      val bytes = ArrayList<Int>()
      var x = v
      do {
        bytes.add(0, (x and 0x7F).toInt())
        x = x shr 7
      } while (x > 0)
      bytes.forEachIndexed { i, b -> out.write(if (i < bytes.size - 1) b or 0x80 else b) }
    }
    base128(p[0] * 40 + p[1])
    p.drop(2).forEach(::base128)
    return tlv(OID, out.toByteArray())
  }

  private fun sorted(items: Array<out ByteArray>): Array<out ByteArray> = items.sortedWith { a, b ->
    for (i in 0 until minOf(a.size, b.size)) {
      val d = (a[i].toInt() and 0xFF) - (b[i].toInt() and 0xFF)
      if (d != 0) return@sortedWith d
    }
    a.size - b.size
  }.toTypedArray()
}
