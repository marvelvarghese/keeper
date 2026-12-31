package ai.sourceplane.keeper

import keeper.frame.Found
import keeper.frame.Going
import keeper.frame.Live
import keeper.frame.Talk
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the server says about a chat, as the app reads it. The iPhone reads the same words in AskTests.swift. */
class AskJsonTest {
    private fun read(text: String) = liveOf(JSONObject(text))

    @Test
    fun whatTheServerSaysIsRead() {
        val running = read("""{"type":"message","message":{"id":"msg_1","seq":2,"role":"assistant","status":"running","error":null,"tokens":0,"createdAt":"2026-12-31T10:00:00.000Z","parts":[{"type":"text","text":"One"},{"type":"tool","id":"t","name":"search_pages","label":"Looking for plans","status":"running"}]}}""")
        assertEquals(Live.Whole(Talk("msg_1", false, "One", Going.Running, looking = "Looking for plans", open = false)), running)
        val done = read("""{"type":"message","message":{"id":"msg_1","seq":2,"role":"assistant","status":"done","error":null,"tokens":9,"createdAt":"2026-12-31T10:00:00.000Z","parts":[{"type":"text","text":"One [1]"},{"type":"source","n":1,"kind":"meeting","pageId":"pg_1","title":"Weekly","meetingId":"mtg_1","ms":61000},{"type":"proposal","id":"p","state":"open","change":{"kind":"append"}}]}}""") as Live.Whole
        assertEquals(listOf(Found(1, "pg_1", "Weekly", true, 61_000)), done.talk.found)
        assertTrue(done.talk.proposes)
        assertEquals(Live.More("msg_1", " two"), read("""{"type":"text","messageId":"msg_1","text":" two"}"""))
        assertEquals(Live.Idle, read("""{"type":"idle"}"""))
        assertNull(read("""{"type":"later"}"""))
    }
}
