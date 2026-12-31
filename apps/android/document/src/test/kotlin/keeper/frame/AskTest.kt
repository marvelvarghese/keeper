package keeper.frame

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The iPhone runs the same ones (AskTests.swift). */
class AskTest {
    private val running = Talk("a", false, "", Going.Running)

    @Test
    fun anAnswerGrowsAsItArrives() {
        val asked = listOf(Talk("q", true, "When?", Going.Done), running.copy(looking = "Searching"))
        val first = asked.after(Live.More("a", "In ")).after(Live.More("a", "March"))
        assertEquals("In March", first[1].words)
        assertEquals(null, first[1].looking)
        // It looked again: what comes next is a paragraph of its own.
        val again = first.after(Live.Whole(first[1].copy(looking = "Reading", open = false))).after(Live.More("a", "Or April."))
        assertEquals("In March\n\nOr April.", again[1].words)
        val done = again.after(Live.Whole(Talk("a", false, "In March [1].", Going.Done)))
        assertEquals("In March [1].", done[1].words)
        assertEquals(done, done.after(Live.More("a", "late")))
        assertEquals(done, done.after(Live.Idle))
        assertEquals(3, done.after(Live.Whole(running.copy(id = "b"))).size)
    }

    @Test
    fun anAnswerIsReadInParagraphs() {
        val read = paragraphs("## The plan\nTwo lines\nof one.\n\n- First\n  goes on\n    - Inside\n2. Second\n> Said\n> so\n---\n```kotlin\nval a = 1\n\n**b**\n```\nEnd")
        assertEquals(listOf(Shape.Heading, Shape.Text, Shape.Bullet, Shape.Bullet, Shape.Number, Shape.Quote, Shape.Code, Shape.Text), read.map { it.shape })
        assertEquals(listOf("The plan", "Two lines of one.", "First goes on", "Inside", "Second", "Said so", "val a = 1\n\n**b**", "End"), read.map { para -> para.pieces.joinToString("") { it.text } })
        assertEquals(listOf(0, 0, 0, 2, 0, 0, 0, 0), read.map { it.depth })
        assertEquals("2", read[4].number)
        assertEquals(listOf("Who · When", "Ada · May"), paragraphs("| Who | When |\n|---|:-:|\n| Ada | May |").map { it.pieces.single().text })
        assertEquals(listOf("open"), paragraphs("```\nopen").map { it.pieces.single().text })
    }

    @Test
    fun wordsHaveTheirLook() {
        assertEquals(listOf(Piece("It is "), Piece("due", bold = true), Piece(" "), Piece("soon", italic = true), Piece(": "), Piece("x*y", code = true)), pieces("It is **due** *soon*: `x*y`"))
        assertEquals(listOf(Piece("both", bold = true, italic = true)), pieces("***both***"))
        // Marks that are only letters.
        for (plain in listOf("2 * 3 * 4", "snake_case_name", "a ** b", "half `open", "5*", "**")) assertEquals(listOf(Piece(plain)), pieces(plain), plain)
        assertEquals(listOf(Piece("[2] *no*")), pieces("""\[2\] \*no\*"""))
    }

    @Test
    fun whatItCitesIsANumber() {
        assertEquals(listOf(Piece("In March "), Piece("4", source = true), Piece(". Agreed "), Piece("7", source = true), Piece("9", source = true)), pieces("In March [4]. Agreed [7@12:40, 9]"))
        assertEquals("Weekly, 12:40", Found(7, "p", "Weekly", true, 760_000).label())
        assertEquals("Untitled meeting", Found(1, "p", " ", true).label())
        assertEquals("Untitled", Found(1, "p", "").label())
    }

    @Test
    fun nothingLeadsAnywhere() {
        assertEquals(listOf(Piece("See the site now")), pieces("See [the site](https://example.com/a?b=c) now"))
        assertEquals(listOf(Piece("a cat")), pieces("![a cat](https://example.com/x.png \"t\")"))
    }

    @Test
    fun whatWentWrongIsSaid() {
        assertTrue(notTaken("chat_busy")!!.contains("still"))
        assertEquals(null, notTaken("other"))
        assertTrue(endedEarly(null).endsWith("Ask again."))
    }
}
