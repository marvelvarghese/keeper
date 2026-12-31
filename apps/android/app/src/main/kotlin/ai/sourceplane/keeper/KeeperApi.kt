package ai.sourceplane.keeper

import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import android.content.Context
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import keeper.document.Chunk
import keeper.document.PageDoc
import keeper.frame.Found
import keeper.frame.Going
import keeper.frame.Live
import keeper.frame.Talk
import keeper.frame.Access
import keeper.frame.Change
import keeper.frame.Comment
import keeper.frame.DataRow
import keeper.frame.DataView
import keeper.frame.Database
import keeper.frame.Discussion
import keeper.frame.Grant
import keeper.frame.Option
import keeper.frame.Person
import keeper.frame.Property
import keeper.frame.Role
import keeper.frame.Value
import keeper.frame.Verdict
import keeper.frame.Who
import keeper.frame.noticeText
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.channels.trySendBlocking
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject

/** What the server said when it said no. */
class ApiError(val status: Int, val code: String, message: String, /** A rule's own words, when one refused. */ val detail: String? = null) : Exception(message)

class LoadedDoc(val state: ByteArray, val schemaVersion: Int)

/** The few calls the app makes, on Keeper's test copy. */
class KeeperApi(private val edge: String = "https://keeper-api-edge-stage.cookpool.workers.dev", private val web: String = "https://keeper-web-console-next-stage.cookpool.workers.dev") : Source {
    private var token: String? = null
    private var org = ""
    override var account = Account("", null, null)
        private set
    private var slug: String? = null

    /** Sends a code to `email`; answers the challenge it belongs to. */
    suspend fun startLogin(email: String): String = call("POST", "/v1/auth/login/start", JSONObject().put("email", email)).getString("challengeId")

    /** Signs in, to the first workspace the person is in; false when there is none. */
    suspend fun completeLogin(challenge: String, code: String): Boolean {
        token = call("POST", "/v1/auth/login/complete", JSONObject().put("challengeId", challenge).put("code", code)).getString("token")
        val user = call("GET", "/v1/auth/session").getJSONObject("user")
        val first = call("GET", "/v1/organizations").getJSONArray("organizations").rows { it }.firstOrNull() ?: return false
        org = "/v1/organizations/${first.getString("id")}"
        slug = first.text("slug")
        account = Account(first.getString("name"), user.text("displayName"), user.text("email"))
        return true
    }

    override suspend fun library() = call("GET", "$org/pages?all=1&sort=edited&limit=100").getJSONArray("pages").rows(::page)
    override suspend fun favorites() = call("GET", "$org/favorites").getJSONArray("favorites").rows { page(it.getJSONObject("page")) }

    override suspend fun meetings() = call("GET", "$org/meetings").getJSONArray("meetings").rows(::meetingOf)
    override suspend fun meeting(id: String) = meetingOf(call("GET", "$org/meetings/$id").getJSONObject("meeting"))
    override suspend fun startMeeting() = meetingOf(call("POST", "$org/meetings", JSONObject()).getJSONObject("meeting"))
    override fun microphone(context: Context) = PhoneMicrophone(context)
    override suspend fun recordingRule(meeting: String) = verdictOf(call("GET", "$org/meetings/$meeting/recording-check"))
    override suspend fun confirmRule(meeting: String, rule: Verdict) = verdictOf(call("POST", "$org/meetings/$meeting/recording-check", JSONObject().put("ruleId", rule.ruleId).put("version", rule.version)))

    override suspend fun recordingNotice(meeting: String): String {
        val said = call("GET", "$org/meeting-prefs")
        val token = call("POST", "$org/meetings/$meeting/participant-link").getString("token")
        return noticeText(said.optJSONObject("workspace")?.text("noticeText"), said.getJSONObject("prefs").text("noticeText"), "$web/r/$token")
    }

    override suspend fun sendChunk(meeting: String, chunk: Chunk) {
        // The microphone alone: who spoke is told apart by the voices, from the whole of it.
        send("PUT", "$org/meetings/$meeting/audio/${chunk.seq}?sources=1", chunk.bytes, "audio/webm", mapOf("x-audio-duration-ms" to "${chunk.durationMs}"))
    }

    override suspend fun stopMeeting(meeting: String) {
        call("POST", "$org/meetings/$meeting/stop", JSONObject().put("day", LocalDate.now().toString()))
    }

