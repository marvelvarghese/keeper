package keeper.frame

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class FrameTest {
    @Test
    fun `the page follows the finger, and goes on when it is flung`() {
        assertEquals(321.75f, menuWidth(390f))
        assertEquals(360f, menuWidth(800f))
        assertEquals(0f, pulledTo(-20f, 320f))
        assertEquals(100f, pulledTo(100f, 320f))
        assertEquals(330f, pulledTo(360f, 320f))
        assertTrue(opensAt(20f, 900f, 320f))
        assertFalse(opensAt(300f, -900f, 320f))
        assertTrue(opensAt(170f, 10f, 320f))
        assertFalse(opensAt(150f, 10f, 320f))
    }

    @Test
    fun `the thumb finds a name, past the ends too`() {
        assertEquals(listOf(Place.Home, Place.Meetings, Place.Ask, Place.Ask), listOf(-10f, 150f, 299f, 500f).map { placeUnder(it, 300f) })
    }

    @Test
    fun `a row slides to the left only`() {
        assertEquals(0f, rowAt(0f, 40f))
        assertEquals(-100f, rowAt(0f, -100f))
        assertEquals(-158f, rowAt(0f, -188f))
        assertTrue(rowStaysOpen(-80f, 0f))
        assertFalse(rowStaysOpen(-140f, 600f))
    }

    @Test
    fun `rows go under their day, in the reader's own time`() {
        val zone = ZoneId.of("Asia/Kolkata")
        val rows = listOf("2026-12-30T19:00:00Z", "2026-12-30T18:00:00Z", "2026-12-26T10:00:00Z", "2026-11-02T10:00:00Z").map(Instant::parse)
        val groups = byDay(rows, LocalDate.of(2026, 12, 31), zone) { it }
        assertEquals(listOf("Today", "Yesterday", "The last 7 days", "Earlier"), groups.map { it.first })
    }

    @Test
    fun `greets by the first name, or by the email`() {
        assertEquals("Good morning, Ada", greeting(9, "Ada Example", "a@example.com"))
        assertEquals("Good evening, ada", greeting(2, " ", "ada+notes@example.com"))
        assertEquals("Good afternoon", greeting(13, null, null))
    }

    @Test
    fun `a note becomes a page`() {
        assertEquals("Call the printer" to "Ask about paper", noteOf("Call the printer\nAsk about paper\n"))
        assertEquals("Milk" to "", noteOf("  Milk "))
        val long = "word ".repeat(40).trim()
        val (title, rest) = noteOf(long)
        assertTrue(title.length <= 80 && !title.endsWith("wor"))
        assertEquals(long, rest)
    }

    @Test
    fun `says how long ago`() {
        val now = Instant.parse("2026-12-31T12:00:00Z")
        val zone = ZoneId.of("UTC")
        assertEquals(listOf("Just now", "5 min ago", "3 h ago", "Yesterday", "4 days ago"), listOf(20L, 300, 3 * 3600, 30 * 3600, 4 * 86400 + 10).map { ago(now.minusSeconds(it), now, zone) })
        assertEquals("Oct 2, 2026", ago(Instant.parse("2026-10-02T12:00:00Z"), now, zone))
    }
}
