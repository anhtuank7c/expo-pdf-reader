package expo.modules.pdfreader

import java.io.ByteArrayOutputStream
import java.util.zip.Inflater

/**
 * Just enough of a PDF parser to append an incremental update: the cross
 * reference (tables and streams, with their /Prev chain), the trailer, and
 * the objects the update rewrites (catalog, page, AcroForm), including those
 * kept in object streams. Values keep their source text (strings, numbers),
 * so a rewritten object says exactly what it said before, plus our change.
 */
class PdfFile(file: java.io.File, password: String = "") : java.io.Closeable {
  /** Bytes by position: the file, a block at a time, or a decoded object stream. */
  interface Bytes {
    val size: Long
    /** The byte at [i], or -1 past the end. */
    fun at(i: Long): Int
    fun slice(from: Long, length: Int): ByteArray
    fun text(from: Long, to: Long): String {
      require(to - from in 0..MAX_TOKEN) { "a value too long at $from" }
      return String(slice(from, (to - from).toInt()), Charsets.ISO_8859_1)
    }
  }

  private class Memory(val b: ByteArray) : Bytes {
    override val size get() = b.size.toLong()
    override fun at(i: Long) = if (i in 0 until size) b[i.toInt()].toInt() and 0xFF else -1
    override fun slice(from: Long, length: Int) = b.copyOfRange(from.toInt(), from.toInt() + length)
  }

  private class Blocks(val f: java.io.RandomAccessFile) : Bytes {
    override val size = f.length()
    private val cache = object : LinkedHashMap<Long, ByteArray>(64, 0.75f, true) {
      override fun removeEldestEntry(e: MutableMap.MutableEntry<Long, ByteArray>?) = this.size > 48
    }
    private var lastNo = -1L
    private var last = ByteArray(0)
    override fun at(i: Long): Int {
      if (i < 0 || i >= size) return -1
      val no = i shr 16
      if (no != lastNo) {
        last = cache.getOrPut(no) { slice(no shl 16, minOf(65536L, size - (no shl 16)).toInt()) }
        lastNo = no
      }
      return last[(i and 0xFFFF).toInt()].toInt() and 0xFF
    }
    override fun slice(from: Long, length: Int): ByteArray {
      require(from >= 0 && length >= 0 && from + length <= size) { "reads past the end of the file" }
      f.seek(from)
      return ByteArray(length).also { f.readFully(it) }
    }
  }

  private val raf = java.io.RandomAccessFile(file, "r")
  val bytes: Bytes = Blocks(raf)
  override fun close() = raf.close()

  /* --- values ------------------------------------------------------------------------- */

  data class Ref(val num: Int, val gen: Int) {
    override fun toString() = "$num $gen R"
  }
  data class Name(val name: String) {
    override fun toString() = "/$name"
  }
  /** A number, string, boolean or null, as written in the file (latin-1). */
  data class Raw(val text: String) {
    override fun toString() = text
  }
  class Dict(val map: LinkedHashMap<String, Any> = LinkedHashMap()) {
    operator fun get(k: String) = map[k]
    operator fun set(k: String, v: Any) { map[k] = v }
  }
  class Arr(val items: MutableList<Any> = ArrayList())
  class Stream(val dict: Dict, val dataStart: Long, val num: Int, val gen: Int)

  private sealed class Entry {
    class Offset(val offset: Long, val gen: Int) : Entry()
    class InStream(val stream: Int, val index: Int) : Entry()
    object Free : Entry()
  }

  private val xref = HashMap<Int, Entry>()
  private val objStmCache = HashMap<Int, Pair<Bytes, IntArray>>()
  /** The newest trailer (for an xref stream: its dictionary). */
  val trailer: Dict
  val startXref: Long
  val lastXrefIsStream: Boolean

  /** Set for encrypted files (that open without a password). */
  var crypt: PdfCrypt? = null
    private set

  /** Not a damaged file: one that must not, or cannot, be changed. */
  class Refused(message: String) : Exception(message)

  /** An object to be written again under its number. */
  fun serialize(num: Int, v: Any?): String {
    val c = crypt
    return write(if (c != null && xref[num] is Entry.InStream) c.strings(v, num, 0) else v)
  }