    override suspend fun writeNotes(meeting: String) {
        // A model writes them while this waits.
        send("POST", "$org/meetings/$meeting/enhance", JSONObject().put("day", LocalDate.now().toString()).toString().toByteArray(), "application/json", wait = 180_000)
    }

    override suspend fun comments(page: String) = call("GET", "$org/pages/$page/comments?state=all").getJSONArray("threads").rows { one ->
        Discussion(
            one.getString("id"), one.getString("blockId"), one.text("resolvedAt") != null,
            one.getJSONArray("comments").rows { Comment(it.getString("id"), it.getString("author"), it.getString("body"), Instant.parse(it.getString("createdAt")), it.optBoolean("deleted"), it.optString("authorType") == "agent") },
            one.getInt("commentCount"),
        )
    }

    override suspend fun comment(page: String, block: String, words: String, answers: String?) {
        call("POST", "$org/pages/$page/comments", JSONObject().put("blockId", block).put("body", words).apply { if (answers != null) put("threadId", answers) })
    }

    override suspend fun resolve(page: String, discussion: String, on: Boolean) {
        call("PATCH", "$org/pages/$page/comments/$discussion", JSONObject().put("resolved", on))
    }

    override suspend fun people() = call("GET", "$org/members").getJSONArray("members").rows { it }.filter { it.optString("subjectType") == "user" }
        .map { Person(it.getString("subjectId"), it.text("displayName") ?: it.text("email") ?: "Someone", it.text("email")) }

    override suspend fun access(page: String): Access {
        val said = call("GET", "$org/pages/$page/access")
        val shut = said.optJSONObject("restricted")
        return Access(
            said.optBoolean("canShare"), shut != null, shut?.takeIf { it.optBoolean("inherited") }?.let { titled(it.text("title")) },
            said.getJSONArray("entries").rows { one ->
                val who = one.getJSONObject("principal")
                val whom = when {
                    who.has("workspace") -> Who.Everyone
                    who.has("userId") -> Who.Member(who.getString("userId"))
                    who.has("email") -> Who.Mail(who.getString("email"))
                    else -> Who.Other(who.has("groupId"))
                }
                // A role this version does not know is shown as the least.
                Grant(one.getString("grantId"), whom, Role.entries.firstOrNull { it.wire == one.optString("role") } ?: Role.View, if (one.optBoolean("inherited")) titled(one.text("fromTitle")) else null)
            },
            said.optJSONObject("allowed")?.optBoolean("publish", true) ?: true,
        )
    }

    override suspend fun share(page: String, change: Change) {
        when (change) {
            Change.Close -> call("PUT", "$org/pages/$page/restriction")
            Change.Open -> call("DELETE", "$org/pages/$page/restriction")
            is Change.Take -> call("DELETE", "$org/pages/$page/grants/${change.grant}")
            is Change.Give -> {
                val who = JSONObject()
                when (val whom = change.who) {
                    Who.Everyone -> who.put("workspace", true)
                    is Who.Member -> who.put("userId", whom.id)
                    is Who.Mail -> who.put("email", whom.address)
                    is Who.Other -> return
                }
                call("PUT", "$org/pages/$page/grants", JSONObject().put("principal", who).put("role", change.role.wire))
            }
        }
    }

    override suspend fun published(page: String) = call("GET", "$org/pages/$page/public-link").optJSONObject("publicLink")?.let { "$web/s/${it.getString("slug")}" }

    override suspend fun publish(page: String, on: Boolean) {
        if (on) call("PUT", "$org/pages/$page/public-link", JSONObject()) else call("DELETE", "$org/pages/$page/public-link")
    }

    override fun address(page: String) = slug?.let { "$web/w/$it/p/$page" }

    /** Each view's own filter, as the server wrote it: a calendar asks with it and its days. */
    private val filters = mutableMapOf<String, JSONObject>()

