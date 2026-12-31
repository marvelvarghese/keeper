package keeper.document

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.io.File
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The same documents and edits as native/keeper-doc/tests/parity.rs, from the side of the Android app. */
class ParityTest {
    private val fixtures = File(System.getProperty("fixtures"))
    private val documents = JsonParser.parseString(fixtures.resolve("documents.json").readText()).asJsonObject
    private val edits = JsonParser.parseString(fixtures.resolve("edits.json").readText()).asJsonObject["edits"].asJsonArray.map { it.asJsonObject }
    private val version = documents["schemaVersion"].asInt.toUInt()

    private fun open(name: String): PageDoc {
        val state = documents["documents"].asJsonArray.first { it.asJsonObject["name"].asString == name }.asJsonObject["state"].asString
        return PageDoc.open(Base64.getDecoder().decode(state), version)
    }

    private fun words(doc: PageDoc, id: String) = doc.blocks().first { it.id == id }.spans.joinToString("") { if (it.atom != null) "\uFFFC" else it.text }

    @Test
    fun `reads every block`() {
        val blocks = open("every").use { it.blocks() }
        assertTrue(blocks.size > 30)
        assertTrue(blocks.all { it.known })
        assertEquals("bullet-in", blocks.first { it.id == "bullet-in-in" }.parent)
        // Kotlin's own count of the characters is the one that `at` and `remove` are in.
        for (block in blocks) assertEquals(block.spans.sumOf { if (it.atom != null) 1 else it.text.length }, block.length.toInt(), block.id)
    }

    @Test
    fun `makes each edit as the website checked it`() {
        for (edit in edits.filter { it["after"] == null }) {
            val id = edit["block"].asString
            val name = edit["name"].asString
            open(edit["document"].asString).use { mine ->
                val sent = change(mine, edit)
                open(edit["document"].asString).use { checked ->
                    checked.apply(Base64.getDecoder().decode(edit["update"].asString))
                    assertEquals(checked.blocks(), mine.blocks(), name)
                    assertEquals(words(checked, id), words(mine, id), name)
                }
                open(edit["document"].asString).use { theirs ->
                    theirs.apply(sent)
                    assertEquals(mine.blocks(), theirs.blocks(), name)
                }
            }
        }
    }

    @Test
    fun `takes in the edits of whole blocks`() {
        for (edit in edits.filter { it["after"] != null }) {
            open(edit["document"].asString).use { doc ->
                doc.apply(Base64.getDecoder().decode(edit["update"].asString))
                val want = edit["after"].asJsonArray.map { it.asJsonArray }.map { Triple(it[0].asString, it[1].asString, it[2].asInt) }
                assertEquals(want, doc.blocks().map { Triple(it.id, it.kind, it.depth.toInt()) }, edit["name"].asString)
            }
        }
    }

    @Test
    fun `splits, joins, styles and undoes`() {
        open("every").use { doc ->
            val before = doc.blocks()
            val split = doc.split("todo", 4u, "new")
            assertEquals("new" to 0u, split.block to split.at)
            val joined = doc.joinBack("new").let { doc.joinBack("new") }
            assertEquals("todo" to 4u, joined.block to joined.at)
            doc.style("todo", 0u, 4u, "bold", "", true)
            assertEquals(listOf("bold"), doc.blocks().first { it.id == "todo" }.spans.first().marks.map { it.name })
            while (doc.canUndo()) doc.undo()
            assertEquals(before.map { it.id to it.kind }, doc.blocks().map { it.id to it.kind })
            assertEquals("Send the export", words(doc, "todo"))
        }
    }

    private fun change(doc: PageDoc, edit: JsonObject): ByteArray {
        val id = edit["block"].asString
        val replace = edit["replace"]?.asJsonObject ?: return doc.setChecked(id, edit["checked"].asBoolean)
        return doc.replace(id, replace["at"].asInt.toUInt(), replace["remove"].asInt.toUInt(), replace["text"].asString)
    }

    @Test
    fun `leaves what it does not know`() {
        open("future").use { doc ->
            val future = doc.blocks().first { it.id == "future" }
            assertFalse(future.known)
            assertEquals("hologram", future.kind)
            assertFailsWith<DocException.NotEditable> { doc.replace("future", 0u, 0u, "x") }
        }
        val state = open("every").use { it.state() }
        PageDoc.open(state, version + 1u).use { newer ->
            assertFalse(newer.writable())
            assertFailsWith<DocException.TooNew> { newer.replace("title", 0u, 0u, "x") }
        }
    }
}
