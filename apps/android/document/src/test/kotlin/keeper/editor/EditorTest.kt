package keeper.editor

import com.google.gson.JsonParser
import keeper.document.PageDoc
import java.io.File
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class EditorTest {
    private var made = 0
    private fun open(): Editor {
        val all = JsonParser.parseString(File(System.getProperty("fixtures")).resolve("documents.json").readText()).asJsonObject
        val every = all["documents"].asJsonArray[0].asJsonObject["state"].asString
        return Editor(PageDoc.open(Base64.getDecoder().decode(every), all["schemaVersion"].asInt.toUInt())) { "new-${++made}" }
    }

    private fun Editor.words(id: String) = blocks.first { it.id == id }.words
    private fun Editor.kind(id: String) = blocks.first { it.id == id }.kind

    /** Types into a block as a keyboard does: a letter at a time, the caret behind each. */
    private fun Editor.type(id: String, at: Int, text: String) {
        var block = id
        var place = at
        for (letter in text) {
            val now = words(block)
            val turn = caret?.turn
            typed(block, now.substring(0, place) + letter + now.substring(place), place + 1)
            // Return and a shortcut put the caret somewhere; any other letter leaves it behind itself.
            val asked = caret
            if (asked != null && asked.turn != turn) {
                block = asked.block
                place = asked.at
            } else place++
        }
    }

    @Test
    fun `finds what was typed`() {
        assertEquals(Triple(1, 1, "a"), Editor.difference("aa", "aaa", 2))
        assertEquals(Triple(2, 2, "a"), Editor.difference("aa", "aaa", 3))
        assertEquals(Triple(1, 5, "i"), Editor.difference("Hello", "Hi", 2))
        assertEquals(Triple(2, 3, ""), Editor.difference("abc", "ab", 2))
        // One emoji for another that begins with the same unit.
        assertEquals(Triple(1, 3, "\uD83D\uDE01"), Editor.difference("a\uD83D\uDE00", "a\uD83D\uDE01", 3))
    }

    @Test
    fun `writes a page as a person does`() {
        val editor = open()
        editor.type("empty", 0, "# Plan\nWe start.\n- one\ntwo\n\nDone")
        val from = editor.blocks.indexOfFirst { it.id == "empty" }
        assertEquals(
            listOf("heading" to "Plan", "paragraph" to "We start.", "bulletListItem" to "one", "bulletListItem" to "two", "paragraph" to "Done", "heading" to "What they do first"),
            editor.blocks.subList(from, from + 6).map { it.kind to it.words },
        )
    }

    @Test
    fun `pastes several lines at once`() {
        val editor = open()
        editor.typed("last", "The one\ntwo\nthree end", 17)
        val from = editor.blocks.indexOfFirst { it.id == "last" }
        assertEquals(listOf("The one", "two", "three end"), editor.blocks.drop(from).map { it.words })
        assertEquals(5, editor.caret?.at)
    }

    @Test
    fun `keeps a mention when the words beside it change`() {
        val editor = open()
        val was = editor.words("atoms")
        editor.typed("atoms", was.replace("Ask ", "Ask dear "), 9)
        assertEquals(was.count { it == ATOM }, editor.words("atoms").count { it == ATOM })
        // A keyboard that hands back a made-up one makes none.
        editor.typed("last", "The end$ATOM", 8)
        assertEquals("The end", editor.words("last"))
    }

    @Test
    fun `backspace at the start, styles and undo`() {
        val editor = open()
        editor.backspaceAtStart("h2")
        assertEquals("paragraph", editor.kind("h2"))
        editor.toggle("title", 0, 4, "bold")
        assertTrue(editor.hasAll("title", 0, 4, "bold"))
        assertFalse(editor.hasAll("title", 0, 5, "bold"))
        editor.toggle("title", 0, 4, "bold")
        assertFalse(editor.hasAll("title", 0, 4, "bold"))
        while (editor.canUndo) editor.undo()
        assertEquals("heading", editor.kind("h2"))
        // Not allowed: nothing happens.
        editor.backspaceAtStart("title")
        editor.backspaceAtStart("title")
        assertEquals("Onboarding, third version", editor.words("title"))
    }

    @Test
    fun `words taken out are something to send`() {
        val editor = open()
        val server = open()
        val sent = editor.stateVector()
        editor.typed("last", "The", 3)
        assertEquals(1, editor.edits)
        server.takeIn(editor.changesSince(sent))
        assertEquals("The", server.words("last"))
        assertEquals(0, server.edits)
    }

    @Test
    fun `code keeps its new lines`() {
        val editor = open()
        editor.typed("code", "const a = 1;\n\nconst b = 2;", 13)
        assertEquals("const a = 1;\n\nconst b = 2;", editor.words("code"))
    }
}