    override suspend fun database(id: String): Database {
        val all = call("GET", "$org/databases/$id").getJSONObject("database")
        val properties = all.getJSONArray("properties").rows { one ->
            val config = one.optJSONObject("config") ?: JSONObject()
            Property(one.getString("id"), one.getString("name"), one.getString("type"), config.optJSONArray("options")?.rows { Option(it.getString("id"), it.getString("name"), it.optString("color")) }.orEmpty(), config.text("numberFormat"))
        }
        val views = all.getJSONArray("views").rows { one ->
            val config = one.optJSONObject("config") ?: JSONObject()
            config.optJSONObject("filter")?.let { filters[one.getString("id")] = it } ?: filters.remove(one.getString("id"))
            DataView(one.getString("id"), one.getString("name"), one.getString("type"), config.optJSONArray("visible")?.strings(), config.text("groupBy"), config.optBoolean("hideEmptyGroups"), config.text("dateProperty"))
        }
        return Database(all.getString("id"), titled(all.text("title")), properties, views)
    }

    override suspend fun rows(database: String, view: DataView, cursor: String?, days: Triple<String, LocalDate, LocalDate>?): Rows {
        val asked = JSONObject().put("limit", 100).put("viewId", view.id)
        if (cursor != null) asked.put("cursor", cursor)
        if (days != null) {
            val (by, first, last) = days
            val within = JSONObject().put("property", by).put("op", "within").put("value", JSONObject().put("start", "$first").put("end", "$last"))
            asked.put("filter", JSONObject().put("and", JSONArray(listOfNotNull(filters[view.id], within))))
        }
        val got = call("POST", "$org/databases/$database/query", asked)
        val related = got.optJSONObject("related")
        return Rows(
            got.getJSONArray("rows").rows { one ->
                val values = one.getJSONObject("values")
                DataRow(one.getString("id"), one.getString("title"), one.text("icon"), values.keys().asSequence().mapNotNull { key -> valueOf(values.opt(key))?.let { key to it } }.toMap())
            },
            got.text("nextCursor"),
            related?.keys()?.asSequence()?.associateWith { titled(related.getJSONObject(it).text("title")) }.orEmpty(),
        )
    }

    override suspend fun setValue(row: String, property: Property, value: Value?) {
        call("PATCH", "$org/pages/$row/values", JSONObject().put(property.id, jsonOf(value)))
    }

    override suspend fun addRow(database: String, title: String, values: Map<Property, Value>) {
        call("POST", "$org/databases/$database/rows", JSONObject().put("title", title).put("values", JSONObject(values.entries.associate { it.key.id to jsonOf(it.value) })))
    }

    override suspend fun rename(name: String?) {
        call("PATCH", "/v1/auth/profile", JSONObject().put("displayName", name ?: JSONObject.NULL))
        account = account.copy(displayName = name)
    }

    override suspend fun members() = call("GET", "$org/members").getJSONArray("members").rows { it }.filter { it.optString("subjectType") == "user" }.map { one ->
        val role = one.optJSONArray("roles")?.rows { it }?.firstOrNull { it.optString("scopeKind") == "organization" }?.text("role") ?: "member"
        Member(one.getString("id"), one.text("displayName") ?: one.text("email") ?: "Someone", one.text("email"), role.replace('_', ' ').replaceFirstChar { it.uppercase() })
    }

    override suspend fun habits() = call("GET", "$org/meeting-prefs").getJSONObject("prefs").let { Habits(it.optBoolean("autoEnhance"), it.optBoolean("hideNumbers"), it.text("noticeText")) }

    override suspend fun keep(habits: Habits) {
        call("PATCH", "$org/meeting-prefs", JSONObject().put("autoEnhance", habits.writeNotes).put("hideNumbers", habits.hideNumbers).put("noticeText", habits.notice ?: JSONObject.NULL))
    }

    override suspend fun trashed() = call("GET", "$org/trash?limit=100").getJSONArray("pages").rows { page(it) }

    override suspend fun signOut() {
        call("POST", "/v1/auth/logout")
        token = null
    }

    override suspend fun readInbox(id: String) {
        call("PATCH", "$org/inbox/$id", JSONObject().put("read", true))
    }

    private fun meetingOf(from: JSONObject) = MeetingRow(
        from.getString("id"), from.getString("pageId"), titled(from.text("title")), from.getString("state"), Instant.parse(from.text("startedAt") ?: from.getString("createdAt")), from.text("notesAt") != null,
    )

    private fun verdictOf(check: JSONObject) = check.optJSONObject("rule")?.let { Verdict(it.getString("ruleId"), it.getString("action"), it.text("message"), it.getString("version")) }

