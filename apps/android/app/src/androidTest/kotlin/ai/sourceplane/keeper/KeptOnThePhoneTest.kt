package ai.sourceplane.keeper

import android.content.Context
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Base64
import keeper.document.Chunk
import keeper.document.PageDoc
import keeper.document.seed
import keeper.editor.Editor
import keeper.editor.words
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/** A server that knows as much of Keeper as these tests need: pages, with their real documents. */
private class Pretend(private val port: Int = 0) {
    val pages = java.util.Collections.synchronizedMap(linkedMapOf<String, String>())
    val docs = java.util.concurrent.ConcurrentHashMap<String, PageDoc>()
    val stars: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()
    /** Pages that this person may not write in any more. */
    val shut: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()
    @Volatile var knows = true
    /** The meetings were ended on the website. */
    @Volatile var over = false
    /** What came of recordings, in the order it came. */
    val heard: MutableList<String> = java.util.Collections.synchronizedList(mutableListOf())
    /** So many saves come while others write: they are asked for again. */
    val busy = java.util.concurrent.atomic.AtomicInteger()
    private var socket: ServerSocket? = null
    var at = port
        private set

    fun start() {
        val socket = ServerSocket(at, 50, InetAddress.getByName("127.0.0.1")).also { this.socket = it }
        at = socket.localPort
        thread(isDaemon = true) {
            while (true) {
                val one = try { socket.accept() } catch (_: java.io.IOException) { break }
                thread(isDaemon = true) {
                    one.use {
                        val from = it.getInputStream().buffered()
                        val asked = line(from).split(' ')
                        if (asked.size < 3) return@use
                        val (method, path) = asked
                        var length = 0
                        while (true) {
                            val header = line(from)
                            if (header.isEmpty()) break
                            if (header.startsWith("content-length:", ignoreCase = true)) length = header.substringAfter(':').trim().toInt()
                        }
                        val body = ByteArray(length).also { bytes -> java.io.DataInputStream(from).readFully(bytes) }
                        val (status, said) = answer(method, path.substringBefore('?'), runCatching { JSONObject(String(body)) }.getOrDefault(JSONObject()))
                        val bytes = said.toString().toByteArray()
                        it.getOutputStream().write("HTTP/1.1 $status X\r\ncontent-type: application/json\r\ncontent-length: ${bytes.size}\r\nconnection: close\r\n\r\n".toByteArray() + bytes)
                    }
                }
            }
        }
    }

    fun stop() {
        socket?.close()
    }

    private fun line(from: InputStream): String {
        val line = StringBuilder()
        while (true) when (val letter = from.read()) {
            -1, 10 -> return line.toString()
            13 -> Unit
            else -> line.append(letter.toChar())
        }
    }

    fun words(page: String) = docs[page]!!.blocks().map { it.words }
    private fun page(id: String) = JSONObject().put("id", id).put("title", pages[id]).put("updatedAt", "2027-01-01T00:00:00Z").put("kind", "page")
    private fun ok(name: String, value: Any) = 200 to JSONObject().put("data", JSONObject().put(name, value))
    private fun no(status: Int, code: String) = status to JSONObject().put("error", JSONObject().put("code", code).put("message", "No."))

    private fun answer(method: String, path: String, body: JSONObject): Pair<Int, JSONObject> {
        if (path == "/v1/auth/login/start") return ok("challengeId", "c")
        if (path == "/v1/auth/login/complete") return ok("token", "t")
        if (!knows) return no(401, "unauthenticated")
        if (path == "/v1/auth/session") return ok("user", JSONObject().put("id", "usr_1").put("displayName", "Ada Example"))
        if (path == "/v1/organizations") return ok("organizations", JSONArray().put(JSONObject().put("id", "org_1").put("name", "Example").put("slug", "example")))
        val parts = path.removePrefix("/v1/organizations/org_1/").split('/')
        val id = parts.getOrNull(1).orEmpty()
        return when {
            parts == listOf("pages") && method == "GET" -> ok("pages", JSONArray(pages.keys.toList().map(::page)))
            parts == listOf("pages") -> body.getString("id").let { made ->
                if (made !in pages) {
                    pages[made] = body.getString("title")
                    docs[made] = PageDoc.open(seed(made)!!, 9u)
                }
                ok("page", page(made))
            }
            parts == listOf("favorites") -> ok("favorites", JSONArray(stars.map { JSONObject().put("page", page(it)) }))
            parts[0] == "favorites" -> ok("favorite", JSONObject()).also { if (method == "PUT") stars += id else stars -= id }
            parts.size == 3 && parts[2] == "doc" && id !in pages -> no(404, "not_found")
            parts.size == 3 && parts[2] == "doc" && method == "GET" -> 200 to JSONObject().put("data", JSONObject().put("state", Base64.getEncoder().encodeToString(docs[id]!!.state())).put("schemaVersion", 9))
            parts.size == 3 && parts[2] == "doc" -> {
                if (id in shut) return no(403, "forbidden")
                if (busy.getAndUpdate { maxOf(0, it - 1) } > 0) return no(409, "conflict")
                val doc = docs[id]!!
                doc.apply(Base64.getDecoder().decode(body.getString("update")))
                ok("update", Base64.getEncoder().encodeToString(doc.changesSince(Base64.getDecoder().decode(body.getString("stateVector")))))
            }
            parts[0] == "pages" && method == "DELETE" -> ok("page", JSONObject()).also { pages.remove(id) }
            parts.size > 2 && parts[0] == "meetings" && over -> no(409, "conflict")
            parts.size > 2 && parts[0] == "meetings" -> ok("meeting", JSONObject()).also { heard += parts.drop(1).joinToString(" ") }
            parts[0] == "meetings" -> ok("meetings", JSONArray())
            parts[0] == "inbox" -> ok("items", JSONArray())
            parts[0] == "chats" -> ok("chats", JSONArray())
            parts[0] == "trash" -> ok("pages", JSONArray())
            parts[0] == "members" -> ok("members", JSONArray())
            parts.last() == "comments" -> ok("threads", JSONArray())
            else -> no(404, "not_found")
        }
    }
}

