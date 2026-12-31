package keeper.frame

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** The same as CommentsTests.swift. */
class CommentsTest {
    private val ada = Person("usr_" + "a".repeat(32), "Ada Example")
    private val short = Person("usr_" + "b".repeat(32), "Ada")
    private val page = "pg_" + "c".repeat(32)

    private fun on(id: String, block: String) = Discussion(id, block, false, listOf(Comment(id, ada.id, "", Instant.EPOCH)))

    @Test
    fun theyStandAsTheirBlocksDo() {
        val all = listOf(on("1", "gone"), on("2", "b"), on("3", "a"), on("4", "b"), on("5", "away"))
        assertEquals("3 2 4 1 5", all.inOrder(listOf("a", "b")).joinToString(" ") { it.id })
    }

    @Test
    fun namesAreReadInThem() {
        val body = "@[${ada.id}] look at @[$page], not @[usr_1] or @[usr_${"d".repeat(32)}]"
        assertEquals("@Ada Example look at Plan, not @[usr_1] or @someone", spoken(body, listOf(ada), mapOf(page to "Plan")))
        assertEquals("a page", spoken("@[$page]", emptyList(), emptyMap()))
    }

    @Test
    fun aNameBeingTypedIsOffered() {
        assertEquals("", naming("Ask @"))
        assertEquals("exa", naming("@exa"))
        assertNull(naming("ada@example"))
        assertNull(naming("@ada and"))
        assertEquals(listOf(ada), listOf(ada, short).fitting("EXA"))
        assertEquals(listOf(ada, short), listOf(ada, short).fitting("ad"))
        assertEquals("Ask @Ada Example ", named("Ask @ex", ada))
    }

    @Test
    fun aPickedNameIsSentAsAnId() {
        assertEquals("@[${ada.id}] and @[${short.id}], not @Grace", addressed(" @Ada Example and @Ada, not @Grace ", listOf(short, ada, ada)))
        // One that was typed and not picked is only words.
        assertEquals("@Ada", addressed("@Ada", emptyList()))
    }
}