    override suspend fun inbox() = call("GET", "$org/inbox?filter=all").getJSONArray("items").rows {
        InboxRow(it.getString("id"), it.getString("pageId"), titled(it.text("pageTitle")), it.getString("kind"), it.optString("snippet"), Instant.parse(it.getString("createdAt")), it.text("readAt") == null, it.text("commentId") != null)
    }

    override suspend fun search(words: String) = call("GET", "$org/search?q=${URLEncoder.encode(words, "UTF-8")}").getJSONArray("results").rows {
        // The matched words come between two control characters.
        Hit(page(it.getJSONObject("page")), it.optString("snippet").filter { letter -> letter >= ' ' })
    }

    override suspend fun create(title: String, words: String): PageRow {
        val body = JSONObject().put("title", title)
        if (words.isNotEmpty()) body.put("content", JSONObject().put("markdown", words))
        return page(call("POST", "$org/pages", body).getJSONObject("page"))
    }

    override suspend fun favorite(page: String, on: Boolean) {
        call(if (on) "PUT" else "DELETE", "$org/favorites/$page")
    }

    override suspend fun trash(page: String) {
        call("DELETE", "$org/pages/$page")
    }

    override suspend fun restore(page: String) {
        call("POST", "$org/pages/$page/restore")
    }

    /** The page as the server has it. */
    suspend fun state(page: String): ByteArray = call("GET", "$org/pages/$page/doc").getString("state").decoded()

    override suspend fun open(page: PageRow): EditorModel {
        val doc = call("GET", "$org/pages/${page.id}/doc")
        return EditorModel(PageDoc.open(doc.getString("state").decoded(), doc.getInt("schemaVersion").toUInt()), Home(this, page.id))
    }

    /** Sends a change; answers what the server has that this phone lacks. */
    suspend fun save(page: String, update: ByteArray, stateVector: ByteArray, schemaVersion: Int): ByteArray =
        call("POST", "$org/pages/$page/doc", JSONObject().put("update", update.encoded()).put("stateVector", stateVector.encoded()).put("schemaVersion", schemaVersion))
            .getString("update").decoded()

    override suspend fun chats() = call("GET", "$org/chats?limit=30").getJSONArray("chats").rows { ChatRow(it.getString("id"), titled(it.text("title")), Instant.parse(it.getString("updatedAt"))) }
    override suspend fun chat(id: String) = call("GET", "$org/chats/$id").getJSONArray("messages").rows(::talkOf)

    override suspend fun ask(chat: String?, words: String, page: String?): Asked {
        val id = chat ?: call("POST", "$org/chats", JSONObject().put("scope", if (page == null) JSONObject().put("kind", "all") else JSONObject().put("kind", "page").put("pageId", page))).getJSONObject("chat").getString("id")
        try {
            val taken = call("POST", "$org/chats/$id/messages", JSONObject().put("text", words).put("day", LocalDate.now().toString()))
            return Asked(id, talkOf(taken.getJSONObject("question")), talkOf(taken.getJSONObject("answer")))
        } catch (error: ApiError) {
            // The server took no question, so a chat made for it is empty: it is not kept.
            if (chat == null) runCatching { call("DELETE", "$org/chats/$id") }
            throw error
        }
    }

    private val sockets by lazy { OkHttpClient() }

