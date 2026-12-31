package keeper.frame

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The iPhone runs the same ones (RecordTests.swift). */
class RecordTest {
    @Test
    fun `the clock counts past an hour`() {
        assertEquals(listOf("0:00", "0:09", "4:07", "59:59", "1:00:00", "1:02:03"), listOf(0L, 9, 247, 3599, 3600, 3723).map(::clock))
    }

    @Test
    fun `a rule stops, asks or warns`() {
        assertNull(Verdict("r", "block", null, "1").words().go)
        assertEquals("Not with clients.", Verdict("r", "block", "Not with clients.", "1").words().text)
        assertEquals("Confirm and record", Verdict("r", "confirm", null, "1").words().go)
        assertEquals("Record", Verdict("r", "warn", null, "1").words().go)
        // One from a newer server is taken as the strictest.
        assertNull(Verdict("r", "later", null, "1").words().go)
    }

    @Test
    fun `what the server refuses ends it`() {
        assertTrue(recordingEnded("recording_stopped", null)!!.startsWith("Someone in the meeting"))
        assertEquals("Not with clients. What hadn't been sent wasn't kept.", recordingEnded("recording_blocked", "Not with clients."))
        assertNull(recordingEnded("conflict", null))
    }

    @Test
    fun `the others are told, with a way to stop it`() {
        val link = "https://example.com/r/1"
        assertTrue(noticeText(null, " ", link).endsWith("See or stop it: $link"))
        assertTrue(noticeText(null, null, null).endsWith("then deleted."))
        assertEquals("We record. $link", noticeText("We record.", "Mine", link))
        assertEquals("Look at $link please", noticeText(null, "Look at {link} please", link))
        assertEquals("Look at  please", noticeText(null, "Look at {link} please", null))
    }
}
