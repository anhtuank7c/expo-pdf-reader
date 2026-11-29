package expo.modules.pdfreader

import android.os.Handler
import android.os.Looper
import java.io.File
import java.io.RandomAccessFile
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Undo and redo, per document, for what the reader does: highlights, notes,
 * handwriting (stroke by stroke: each stroke is a new version of the page's
 * ink annotation), bookmarks, and signing.
 *
 * Annotations are never deleted outright (a deletion is a newer version
 * marked deleted), so undoing restores the version before, with a new
 * `updatedAt`: it syncs like any other change.
 *
 * Signing is a step on files: the signed copy is a draft until the app says
 * it was sent (`markSent`). Undoing a draft deletes it (overwritten first),
 * gives the handwriting written into it back, and tells the app to reopen the
 * file it was made from. Once sent, signing cannot be undone here: the other
 * side has the signed copy, and withdrawing consent is a matter for the
 * parties, not for a button. Signing again makes a new signature, with its
 * own time; a file step is never redone.
 *
 * The history lives as long as the app runs (like an editor's).
 */
class AnnotationHistory(private val store: AnnotationStore) {
  sealed class Step
  class Change(val before: AnnotationStore.Annotation?, val after: AnnotationStore.Annotation) : Step()
  class Group(val changes: List<Change>) : Step()
  class FileStep(
    val action: String,
    val input: String,
    val output: String,
    /** Annotations to put back when undone (the handwriting written into the file). */
    val restore: List<AnnotationStore.Annotation>,
    @Volatile var sent: Boolean = false,
  ) : Step()

  private class Stacks(val undo: ArrayDeque<Step> = ArrayDeque(), val redo: ArrayDeque<Step> = ArrayDeque())
  private val docs = HashMap<String, Stacks>()
  private val limit = 200
  private var grouping: MutableList<Change>? = null

  private val listeners = CopyOnWriteArrayList<(String) -> Unit>()
  private val main = Handler(Looper.getMainLooper())
  fun addListener(l: (String) -> Unit) = listeners.add(l)
  fun removeListener(l: (String) -> Unit) = listeners.remove(l)
  private fun changed(doc: String) = main.post { listeners.forEach { it(doc) } }

  private fun stacks(doc: String) = docs.getOrPut(doc) { Stacks() }

  private fun push(doc: String, step: Step) {
    val s = stacks(doc)
    s.undo.addLast(step)
    while (s.undo.size > limit) s.undo.removeFirst()
    s.redo.clear()
    changed(doc)
  }

  /** Called by the store for every change made on the phone. */
  @Synchronized
  fun record(before: AnnotationStore.Annotation?, after: AnnotationStore.Annotation) {
    val g = grouping
    if (g != null) g += Change(before, after) else push(after.doc, Change(before, after))
  }

  /** Several changes undone as one (deleting a list, for instance). */
  @Synchronized
  fun <T> group(doc: String, block: () -> T): T {
    val outer = grouping
    val mine = ArrayList<Change>()
    grouping = mine
    try {
      return block()
    } finally {
      grouping = outer
      if (mine.isNotEmpty()) {
        if (outer != null) outer += mine else push(doc, Group(mine))
      }
    }
  }

  @Synchronized
  fun pushFile(doc: String, step: FileStep) = push(doc, step)

  /** The signed copy at [path] was sent: its signing can no longer be undone. */
  @Synchronized
  fun markSent(path: String): Boolean {
    var found = store.markOriginSent(path)
    for ((doc, s) in docs) for (step in s.undo) if (step is FileStep && step.output == path) {
      step.sent = true
      found = true
      changed(doc)
    }
    return found
  }

  /**
   * The same as undoing the step that made [path], at any time later (the
   * history ends with the app; where a copy came from is kept). Returns the
   * file to go back to.
   */
  @Synchronized
  fun revertFile(path: String): String {
    val o = store.origin(path) ?: throw IllegalStateException("This file was not signed here")
    check(!o.optBoolean("sent")) { "The signed copy was sent: signing cannot be undone" }
    val input = File(o.getString("input"))
    check(input.exists()) { "The file it was made from is gone: ${input.name}" }
    wipe(File(path), input.length())
    store.originItems(o).forEach { restore(it) }
    store.forgetOrigin(path)
    for ((doc, s) in docs) if (s.undo.removeAll { it is FileStep && it.output == path }) changed(doc)
    return input.path
  }

  @Synchronized
  fun state(doc: String): Map<String, Any?> {
    val s = docs[doc]
    val u = s?.undo?.lastOrNull()
    val r = s?.redo?.lastOrNull()
    val canUndo = u != null && !(u is FileStep && u.sent)
    return mapOf(
      "doc" to doc,
      "canUndo" to canUndo,
      "canRedo" to (r != null),
      "undo" to u?.let(::describe),
      "redo" to r?.let(::describe),
    )
  }

  /** Undoes the last step. Returns what was undone (and a file to reopen), or null. */
  @Synchronized
  fun undo(doc: String): Map<String, Any?>? {
    val s = docs[doc] ?: return null
    val step = s.undo.lastOrNull() ?: return null
    if (step is FileStep && step.sent) throw IllegalStateException("The signed copy was sent: signing cannot be undone")
    // Its copy is all there is: not deleted.
    if (step is FileStep) check(File(step.input).exists()) { "The file it was made from is gone: ${File(step.input).name}" }
    s.undo.removeLast()
    val result = describe(step).toMutableMap()
    when (step) {
      is Change -> restore(step.before ?: step.after.copy(deleted = true))
      is Group -> step.changes.asReversed().forEach { restore(it.before ?: it.after.copy(deleted = true)) }
      is FileStep -> {
        wipe(File(step.output), File(step.input).length())
        step.restore.forEach { restore(it) }
        store.forgetOrigin(step.output)
        result["reopen"] = step.input
        result["removed"] = step.output
      }
    }
    if (step !is FileStep) s.redo.addLast(step)
    changed(doc)
    return result
  }

  @Synchronized
  fun redo(doc: String): Map<String, Any?>? {
    val s = docs[doc] ?: return null
    val step = s.redo.removeLastOrNull() ?: return null
    when (step) {
      is Change -> restore(step.after)
      is Group -> step.changes.forEach { restore(it.after) }
      is FileStep -> {}
    }
    s.undo.addLast(step)
    changed(doc)
    return describe(step)
  }

  /** Puts a version back, as a new change (it syncs), without recording it. */
  private fun restore(a: AnnotationStore.Annotation) {
    store.put(a, record = false)
  }

  private fun describe(step: Step): Map<String, Any?> = when (step) {
    is Change -> {
      val b = step.before
      val a = step.after
      val action = when {
        b == null || b.deleted && !a.deleted -> "add"
        a.deleted -> "delete"
        a.kind == "ink" && a.strokes.size > b.strokes.size -> "stroke"
        else -> "edit"
      }
      mapOf("action" to action, "kind" to a.kind, "page" to a.page, "id" to a.id)
    }
    is Group -> mapOf("action" to "group", "kind" to (step.changes.map { it.after.kind }.distinct().singleOrNull() ?: "mixed"), "count" to step.changes.size)
    is FileStep -> mapOf("action" to step.action, "kind" to "file", "file" to step.output, "sent" to step.sent)
  }

  /** Overwrites, then deletes: a signed draft should not linger in the free space of the app's files. */
  private fun wipe(f: File, from: Long) {
    if (!f.exists()) return
    try {
      RandomAccessFile(f, "rw").use { raf ->
        val zeros = ByteArray(65536)
        // The bytes before are the original's, which stays: hundreds of MB in a large file.
        val start = from.coerceIn(0, raf.length())
        var left = raf.length() - start
        raf.seek(start)
        while (left > 0) {
          val n = minOf(left, zeros.size.toLong()).toInt()
          raf.write(zeros, 0, n)
          left -= n
        }
        raf.fd.sync()
      }
    } catch (_: Exception) {
      // Deleting still matters.
    }
    f.delete()
  }
}