    override fun follow(chat: String): Flow<Live> = callbackFlow {
        // As the website's: a browser cannot set `authorization` here, so the server takes the token as a protocol.
        val request = Request.Builder().url("$edge$org/chats/$chat/live").header("Sec-WebSocket-Protocol", "keeper.v1, bearer.$token").build()
        val socket = sockets.newWebSocket(request, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                val event = runCatching { liveOf(JSONObject(text)) }.getOrNull() ?: return
                trySendBlocking(event)
                if (event is Live.Idle || event is Live.Whole && event.talk.going != Going.Running) close()
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                close()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                close(IOException(t))
            }
        })
        awaitClose { socket.close(1000, null) }
    }

    override suspend fun stop(chat: String) {
        call("POST", "$org/chats/$chat/stop")
    }

    private fun titled(title: String?) = title?.ifBlank { null } ?: "Untitled"

    private fun page(from: JSONObject): PageRow {
        val root = from.optJSONObject("root")
        return PageRow(
            from.getString("id"), titled(from.text("title")), from.text("icon"), Instant.parse(from.getString("updatedAt")),
            root?.takeIf { it.getString("id") != from.getString("id") }?.let { titled(it.text("title")) }, from.optString("kind", "page"),
        )
    }

    private suspend fun call(method: String, path: String, body: JSONObject? = null) = send(method, path, body?.toString()?.toByteArray(), "application/json")

    private suspend fun send(method: String, path: String, body: ByteArray?, type: String, headers: Map<String, String> = emptyMap(), wait: Int = 30_000): JSONObject = withContext(Dispatchers.IO) {
        val connection = URL(edge + path).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.connectTimeout = 15_000
            connection.readTimeout = wait
            connection.setRequestProperty("accept", "application/json")
            token?.let { connection.setRequestProperty("authorization", "Bearer $it") }
            for ((name, value) in headers) connection.setRequestProperty(name, value)
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("content-type", type)
                connection.outputStream.use { it.write(body) }
            }
            val status = connection.responseCode
            val text = (if (status < 400) connection.inputStream else connection.errorStream)?.bufferedReader()?.readText().orEmpty()
            val answer = runCatching { JSONObject(text) }.getOrDefault(JSONObject())
            if (status >= 400) {
                val error = answer.optJSONObject("error")
                throw ApiError(status, error?.optString("code").orEmpty(), error?.optString("message").orEmpty(), error?.optJSONObject("details")?.optJSONObject("rule")?.text("message"))
            }
            answer.optJSONObject("data") ?: JSONObject()
        } finally {
            connection.disconnect()
        }
    }
}

private fun String.decoded(): ByteArray = java.util.Base64.getDecoder().decode(this)
private fun ByteArray.encoded(): String = java.util.Base64.getEncoder().encodeToString(this)
private fun <T> JSONArray.rows(read: (JSONObject) -> T): List<T> = List(length()) { read(getJSONObject(it)) }

private fun JSONArray.strings(): List<String> = List(length()) { getString(it) }

/** A value by its shape: the server gives a computed one in the shape of its result. */
private fun valueOf(value: Any?): Value? = when (value) {
    is String -> value.takeIf { it.isNotEmpty() }?.let(Value::Words)
    is Boolean -> Value.Flag(value)
    is Number -> Value.Number(value.toDouble())
    is JSONArray -> if (value.length() == 0) null else Value.Many(List(value.length()) { value.get(it).toString() })
    is JSONObject -> value.text("start")?.let { Value.Day(it, value.text("end")) }
    else -> null
}

private fun jsonOf(value: Value?): Any = when (value) {
    null -> JSONObject.NULL
    is Value.Words -> value.text
    is Value.Number -> value.number
    is Value.Flag -> value.on
    is Value.Many -> JSONArray(value.ids)
    is Value.Day -> JSONObject().put("start", value.start).apply { if (value.end != null) put("end", value.end) }
}

/** A string, or null where the server says null or says nothing. */
private fun JSONObject.text(name: String): String? = if (isNull(name)) null else optString(name)

/** A message as the server sends it (packages/contracts/src/chat.ts). */
fun talkOf(message: JSONObject): Talk {
    val parts = message.getJSONArray("parts").rows { it }
    val going = when (message.getString("status")) {
        "running" -> Going.Running
        "stopped" -> Going.Stopped
        "failed" -> Going.Failed
        else -> Going.Done
    }
    return Talk(
        message.getString("id"), message.getString("role") == "user", parts.filter { it.getString("type") == "text" }.joinToString("\n\n") { it.getString("text") }, going,
        looking = if (going == Going.Running) parts.lastOrNull { it.getString("type") == "tool" && it.text("status") == "running" }?.text("label") else null,
        found = parts.filter { it.getString("type") == "source" }.map { Found(it.getInt("n"), it.getString("pageId"), it.text("title").orEmpty(), it.text("kind") == "meeting", if (it.has("ms")) it.getLong("ms") else null) },
        proposes = parts.any { it.getString("type") == "proposal" && it.text("state") == "open" },
        error = message.text("error"),
        open = parts.lastOrNull()?.getString("type") == "text",
    )
}

/** What the live connection says. Null for a kind it does not know, which changes nothing. */
fun liveOf(event: JSONObject): Live? = when (event.getString("type")) {
    "message" -> Live.Whole(talkOf(event.getJSONObject("message")))
    "text" -> Live.More(event.getString("messageId"), event.getString("text"))
    "idle" -> Live.Idle
    else -> null
}