  init {
    val tail = bytes.text(maxOf(0L, bytes.size - 2048), bytes.size)
    val at = tail.lastIndexOf("startxref")
    require(at >= 0) { "no startxref" }
    startXref = Regex("startxref\\s+(\\d+)").find(tail, at)!!.groupValues[1].toLong()
    var t: Dict? = null
    var isStream = false
    var pos: Long? = startXref
    val seen = HashSet<Long>()
    while (pos != null && seen.add(pos)) {
      val (tr, stream) = readXrefSection(pos)
      if (t == null) {
        t = tr
        isStream = stream
      }
      // Hybrid files: the table's trailer points to an xref stream too.
      (tr["XRefStm"] as? Raw)?.text?.toLongOrNull()?.let { if (seen.add(it)) readXrefSection(it) }
      pos = (tr["Prev"] as? Raw)?.text?.toLongOrNull()
    }
    trailer = t ?: throw IllegalArgumentException("no trailer")
    lastXrefIsStream = isStream
    try {
      (resolve(trailer["Encrypt"]) as? Dict)?.let { e ->
        val id = ((resolve(trailer["ID"]) as? Arr)?.items?.firstOrNull() as? Raw)?.let { PdfCrypt.decodeString(it.text) } ?: ByteArray(0)
        crypt = PdfCrypt(e, id, password.toByteArray(Charsets.UTF_8), ::resolve)
      }
    } catch (e: Exception) {
      raf.close()
      throw Refused(e.message ?: "This PDF cannot be changed")
    }
  }

  private fun readXrefSection(offset: Long): Pair<Dict, Boolean> {
    val lx = Lexer(offset)
    lx.skipSpace()
    if (lx.peekKeyword("xref")) {
      lx.pos += 4
      while (true) {
        lx.skipSpace()
        if (lx.peekKeyword("trailer")) {
          lx.pos += 7
          return (lx.value() as Dict) to false
        }
        val start = lx.token().toInt()
        val count = lx.token().toInt()
        require(start >= 0 && count >= 0) { "bad xref table" }
        for (k in 0 until count) {
          val off = lx.token().toLong()
          val gen = lx.token().toInt()
          val type = lx.token()
          val num = start + k
          require(num in xref || xref.size < MAX_OBJECTS) { "too many objects" }
          if (num !in xref) xref[num] = if (type == "n") Entry.Offset(off, gen) else Entry.Free
        }
      }
    }
    // An xref stream: "n g obj << /Type /XRef … >> stream".
    val (_, value) = parseIndirectAt(offset)
    val s = value as? Stream ?: throw IllegalArgumentException("bad xref at $offset")
    val d = s.dict
    val w = (d["W"] as Arr).items.map { (it as Raw).text.toInt() }
    // A row takes bytes: entries without any could be counted forever.
    require(w.size >= 3 && w.all { it in 0..8 } && w[0] + w[1] + w[2] > 0) { "bad xref stream" }
    val size = (d["Size"] as Raw).text.toInt()
    val index = (d["Index"] as? Arr)?.items?.map { (it as Raw).text.toInt() } ?: listOf(0, size)
    val data = streamData(s)
    var p = 0
    fun field(n: Int, default: Long): Long {
      if (n == 0) return default
      var v = 0L
      repeat(n) { v = (v shl 8) or (data[p++].toLong() and 0xFF) }
      return v
    }
    for (k in 0 until index.size - 1 step 2) {
      require(index[k] >= 0 && index[k + 1] >= 0) { "bad xref stream" }
      for (j in 0 until index[k + 1]) {
        val type = field(w[0], 1).toInt()
        val a = field(w[1], 0)
        val b = field(w[2], 0)
        val num = index[k] + j
        if (num in xref) continue
        require(xref.size < MAX_OBJECTS) { "too many objects" }
        xref[num] = when (type) {
          1 -> Entry.Offset(a, b.toInt())
          2 -> Entry.InStream(a.toInt(), b.toInt())
          else -> Entry.Free
        }
      }
    }
    return d to true
  }

  /* --- objects -------------------------------------------------------------------------- */

  fun genOf(num: Int) = (xref[num] as? Entry.Offset)?.gen ?: 0

  /** The value of object [num] (a Stream for a stream), or null. */
  fun obj(num: Int): Any? {
    // An object stream that is, or whose length is, inside itself.
    require(nested < 32) { "objects that refer to themselves" }
    nested++
    try {
      return read(num)
    } finally {
      nested--
    }
  }

  private var nested = 0

  private fun read(num: Int): Any? = when (val e = xref[num]) {
    is Entry.Offset -> parseIndirectAt(e.offset).second
    is Entry.InStream -> {
      val (data, offsets) = objStmCache.getOrPut(e.stream) {
        val s = obj(e.stream) as Stream
        val n = (s.dict["N"] as Raw).text.toInt()
        val first = (s.dict["First"] as Raw).text.toInt()
        val d: Bytes = Memory(streamData(s))
        val lx = Lexer(0, d)
        require(n in 0..d.size / 2) { "bad object stream" }
        val offs = IntArray(n)
        for (k in 0 until n) {
          lx.token()
          offs[k] = first + lx.token().toInt()
        }
        d to offs
      }
      Lexer(offsets[e.index].toLong(), data).value()
    }
    else -> null
  }

  fun resolve(v: Any?): Any? = if (v is Ref) obj(v.num) else v