/** Notes without a connection, against a server on the phone that comes and goes (keeper-phones KZ-18). */
class KeptOnThePhoneTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()
    private val server = Pretend()
    private lateinit var app: AppModel
    private var left = false
    private val phone get() = Phone(rule.activity.applicationContext as Context)

    private var shown by mutableStateOf<AppModel?>(null)

    @Before
    fun open() {
        rule.setContent { Ink { shown?.let { App(it) } } }
        phone.wipe()
        server.start()
    }

    @After
    fun close() {
        server.stop()
        // As signing out does: what this app is still writing is written before the phone is wiped, and nothing after it, into the next test.
        if (::app.isInitialized) app.source.end()
        phone.wipe()
    }

    private fun api() = KeeperApi(phone, "http://127.0.0.1:${server.at}")

    private fun signIn() {
        val api = api()
        runBlocking { assertTrue(api.completeLogin(api.startLogin("ada@example.com"), "123456")) }
        rule.runOnUiThread { app = AppModel(api) { left = true } }
        rule.waitUntil(10_000) { app.library.rows != null }
    }

    /** The app is closed and opened again: only what is on the phone is left of it. */
    private fun again() {
        val api = api()
        assertTrue(api.resume())
        rule.runOnUiThread { app.source.end() }
        rule.runOnUiThread { app = AppModel(api) { left = true } }
        rule.waitUntil(20_000) { app.library.rows != null }
    }

    private fun write(words: String) {
        val model = app.page!!.model
        rule.runOnUiThread { model.editor.typed(model.blocks.first().id, words, words.length) }
    }

    @Test
    fun aNoteWrittenWithoutAConnectionIsKeptAndSentLater() {
        signIn()
        server.stop()
        rule.runOnUiThread { app.save("Trip\nBring the tickets\n- Water") }
        rule.waitUntil(20_000) { app.library.rows!!.any { it.title == "Trip" } }
        assertTrue(app.unsaved)
        // Another start, still without: it is there, to read and to write in.
        again()
        val trip = app.library.rows!!.single { it.title == "Trip" }
        rule.runOnUiThread { app.open(trip) }
        rule.waitUntil(20_000) { app.page != null }
        assertEquals(listOf("Bring the tickets", "Water"), app.page!!.model.blocks.map { it.words })
        write("Bring the tickets and a map")
        rule.waitUntil(20_000) { app.page!!.model.saved == Saved.Offline }
        rule.runOnUiThread { app.favorite(trip, true) }
        assertEquals(0, server.pages.size)
        // The connection is back: everything goes, in its order, by itself.
        server.start()
        rule.waitUntil(40_000) { !app.unsaved }
        assertEquals("Trip", server.pages[trip.id])
        assertEquals(listOf("Bring the tickets and a map", "Water"), server.words(trip.id))
        assertEquals(setOf(trip.id), server.stars.toSet())
    }

    @Test
    fun whatOthersWroteMeanwhileComesInBesideWhatWasWrittenHere() {
        signIn()
        rule.runOnUiThread { app.save("Plan\nFirst line") }
        rule.waitUntil(20_000) { server.pages.isNotEmpty() && !app.unsaved }
        val id = server.pages.keys.single()
        rule.runOnUiThread { app.openById(id, "Plan") }
        rule.waitUntil(20_000) { app.page != null }
        server.stop()
        write("First line, from the phone")
        rule.waitUntil(20_000) { app.page!!.model.saved == Saved.Offline }
        val theirs = Editor(server.docs[id]!!)
        theirs.insertAfter(theirs.blocks.last().id)
        theirs.typed(theirs.blocks.last().id, "From the website", 0)
        server.start()
        val both = listOf("First line, from the phone", "From the website")
        rule.waitUntil(40_000) { app.page!!.model.blocks.map { it.words } == both }
        assertEquals(both, server.words(id))
    }

    @Test
    fun writingWhileOthersWriteIsSentAgain() {
        signIn()
        rule.runOnUiThread { app.save("Plan\nFirst line") }
        rule.waitUntil(20_000) { server.pages.isNotEmpty() && !app.unsaved }
        val id = server.pages.keys.single()
        rule.runOnUiThread { app.openById(id, "Plan") }
        rule.waitUntil(20_000) { app.page != null }
        server.busy.set(2)
        write("First line, and more")
        rule.waitUntil(40_000) { server.words(id) == listOf("First line, and more") }
        rule.waitUntil(20_000) { app.page!!.model.saved == Saved.Yes }
        assertEquals(0, server.busy.get())
        assertTrue(app.source.refused().isEmpty())
    }

    @Test
    fun writingThatIsNotTakenIsNotLost() {
        signIn()
        rule.runOnUiThread { app.save("Plan\nFirst line") }
        rule.waitUntil(20_000) { server.pages.isNotEmpty() && !app.unsaved }
        val id = server.pages.keys.single()
        rule.runOnUiThread { app.openById(id, "Plan") }
        rule.waitUntil(20_000) { app.page != null }
        server.shut += id
        write("First line, and more")
        rule.waitUntil(20_000) { app.page!!.model.saved == Saved.ReadOnly }
        rule.runOnUiThread { app.go(Screen.Settings) }
        rule.waitUntil(20_000) { app.refused.isNotEmpty() }
        assertEquals("Plan" to "First line, and more", app.refused.single().let { it.title to it.words })
        rule.runOnUiThread { shown = app }
        rule.waitUntil(10_000) { rule.onAllNodesWithText("Not taken by the server").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("Send it somewhere or put it away").performClick()
        rule.onNodeWithText("First line, and more").assertExists()
        rule.onNodeWithText("Delete it").performClick()
        rule.waitUntil(5_000) { app.refused.isEmpty() }
    }

    @Test
    fun aRecordingThatTheAppWasClosedInIsSentLater() {
        signIn()
        server.stop()
        app.source.listening("mtg_1")
        for (seq in 0u..2u) app.source.keepChunk("mtg_1", Chunk(seq, 30_000u, byteArrayOf(1, 2, 3)))
        again()
        assertTrue(app.unsaved)
        server.start()
        rule.waitUntil(40_000) { !app.unsaved }
        assertEquals(listOf("mtg_1 audio 0", "mtg_1 audio 1", "mtg_1 audio 2", "mtg_1 stop"), server.heard.toList())
    }

    @Test
    fun soundOfAMeetingThatIsOverIsNotDroppedWithoutAWord() {
        signIn()
        server.stop()
        app.source.listening("mtg_1")
        for (seq in 0u..1u) app.source.keepChunk("mtg_1", Chunk(seq, 30_000u, byteArrayOf(1, 2, 3)))
        again()
        server.over = true
        server.start()
        rule.waitUntil(40_000) { app.notice?.words?.contains("already over") == true }
        rule.waitUntil(10_000) { !app.unsaved }
    }

    @Test
    fun theSessionStaysUntilSignOutThenNothingIsLeft() {
        signIn()
        rule.runOnUiThread { app.save("Plan\nFirst line") }
        rule.waitUntil(20_000) { server.pages.isNotEmpty() && !app.unsaved }
        server.stop()
        again()
        assertEquals("Ada Example", app.source.account.displayName)
        assertEquals(listOf("Plan"), app.library.rows!!.map { it.title })
        rule.runOnUiThread { shown = app }
        rule.waitUntil(10_000) { rule.onAllNodesWithContentDescription("No connection").fetchSemanticsNodes().isNotEmpty() }
        rule.runOnUiThread { app.leave() }
        rule.waitUntil(20_000) { left }
        assertFalse(api().resume())
        assertFalse(java.io.File(rule.activity.filesDir, "keeper").exists())
    }

    @Test
    fun anEndedSessionAsksToSignInAndKeepsWhatIsHere() {
        signIn()
        server.stop()
        rule.runOnUiThread { app.save("Trip\nBring the tickets") }
        rule.waitUntil(20_000) { app.library.rows!!.any { it.title == "Trip" } }
        server.knows = false
        server.start()
        rule.waitUntil(40_000) { app.source.reach == Reach.Out }
        server.knows = true
        signIn()
        rule.waitUntil(40_000) { server.pages.isNotEmpty() && !app.unsaved }
        assertEquals(listOf("Bring the tickets"), server.words(server.pages.keys.single()))
    }
}
