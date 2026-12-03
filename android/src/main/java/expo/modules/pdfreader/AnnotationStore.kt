package expo.modules.pdfreader

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.util.BitSet
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The reader's own data, on the phone, in SQLite: highlights, notes on the
 * page, handwriting, bookmarks, and how far each document was read.
 *
 * Documents are keyed by `book:<id>` for books of the server, `pdf:<file id>`
 * for files (the permanent PDF identifier, which a signed or annotated copy
 * keeps). Positions are normalized to the displayed page (0..1 from the top
 * left), so they hold at any zoom and on any screen.
 *
 * Nothing is deleted outright: a deletion is a tombstone with a newer
 * `updatedAt`, and every change marks the row dirty, so a sync can send what
 * changed and the last write wins on both sides (see AnnotationSync).
 */
class AnnotationStore private constructor(context: Context) :
  SQLiteOpenHelper(context, "expo-pdf-reader.db", null, 1) {

  data class Annotation(
    val id: String,
    val doc: String,
    val page: Int,
    /** highlight | note | ink | bookmark */
    val kind: String,
    /** ARGB. */
    val color: Int,
    /** Highlight boxes, one per line. */
    val rects: List<RectF> = emptyList(),
    /** The highlighted text. */
    val text: String = "",
    /** The note written by the reader (on a note, or on a highlight). */
    val note: String = "",
    /** Handwriting: strokes of x, y pairs. */
    val strokes: List<FloatArray> = emptyList(),
    /** Stroke width, as a fraction of the page width. */
    val inkWidth: Float = 0.004f,
    /** Where a note sits on the page (its top left). */
    val x: Float = 0f,
    val y: Float = 0f,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
    val deleted: Boolean = false,
  ) {
    /** The area it covers on its page, for hit tests. */
    fun bounds(): RectF = when (kind) {
      "highlight" -> RectF(rects.firstOrNull() ?: RectF()).also { r -> rects.forEach { r.union(it) } }
      "ink" -> RectF(Float.MAX_VALUE, Float.MAX_VALUE, -Float.MAX_VALUE, -Float.MAX_VALUE).also { r ->
        strokes.forEach { s -> for (k in s.indices step 2) r.union(s[k], s[k + 1]) }
        r.inset(-inkWidth * 2, -inkWidth * 2)
      }
      "note" -> RectF(x, y, x + 0.4f, y + 0.12f)
      else -> RectF(0.86f, 0f, 1f, 0.08f)
    }
  }

  data class Progress(val doc: String, val page: Int, val pageCount: Int, val read: BitSet, val updatedAt: Long)

  override fun onCreate(db: SQLiteDatabase) {
    db.execSQL(
      """CREATE TABLE annotations (
        id TEXT PRIMARY KEY, doc TEXT NOT NULL, page INTEGER NOT NULL, kind TEXT NOT NULL,
        color INTEGER NOT NULL, rects TEXT, text TEXT, note TEXT, ink TEXT, x REAL, y REAL,
        created INTEGER NOT NULL, updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
        dirty INTEGER NOT NULL DEFAULT 1)""",
    )
    db.execSQL("CREATE INDEX annotations_doc ON annotations(doc, deleted)")
    db.execSQL(
      """CREATE TABLE progress (
        doc TEXT PRIMARY KEY, page INTEGER NOT NULL, pages INTEGER NOT NULL, read BLOB,
        updated INTEGER NOT NULL, dirty INTEGER NOT NULL DEFAULT 1)""",
    )
    db.execSQL("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
  }

  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {}

  /* --- listeners ------------------------------------------------------------------ */

  private val listeners = CopyOnWriteArrayList<(String) -> Unit>()
  private val main = Handler(Looper.getMainLooper())

  /** Called on the main thread with the document whose annotations changed. */
  fun addListener(l: (String) -> Unit) = listeners.add(l)
  fun removeListener(l: (String) -> Unit) = listeners.remove(l)
  private fun changed(doc: String) = main.post { listeners.forEach { it(doc) } }

  /* --- annotations ------------------------------------------------------------------ */

  fun list(doc: String, includeDeleted: Boolean = false): List<Annotation> =
    rows(if (includeDeleted) "doc = ?" else "doc = ? AND deleted = 0", arrayOf(doc), "page, created")

  fun get(id: String): Annotation? =
    rows("id = ?", arrayOf(id)).firstOrNull()

  /** Undo and redo of the changes made through [put] and [delete]. */
  val history = AnnotationHistory(this)

  /** The reader's reading speed, for auto scrolling. */
  val pace: ReadingPace by lazy { ReadingPace(this) }

  /**
   * Adds or changes an annotation (a new id when it has none). [record]:
   * false for changes that are not the reader's own steps (undo, redo).
   */
  fun put(a: Annotation, record: Boolean = true): Annotation {
    val now = System.currentTimeMillis()
    val old = if (a.id.isNotEmpty()) get(a.id) else null
    val saved = a.copy(
      id = a.id.ifEmpty { UUID.randomUUID().toString() },
      createdAt = old?.createdAt ?: a.createdAt.takeIf { it > 0 } ?: now,
      updatedAt = maxOf(now, (old?.updatedAt ?: 0) + 1),
    )
    writableDatabase.insertWithOnConflict("annotations", null, values(saved, dirty = true), SQLiteDatabase.CONFLICT_REPLACE)
    if (record) history.record(old, saved)
    changed(saved.doc)
    return saved
  }

  fun delete(id: String) {
    val a = get(id) ?: return
    put(a.copy(deleted = true))
  }

  /** The page's bookmark, if any. */
  fun bookmark(doc: String, page: Int) = list(doc).firstOrNull { it.kind == "bookmark" && it.page == page }

  /* --- reading progress ------------------------------------------------------------- */

  fun progress(doc: String): Progress? =
    readableDatabase.query("progress", null, "doc = ?", arrayOf(doc), null, null, null).use { c ->
      if (!c.moveToNext()) null else Progress(
        doc, c.getInt(c.getColumnIndexOrThrow("page")), c.getInt(c.getColumnIndexOrThrow("pages")),
        BitSet.valueOf(c.getBlob(c.getColumnIndexOrThrow("read")) ?: ByteArray(0)),
        c.getLong(c.getColumnIndexOrThrow("updated")),
      )
    }

  /**
   * Pages read stay read: an open reader does not know those a sync brought
   * meanwhile. What is to be sent is newer than what it replaces, as with
   * annotations, even when that came from a device whose clock is ahead.
   */
  fun saveProgress(p: Progress, dirty: Boolean = true) {
    val db = writableDatabase
    db.beginTransaction()
    try {
      val read = p.read.clone() as BitSet
      val old = progress(p.doc)
      old?.let { read.or(it.read) }
      val updatedAt = if (dirty && old != null && old.updatedAt < Long.MAX_VALUE) maxOf(p.updatedAt, old.updatedAt + 1) else p.updatedAt
      writeProgress(p.copy(read = read, updatedAt = updatedAt), dirty)
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  private fun writeProgress(p: Progress, dirty: Boolean) {
    writableDatabase.insertWithOnConflict(
      "progress", null,
      ContentValues().apply {
        put("doc", p.doc)
        put("page", p.page)
        put("pages", p.pageCount)
        put("read", p.read.toByteArray())
        put("updated", p.updatedAt)
        put("dirty", if (dirty) 1 else 0)
      },
      SQLiteDatabase.CONFLICT_REPLACE,
    )
  }

  /* --- sync --------------------------------------------------------------------------- */

  fun meta(key: String): String? =
    reading { db ->
      db.rawQuery("SELECT ${start("value")} FROM meta WHERE key = ?", arrayOf(key)).use { c ->
        if (c.moveToNext()) whole(db, c, 0, "meta", "value", "key", key) else null
      }
    }

  fun setMeta(key: String, value: String) {
    writableDatabase.insertWithOnConflict("meta", null, ContentValues().apply { put("key", key); put("value", value) }, SQLiteDatabase.CONFLICT_REPLACE)
  }

  fun removeMeta(key: String) {
    writableDatabase.delete("meta", "key = ?", arrayOf(key))
  }

  /* --- copies the reader made (signed, or with handwriting written in) ---------------- */

  /** Where a copy came from, kept after the app closes: what was put in it, and the way back. */
  fun setOrigin(output: String, action: String, input: String, items: List<Annotation>, signer: String? = null, page: Int = -1) =
    setMeta("copy:$output", JSONObject().put("action", action).put("input", input).put("sent", false).put("at", System.currentTimeMillis())
      .put("signer", signer ?: "").put("page", page).put("items", JSONArray(items.map { toJson(it) })).toString())

  fun origin(output: String): JSONObject? = meta("copy:$output")?.let { JSONObject(it) }

  fun originItems(o: JSONObject): List<Annotation> = o.getJSONArray("items").let { a -> (0 until a.length()).map { fromJson(a.getJSONObject(it)) } }

  fun forgetOrigin(output: String) = removeMeta("copy:$output")

  fun markOriginSent(output: String): Boolean {
    val o = origin(output) ?: return false
    setMeta("copy:$output", o.put("sent", true).toString())
    return true
  }

  /** Changes not sent yet: annotations (tombstones included) and progress. Not those of more than [maxBytes]: see [dirtyOver]. */
  fun dirty(maxBytes: Int = Int.MAX_VALUE): Pair<List<Annotation>, List<Progress>> {
    val a = rows("dirty = 1 AND $BYTES <= $maxBytes", emptyArray())
    val p = readableDatabase.query("progress", null, "dirty = 1", null, null, null, null).use { c ->
      generateSequence {
        if (!c.moveToNext()) null else Progress(
          c.getString(c.getColumnIndexOrThrow("doc")), c.getInt(c.getColumnIndexOrThrow("page")),
          c.getInt(c.getColumnIndexOrThrow("pages")), BitSet.valueOf(c.getBlob(c.getColumnIndexOrThrow("read")) ?: ByteArray(0)),
          c.getLong(c.getColumnIndexOrThrow("updated")),
        )
      }.toList()
    }
    return a to p
  }

  /** The unsent annotations of more than [maxBytes], without what is long in them: reading it could take all the memory. */
  fun dirtyOver(maxBytes: Int): List<Annotation> = rows("dirty = 1 AND $BYTES > $maxBytes", emptyArray(), long = false)

  private fun isDirty(table: String, key: String, value: String) =
    readableDatabase.query(table, arrayOf("dirty"), "$key = ?", arrayOf(value), null, null, null).use { it.moveToNext() && it.getInt(0) == 1 }

  /** Marks what was sent as clean, unless it changed again meanwhile. */
  fun markSent(annotations: List<Annotation>, progress: List<Progress>) {
    val db = writableDatabase
    db.beginTransaction()
    try {
      annotations.forEach { db.execSQL("UPDATE annotations SET dirty = 0 WHERE id = ? AND updated = ?", arrayOf(it.id, it.updatedAt)) }
      progress.forEach { db.execSQL("UPDATE progress SET dirty = 0 WHERE doc = ? AND updated = ?", arrayOf(it.doc, it.updatedAt)) }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  /**
   * Applies changes from elsewhere: the newer `updatedAt` wins, and pages read
   * anywhere stay read. Returns how many were taken.
   *
   * What is dated in the future was written when the clock was ahead: when it
   * has been sent, the server's version is not older, whatever the times.
   */
  fun applyRemote(annotations: List<Annotation>, progress: List<Progress>): Int {
    val db = writableDatabase
    val docs = HashSet<String>()
    var taken = 0
    val future = System.currentTimeMillis() + 60_000
    db.beginTransaction()
    try {
      for (a in annotations) {
        val local = get(a.id)
        if (local != null && local.updatedAt >= a.updatedAt && (local.updatedAt <= future || local == a || isDirty("annotations", "id", a.id))) continue
        db.insertWithOnConflict("annotations", null, values(a, dirty = false), SQLiteDatabase.CONFLICT_REPLACE)
        docs += a.doc
        taken++
      }
      for (p in progress) {
        val local = progress(p.doc)
        val read = p.read.clone() as BitSet
        local?.let { read.or(it.read) }
        val keep = local != null && local.updatedAt >= p.updatedAt && (local.updatedAt <= future || isDirty("progress", "doc", p.doc))
        val merged = (if (keep) local!! else p).copy(read = read)
        if (merged == local) continue
        // To send: pages the other side lacks, or a newer position not sent yet.
        val unsent = merged.updatedAt > p.updatedAt && isDirty("progress", "doc", p.doc)
        writeProgress(merged, dirty = read != p.read || unsent)
        taken++
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
    docs.forEach { changed(it) }
    return taken
  }

  /* --- rows and JSON --------------------------------------------------------------------- */

  private fun values(a: Annotation, dirty: Boolean) = ContentValues().apply {
    put("id", a.id)
    put("doc", a.doc)
    put("page", a.page)
    put("kind", a.kind)
    put("color", a.color)
    put("rects", JSONArray(a.rects.map { JSONArray(listOf(it.left, it.top, it.right, it.bottom)) }).toString())
    put("text", a.text)
    put("note", a.note)
    put("ink", JSONObject().put("width", a.inkWidth.toDouble()).put("strokes", JSONArray(a.strokes.map { s -> JSONArray(s.map { it.toDouble() }) })).toString())
    put("x", a.x)
    put("y", a.y)
    put("created", a.createdAt)
    put("updated", a.updatedAt)
    put("deleted", if (a.deleted) 1 else 0)
    put("dirty", if (dirty) 1 else 0)
  }

  private fun rows(where: String, args: Array<String>, order: String = "rowid", long: Boolean = true): List<Annotation> = reading { db ->
    db.rawQuery(
      "SELECT id, doc, page, kind, color, x, y, created, updated, deleted, ${LONG.joinToString { if (long) start(it) else "NULL, NULL" }} FROM annotations WHERE $where ORDER BY $order", args,
    ).use { c -> generateSequence { if (c.moveToNext()) read(db, c) else null }.toList() }
  }

  /** One state of the database, for what takes several queries to read. */
  private fun <T> reading(block: (SQLiteDatabase) -> T): T {
    val db = readableDatabase
    db.beginTransactionNonExclusive()
    try {
      return block(db).also { db.setTransactionSuccessful() }
    } finally {
      db.endTransaction()
    }
  }

  /** A column that can be long: its first bytes, and how many there are. A row over 2 MB cannot be read at once. */
  private fun start(column: String) = "substr(CAST($column AS BLOB), 1, $PIECE), length(CAST($column AS BLOB))"

  /** The whole text of [column], whose [start] is at [i] in [c]. */
  private fun whole(db: SQLiteDatabase, c: Cursor, i: Int, table: String, column: String, key: String, value: String): String? {
    val first = c.getBlob(i) ?: return if (c.isNull(i + 1)) null else ""
    val size = c.getInt(i + 1)
    if (first.size >= size) return String(first)
    val bytes = first.copyOf(size)
    var at = first.size
    while (at < size) {
      val piece = db.rawQuery("SELECT substr(CAST($column AS BLOB), ${at + 1}, $PIECE) FROM $table WHERE $key = ?", arrayOf(value))
        .use { p -> if (p.moveToNext()) p.getBlob(0) else null }
      check(piece != null && piece.isNotEmpty()) { "$table.$column: read $at of $size bytes" }
      piece.copyInto(bytes, at)
      at += piece.size
    }
    return String(bytes)
  }

  private fun read(db: SQLiteDatabase, c: Cursor): Annotation {
    val id = c.getString(c.getColumnIndexOrThrow("id"))
    val s = { name: String ->
      val k = LONG.indexOf(name)
      (if (k < 0) c.getString(c.getColumnIndexOrThrow(name)) else whole(db, c, c.columnCount - 2 * (LONG.size - k), "annotations", name, "id", id)) ?: ""
    }
    val ink = s("ink").takeIf { it.isNotEmpty() }?.let { JSONObject(it) }
    return Annotation(
      id = s("id"), doc = s("doc"), page = c.getInt(c.getColumnIndexOrThrow("page")), kind = s("kind"),
      color = c.getInt(c.getColumnIndexOrThrow("color")),
      rects = parseRects(s("rects")), text = s("text"), note = s("note"),
      strokes = ink?.optJSONArray("strokes")?.let(::parseStrokes) ?: emptyList(),
      inkWidth = ink?.optDouble("width", 0.004)?.toFloat() ?: 0.004f,
      x = c.getFloat(c.getColumnIndexOrThrow("x")), y = c.getFloat(c.getColumnIndexOrThrow("y")),
      createdAt = c.getLong(c.getColumnIndexOrThrow("created")), updatedAt = c.getLong(c.getColumnIndexOrThrow("updated")),
      deleted = c.getInt(c.getColumnIndexOrThrow("deleted")) == 1,
    )
  }

  companion object {
    @Volatile private var instance: AnnotationStore? = null
    fun get(context: Context) = instance ?: synchronized(this) {
      instance ?: AnnotationStore(context.applicationContext).also { instance = it }
    }

    /** The columns that can be long. */
    private val LONG = listOf("rects", "text", "note", "ink")
    private val BYTES = LONG.joinToString("+", "(", ")") { "ifnull(length(CAST($it AS BLOB)), 0)" }
    /** Bytes read at once of each of them: all four are well under the 2 MB of a CursorWindow. */
    private const val PIECE = 256 * 1024

    const val YELLOW = 0xFFFFEB3B.toInt()

    private fun parseRects(json: String): List<RectF> {
      if (json.isEmpty()) return emptyList()
      val a = JSONArray(json)
      return (0 until a.length()).map { i ->
        val r = a.getJSONArray(i)
        RectF(r.getDouble(0).toFloat(), r.getDouble(1).toFloat(), r.getDouble(2).toFloat(), r.getDouble(3).toFloat())
      }
    }

    private fun parseStrokes(a: JSONArray) = (0 until a.length()).map { i ->
      val s = a.getJSONArray(i)
      FloatArray(s.length()) { k -> s.getDouble(k).toFloat() }
    }

    fun colorHex(argb: Int) = String.format("#%06X", argb and 0xFFFFFF)
    fun parseColor(s: String?, fallback: Int = YELLOW): Int = try {
      if (s.isNullOrEmpty()) fallback else android.graphics.Color.parseColor(s)
    } catch (_: IllegalArgumentException) {
      fallback
    }

    /**
     * The shape JS and the server see. Without `strokes`, handwriting comes
     * without its points (a signature keeps them): a list of thousands of
     * strokes is megabytes over the bridge, for a row that shows none.
     */
    fun toMap(a: Annotation, strokes: Boolean = true): Map<String, Any?> = mapOf(
      "id" to a.id, "doc" to a.doc, "page" to a.page, "kind" to a.kind, "color" to colorHex(a.color),
      "rects" to a.rects.map { listOf(it.left.toDouble(), it.top.toDouble(), it.right.toDouble(), it.bottom.toDouble()) },
      "text" to a.text, "note" to a.note,
      "ink" to if (a.kind == "ink") mapOf<String, Any>("width" to a.inkWidth.toDouble(), "strokes" to if (strokes || a.text == "signature") a.strokes.map { s -> s.map { it.toDouble() } } else emptyList()) else null,
      "x" to a.x.toDouble(), "y" to a.y.toDouble(),
      "createdAt" to a.createdAt.toDouble(), "updatedAt" to a.updatedAt.toDouble(), "deleted" to a.deleted,
    )

    fun toJson(a: Annotation) = JSONObject().apply {
      toMap(a).forEach { (k, v) ->
        put(k, when (v) {
          is List<*> -> JSONArray(v.map { if (it is List<*>) JSONArray(it) else it })
          is Map<*, *> -> JSONObject().put("width", v["width"]).put("strokes", JSONArray((v["strokes"] as List<*>).map { JSONArray(it as List<*>) }))
          else -> v ?: JSONObject.NULL
        })
      }
      put("createdAt", a.createdAt)
      put("updatedAt", a.updatedAt)
    }

    /** From JS (a Map) or from the server (JSON): the same fields. */
    fun fromMap(m: Map<String, Any?>, doc: String? = null): Annotation {
      val num = { k: String -> (m[k] as? Number)?.toFloat() ?: 0f }
      val rects = (m["rects"] as? List<*>)?.mapNotNull { r ->
        (r as? List<*>)?.mapNotNull { (it as? Number)?.toFloat() }?.takeIf { it.size == 4 }?.let { RectF(it[0], it[1], it[2], it[3]) }
      } ?: emptyList()
      val ink = m["ink"] as? Map<*, *>
      val strokes = (ink?.get("strokes") as? List<*>)?.map { s -> (s as List<*>).map { (it as Number).toFloat() }.toFloatArray() } ?: emptyList()
      return Annotation(
        id = m["id"] as? String ?: "", doc = doc ?: m["doc"] as String, page = (m["page"] as Number).toInt(),
        kind = m["kind"] as? String ?: "highlight", color = parseColor(m["color"] as? String),
        rects = rects, text = m["text"] as? String ?: "", note = m["note"] as? String ?: "",
        strokes = strokes, inkWidth = (ink?.get("width") as? Number)?.toFloat() ?: 0.004f,
        x = num("x"), y = num("y"),
        createdAt = (m["createdAt"] as? Number)?.toLong() ?: 0, updatedAt = (m["updatedAt"] as? Number)?.toLong() ?: 0,
        deleted = m["deleted"] == true,
      )
    }

    fun fromJson(o: JSONObject): Annotation = fromMap(jsonToMap(o))

    @Suppress("UNCHECKED_CAST")
    fun jsonToMap(o: JSONObject): Map<String, Any?> = o.keys().asSequence().associateWith { k -> unwrap(o.get(k)) }
    private fun unwrap(v: Any?): Any? = when (v) {
      is JSONObject -> jsonToMap(v)
      is JSONArray -> (0 until v.length()).map { unwrap(v.get(it)) }
      JSONObject.NULL -> null
      else -> v
    }

    fun progressToJson(p: Progress) = JSONObject()
      .put("doc", p.doc).put("page", p.page).put("pageCount", p.pageCount)
      .put("read", Base64.encodeToString(p.read.toByteArray(), Base64.NO_WRAP)).put("updatedAt", p.updatedAt)

    fun progressFromJson(o: JSONObject) = Progress(
      o.getString("doc"), o.getInt("page"), o.optInt("pageCount"),
      BitSet.valueOf(Base64.decode(o.optString("read", ""), Base64.DEFAULT)), o.getLong("updatedAt"),
    )
  }
}