  private fun parseIndirectAt(offset: Long): Pair<Ref, Any> {
    val lx = Lexer(offset)
    val num = lx.token().toInt()
    val gen = lx.token().toInt()
    require(lx.token() == "obj") { "no object at $offset" }
    val v = lx.value()
    lx.skipSpace()
    if (v is Dict && lx.peekKeyword("stream")) {
      lx.pos += 6
      if (lx.data.at(lx.pos) == '\r'.code) lx.pos++
      if (lx.data.at(lx.pos) == '\n'.code) lx.pos++
      return Ref(num, gen) to Stream(v, lx.pos, num, gen)
    }
    return Ref(num, gen) to v
  }

  /** Decoded data of a stream (no filter or FlateDecode, PNG/TIFF predictors). */
  fun streamData(s: Stream): ByteArray {
    val len = (resolve(s.dict["Length"]) as Raw).text.toInt()
    require(len in 0..MAX_STREAM) { "a cross reference or object stream too large" }
    val stored = bytes.slice(s.dataStart, len)
    val raw = if ((s.dict["Type"] as? Name)?.name == "XRef") stored else crypt?.decryptStream(stored, s.num, s.gen) ?: stored
    val filter = s.dict["Filter"].let { if (it is Arr) it.items.firstOrNull() else it } as? Name
    if (filter == null) return raw
    require(filter.name == "FlateDecode") { "unsupported filter ${filter.name}" }
    val inf = Inflater()
    inf.setInput(raw)
    val out = ByteArrayOutputStream(raw.size * 4)
    val buf = ByteArray(65536)
    while (!inf.finished()) {
      val n = inf.inflate(buf)
      if (n == 0 && (inf.needsInput() || inf.needsDictionary())) break
      out.write(buf, 0, n)
      require(out.size() <= MAX_STREAM) { "a cross reference or object stream too large" }
    }
    inf.end()
    val params = resolve(s.dict["DecodeParms"]).let { if (it is Arr) it.items.firstOrNull() else it } as? Dict
    val predictor = (params?.get("Predictor") as? Raw)?.text?.toInt() ?: 1
    if (predictor < 10) return out.toByteArray()
    val columns = (params?.get("Columns") as? Raw)?.text?.toInt() ?: 1
    return unpredictPng(out.toByteArray(), columns)
  }

  private fun unpredictPng(data: ByteArray, columns: Int): ByteArray {
    require(columns in 1..65536) { "bad predictor" }
    val rowLen = columns + 1
    val rows = data.size / rowLen
    val out = ByteArray(rows * columns)
    val prev = ByteArray(columns)
    for (r in 0 until rows) {
      val type = data[r * rowLen].toInt()
      for (c in 0 until columns) {
        val x = data[r * rowLen + 1 + c].toInt() and 0xFF
        val a = if (c > 0) out[r * columns + c - 1].toInt() and 0xFF else 0
        val b = prev[c].toInt() and 0xFF
        val cc = if (c > 0) prev[c - 1].toInt() and 0xFF else 0
        val v = when (type) {
          1 -> x + a
          2 -> x + b
          3 -> x + (a + b) / 2
          4 -> {
            val p = a + b - cc
            val pa = kotlin.math.abs(p - a)
            val pb = kotlin.math.abs(p - b)
            val pc = kotlin.math.abs(p - cc)
            x + if (pa <= pb && pa <= pc) a else if (pb <= pc) b else cc
          }
          else -> x
        }
        out[r * columns + c] = v.toByte()
      }
      System.arraycopy(out, r * columns, prev, 0, columns)
    }
    return out
  }

  /* --- documents ------------------------------------------------------------------------- */

  val rootRef: Ref get() = trailer["Root"] as Ref
  val size: Int get() = (trailer["Size"] as Raw).text.toInt()

  /** The object of page [index] (0-based), walking the page tree. */
  fun pageRef(index: Int): Ref {
    val catalog = obj(rootRef.num) as Dict
    var node = catalog["Pages"] as Ref
    var i = index
    var depth = 0
    while (true) {
      require(depth++ < 64) { "the page tree loops" }
      val d = obj(node.num) as Dict
      val kids = (resolve(d["Kids"]) as Arr).items.map { it as Ref }
      var next: Ref? = null
      for (kid in kids) {
        val k = obj(kid.num) as Dict
        val isPages = (k["Type"] as? Name)?.name == "Pages" || k["Kids"] != null
        if (isPages) {
          val count = (k["Count"] as Raw).text.toInt()
          if (i < count) { next = kid; break }
          i -= count
        } else {
          if (i == 0) return kid
          i--
        }
      }
      node = next ?: throw IllegalArgumentException("no page $index")
    }
  }

  /* --- lexer ---------------------------------------------------------------------------- */

