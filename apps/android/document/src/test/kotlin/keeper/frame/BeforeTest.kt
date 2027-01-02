package keeper.frame

import java.time.Instant
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BeforeTest {
    private val zone = ZoneId.of("Asia/Kolkata")
    private val now = Instant.parse("2027-01-01T04:30:00Z") // Friday, 10:00 in Kochi

    private fun coming(key: String, from: String, minutes: Long = 30, others: List<String> = listOf("Vijay Example"), aside: Boolean = false) =
        Instant.parse(from).let { Coming(key, "With $key", it, it.plusSeconds(minutes * 60), others, aside) }

    @Test
    fun `looks at today and three days more, in the reader's own time`() {
        assertEquals(Instant.parse("2026-12-31T18:30:00Z") to Instant.parse("2027-01-04T18:30:00Z"), comingWindow(now, zone))
    }

    @Test
    fun `the next meeting has someone else in it and is not over`() {
        val all = listOf(
            coming("monday", "2027-01-04T05:00:00Z"),
            coming("over", "2027-01-01T03:30:00Z"),
            coming("alone", "2027-01-01T05:00:00Z", others = emptyList()),
            coming("declined", "2027-01-01T06:00:00Z", aside = true),
            coming("later", "2027-01-01T09:00:00Z"),
        )
        assertEquals("later", nextMeeting(all, now)?.key)
        // One that has begun is still the one the person is in.
        assertEquals("now", nextMeeting(all + coming("now", "2027-01-01T04:15:00Z"), now)?.key)
        assertNull(nextMeeting(all.drop(1).take(3), now))
    }

    @Test
    fun `says when, and with whom`() {
        assertEquals("Today, 14:30", comingWhen(Instant.parse("2027-01-01T09:00:00Z"), now, zone))
        assertEquals("Tomorrow, 00:15", comingWhen(Instant.parse("2027-01-01T18:45:00Z"), now, zone))
        assertEquals("Monday, 10:30", comingWhen(Instant.parse("2027-01-04T05:00:00Z"), now, zone))
        assertEquals("", othersWords(emptyList()))
        assertEquals("Vijay", othersWords(listOf("Vijay Example")))
        assertEquals("Vijay, Asha and sam", othersWords(listOf("Vijay Example", "Asha", "sam@example.com")))
        assertEquals("Vijay, Asha and 2 more", othersWords(listOf("Vijay", "Asha", "Sam", "Tomás")))
    }

    @Test
    fun `a meeting stops being to come a day after its invite, or three after it was made`() {
        val made = Instant.parse("2026-12-20T05:00:00Z")
        assertTrue(mayStillBe(Instant.parse("2026-12-31T06:00:00Z"), made, now))
        assertFalse(mayStillBe(Instant.parse("2026-12-31T04:00:00Z"), made, now))
        assertTrue(mayStillBe(null, Instant.parse("2026-12-29T06:00:00Z"), now))
        assertFalse(mayStillBe(null, made, now))
    }

    @Test
    fun `a title that names nothing is no title`() {
        for (one in listOf("", "  ", "Untitled", "New meeting", "meeting", "New page")) assertFalse(namedByHand(one), one)
        for (one in listOf("Vijay", "Meeting with Vijay", "വിജയ്")) assertTrue(namedByHand(one), one)
    }

    private val brief = Brief(
        people = listOf(Brief.Invited("Vijay Example", "vijay@example.com", "pg_v", "Acme"), Brief.Invited(null, "sam@example.com", null, null)),
        promised = listOf(Brief.Said("Send the price list", "pg_last", "Call with Vijay", "2026-12-22T05:00:00.000Z"), Brief.Said("Ask Asha", "pg_old", "Kick-off", "2025-12-02T05:00:00Z")),
        questions = listOf(Brief.Said("Who signs?", "pg_last", "Call with Vijay", "2026-12-22T05:00:00.000Z")),
        unfinished = listOf(Brief.Draft("pg_offer", "", "2 boxes to tick")),
        lastTime = Brief.Last("pg_last", "Call with Vijay", "2026-12-22T05:00:00.000Z", listOf("Start in March")),
        tasks = listOf(Brief.Owed("row_1", "Draft the contract", "2027-01-05")),
        points = listOf(Brief.Point("Prefers mornings", "pg_note", "About Vijay")),
    )

    @Test
    fun `its page says all of it, in the website's order`() {
        val groups = brief.whole(now, zone)
        assertEquals(listOf("With", "Yours to do", "Left open", "Unfinished", "Last time", "Tasks", "In your notes"), groups.map { it.label })
        assertEquals(listOf(BriefRow("Vijay Example", "Acme", "pg_v", "Vijay Example"), BriefRow("sam@example.com", null, null, "sam@example.com")), groups[0].rows)
        // From last time without a day; from before that with one.
        assertEquals(listOf(null, "2 Dec 2025"), groups[1].rows.map { it.more })
        assertEquals(BriefRow("Untitled", "2 boxes to tick", "pg_offer", "Untitled"), groups[3].rows.single())
        assertEquals(listOf(BriefRow("Call with Vijay", "22 Dec 2026", "pg_last", "Call with Vijay"), BriefRow("Start in March", null, "pg_last", "Call with Vijay")), groups[4].rows)
        assertEquals("Due 5 Jan", groups[5].rows.single().more)
        assertEquals(emptyList(), Brief().whole(now, zone))
    }

    @Test
    fun `Home has the first of each that was left open, and says how many there are`() {
        val first = firstOfEach(brief.open(now, zone))
        assertEquals(listOf("Yours to do, 1 of 2", "Left open", "Unfinished", "Tasks"), first.map { it.label })
        assertEquals("Send the price list", first[0].rows.single().text)
        // Who is coming, and when they last met, is nothing left open.
        assertEquals(emptyList(), Brief(people = brief.people, lastTime = brief.lastTime).open(now, zone))
    }
}
