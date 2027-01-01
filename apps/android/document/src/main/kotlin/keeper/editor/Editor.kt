package keeper.editor

import keeper.document.Block
import keeper.document.DocException
import keeper.document.Edit
import keeper.document.PageDoc
import java.util.UUID

/** A thing in a line that is not text (a mention, a page's link) is one of these in what the text field holds. */
const val ATOM = '\uFFFC'

/** Where the caret is asked to be. `turn` makes the same place twice two askings. */
data class Caret(val block: String, val at: Int, val turn: Int)

val Block.words: String get() = spans.joinToString("") { if (it.atom != null) ATOM.toString() else it.text }

/**
 * One page being written in (keeper-phones KZ-7). It turns what a text field
 * says into edits of the document, and keeps the blocks to draw. No Android in
 * it, so its tests run anywhere. The iPhone's is `Editor.swift`: keep the two
 * alike.
 */
class Editor(private val doc: PageDoc, private val newId: () -> String = { UUID.randomUUID().toString() }) {
    var blocks: List<Block> = doc.blocks()
        private set
    var caret: Caret? = null
        private set
    val writable: Boolean = doc.writable()
    /** How many changes were made here: more than were sent, and there is something to send. A state vector does not tell: taking words out leaves it as it is. */
    var edits = 0
        private set
    /** Told after each change, whoever made it. */
    var onChange: () -> Unit = {}

    private fun block(id: String) = blocks.firstOrNull { it.id == id }

    /** The field of block `id` now holds `text`, with the caret at `at`. */
    fun typed(id: String, text: String, at: Int) {
        val block = block(id) ?: return
        val was = block.words
        if (was == text) return
        val (from, until, words) = difference(was, text, at)
        val clean = words.filter { it != ATOM }
        if (block.kind != "codeBlock" && '\n' in clean) return lines(id, from, until - from, clean)
        run {
            doc.replace(id, from.toUInt(), (until - from).toUInt(), clean)
            null
        }
        shortcut(id)
    }

    /** Return, or several lines pasted. */
    private fun lines(id: String, at: Int, remove: Int, text: String) = run {
        val parts = text.split('\n')
        doc.replace(id, at.toUInt(), remove.toUInt(), parts.first())
        var block = id
        var place = at + parts.first().length
        for (part in parts.drop(1)) {
            val made = doc.split(block, place.toUInt(), newId())
            block = made.block
            place = made.at.toInt()
            if (part.isNotEmpty()) {
                doc.replace(block, place.toUInt(), 0u, part)
                place += part.length
            }
        }
        block to place
    }

    /** Puts a note in a page that is still empty, a line to a block: what starts with "- " and the like becomes that. */
    fun write(text: String) {
        var id = blocks.firstOrNull()?.id ?: return
        for ((index, line) in text.lines().map { it.trim() }.filter { it.isNotEmpty() }.withIndex()) {
            run {
                if (index > 0) {
                    id = doc.insertAfter(id, "paragraph", 0u, newId()).block
                }
                doc.replace(id, 0u, 0u, line.filter { it != ATOM })
                null
            }
            shortcut(id)
        }
    }

    /** "# " at the start of a line and the like: the block becomes what they stand for. */
    private fun shortcut(id: String) {
        val block = block(id) ?: return
        if (block.kind != "paragraph") return
        val (typed, kind) = SHORTCUTS.firstOrNull { block.words.startsWith(it.first) } ?: return
        run {
            doc.replace(id, 0u, typed.length.toUInt(), "")
            doc.turnInto(id, kind.first, kind.second.toUInt())
            id to 0
        }
    }

    /** Backspace with the caret before the first letter. */
    fun backspaceAtStart(id: String) = place { doc.joinBack(id) }

    fun turnInto(id: String, kind: String, level: Int = 0, at: Int = 0) = run {
        doc.turnInto(id, kind, level.toUInt())
        id to at
    }

    fun insertAfter(id: String, kind: String = "paragraph", level: Int = 0) = place { doc.insertAfter(id, kind, level.toUInt(), newId()) }

    fun remove(id: String) = place { doc.remove(id) }

    fun check(id: String, checked: Boolean) = run {
        doc.setChecked(id, checked)
        null
    }

    /** Puts a style on, or takes it off when all of it has it. */
    fun toggle(id: String, from: Int, until: Int, style: String) {
        if (from >= until) return
        run {
            doc.style(id, from.toUInt(), (until - from).toUInt(), style, "", !hasAll(id, from, until, style))
            null
        }
    }

    fun hasAll(id: String, from: Int, until: Int, style: String): Boolean {
        var start = 0
        var any = false
        for (span in block(id)?.spans.orEmpty()) {
            val end = start + if (span.atom != null) 1 else span.text.length
            if (span.atom == null && start < until && end > from) {
                if (span.marks.none { it.name == style }) return false
                any = true
            }
            start = end
        }
        return any
    }

    val canUndo: Boolean get() = doc.canUndo()
    val canRedo: Boolean get() = doc.canRedo()

    fun undo() = run {
        doc.undo()
        null
    }

    fun redo() = run {
        doc.redo()
        null
    }

    /** What others wrote, from the server. */
    fun takeIn(update: ByteArray) {
        try {
            doc.apply(update)
        } catch (_: DocException) {
            return
        }
        blocks = doc.blocks()
        onChange()
    }

    fun stateVector(): ByteArray = doc.stateVector()
    fun changesSince(stateVector: ByteArray): ByteArray = doc.changesSince(stateVector)

    private fun place(edit: () -> Edit) = run { edit().let { it.block to it.at.toInt() } }

    /** Does an edit; one that this page does not allow changes nothing. Then the blocks are read again. */
    private fun run(edit: () -> Pair<String, Int>?) {
        val to = try {
            edit().also { edits++ }
        } catch (_: DocException) {
            null
        }
        blocks = doc.blocks()
        if (to != null) caret = Caret(to.first, to.second, (caret?.turn ?: 0) + 1)
        onChange()
    }

    companion object {
        private val SHORTCUTS = listOf(
            "# " to ("heading" to 1),
            "## " to ("heading" to 2),
            "### " to ("heading" to 3),
            "- " to ("bulletListItem" to 0),
            "* " to ("bulletListItem" to 0),
            "1. " to ("numberedListItem" to 0),
            "[] " to ("checkListItem" to 0),
            "[ ] " to ("checkListItem" to 0),
            "> " to ("quote" to 0),
            "``` " to ("codeBlock" to 0),
        )

        /**
         * What was changed between `was` and `now`: `from..until` of the first
         * became `words`. The same letters can often be told apart in more than
         * one way ("aa" to "aaa"); the caret, which stands behind what was
         * typed, says which.
         */
        fun difference(was: String, now: String, caret: Int): Triple<Int, Int, String> {
            var after = 0
            val most = minOf(was.length, now.length, (now.length - caret).coerceAtLeast(0))
            while (after < most && was[was.length - 1 - after] == now[now.length - 1 - after]) after++
            var before = 0
            while (before < minOf(was.length, now.length) - after && was[before] == now[before]) before++
            // An emoji is two units: never half of one.
            if (before > 0 && was[before - 1].isHighSurrogate()) before--
            if (after > 0 && was[was.length - after].isLowSurrogate()) after--
            return Triple(before, was.length - after, now.substring(before, now.length - after))
        }
    }
}