  inner class Lexer(var pos: Long, val data: Bytes = bytes) {
    private var depth = 0

    init {
      require(pos in 0..data.size) { "an offset outside the file: $pos" }
    }

    private fun isSpace(b: Int) = b == 0x20 || b == 0x0A || b == 0x0D || b == 0x09 || b == 0x0C || b == 0x00
    private fun isDelim(b: Int) = b == '('.code || b == ')'.code || b == '<'.code || b == '>'.code || b == '['.code ||
      b == ']'.code || b == '{'.code || b == '}'.code || b == '/'.code || b == '%'.code
    private fun at(i: Long) = data.at(i)

    fun skipSpace() {
      while (pos < data.size) {
        val b = at(pos)
        if (isSpace(b)) pos++
        else if (b == '%'.code) { while (pos < data.size && at(pos) != 0x0A && at(pos) != 0x0D) pos++ }
        else break
      }
    }

    fun peekKeyword(k: String): Boolean {
      for (i in k.indices) if (at(pos + i) != k[i].code) return false
      val after = at(pos + k.length)
      return after == -1 || isSpace(after) || isDelim(after)
    }

    /** A regular token (number or keyword). */
    fun token(): String {
      skipSpace()
      val start = pos
      while (pos < data.size && !isSpace(at(pos)) && !isDelim(at(pos))) pos++
      return data.text(start, pos)
    }

    /** A damaged or crafted file ends in an error, not in a loop. */
    fun value(): Any {
      require(depth < 100) { "values nested too deep" }
      depth++
      try {
        return read()
      } finally {
        depth--
      }
    }

    private fun read(): Any {
      skipSpace()
      require(pos < data.size) { "the file ends in the middle of a value" }
      val b = at(pos)
      return when {
        b == '/'.code -> {
          pos++
          val start = pos
          while (pos < data.size && !isSpace(at(pos)) && !isDelim(at(pos))) pos++
          Name(data.text(start, pos))
        }
        b == '<'.code && at(pos + 1) == '<'.code -> {
          pos += 2
          val d = Dict()
          while (true) {
            skipSpace()
            if (at(pos) == '>'.code && at(pos + 1) == '>'.code) { pos += 2; break }
            val k = value() as Name
            d[k.name] = value()
          }
          d
        }
        b == '<'.code -> {
          val start = pos
          while (at(pos) != '>'.code && at(pos) != -1) pos++
          pos++
          Raw(data.text(start, pos))
        }
        b == '('.code -> {
          val start = pos
          var depth = 0
          do {
            when (at(pos)) {
              '\\'.code -> pos++
              '('.code -> depth++
              ')'.code -> depth--
            }
            pos++
          } while (depth > 0 && pos < data.size)
          Raw(data.text(start, pos))
        }
        b == '['.code -> {
          pos++
          val a = Arr()
          while (true) {
            skipSpace()
            if (at(pos) == ']'.code) { pos++; break }
            a.items += value()
          }
          a
        }
        else -> {
          val t = token()
          require(t.isNotEmpty()) { "unexpected character at $pos" }
          // "n g R": a reference.
          if (t.isNotEmpty() && t.all { it.isDigit() }) {
            val save = pos
            val g = token()
            if (g.isNotEmpty() && g.all { it.isDigit() }) {
              val r = token()
              if (r == "R") return Ref(t.toInt(), g.toInt())
            }
            pos = save
          }
          Raw(t)
        }
      }
    }
  }

  companion object {
    private const val MAX_TOKEN = 16L shl 20
    // By the memory an app may have on this phone: an entry of the table takes about
    // 100 bytes, and a stream being inflated up to three times its size.
    private val MEMORY = Runtime.getRuntime().maxMemory()
    private val MAX_STREAM = minOf(64L shl 20, MEMORY / 12).toInt()
    private val MAX_OBJECTS = minOf(1L shl 20, MEMORY / 400).toInt()

    /** Serializes a value the way it was read (strings and numbers verbatim). */
    fun write(v: Any?, out: StringBuilder) {
      when (v) {
        is Dict -> {
          out.append("<<")
          v.map.forEach { (k, x) -> out.append('/').append(k).append(' '); write(x, out); out.append(' ') }
          out.append(">>")
        }
        is Arr -> {
          out.append('[')
          v.items.forEachIndexed { i, x -> if (i > 0) out.append(' '); write(x, out) }
          out.append(']')
        }
        null -> out.append("null")
        else -> out.append(v.toString())
      }
    }

    fun write(v: Any?) = StringBuilder().also { write(v, it) }.toString()

    /** A text string for PDF: UTF-16BE with its BOM, as hex. */
    fun textString(s: String): Raw {
      val sb = StringBuilder("<FEFF")
      s.toByteArray(Charsets.UTF_16BE).forEach { sb.append("%02X".format(it.toInt() and 0xFF)) }
      return Raw(sb.append('>').toString())
    }
  }
}
