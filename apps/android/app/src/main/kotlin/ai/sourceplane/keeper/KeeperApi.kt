package ai.sourceplane.keeper

import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import android.content.Context
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import keeper.document.Chunk
import keeper.document.PageDoc
import keeper.document.seed
import keeper.editor.Act
import keeper.editor.Answer
import keeper.editor.Candidate
import keeper.editor.Editor
import keeper.editor.Kept
import keeper.editor.KeptPage
import keeper.editor.Op
import keeper.editor.Refused
import keeper.editor.answerOf
import keeper.editor.fallenWith
import keeper.editor.with
import keeper.editor.words
import keeper.editor.worthKeeping
import keeper.frame.Brief
import keeper.frame.Coming
import keeper.frame.Found
import keeper.frame.comingWindow
import keeper.frame.mayStillBe
import keeper.frame.namedByHand
import keeper.frame.nextMeeting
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
import keeper.frame.recordingEnded
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.channels.trySendBlocking
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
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

/** The few calls the app makes, on Keeper's test copy, and what stays on the phone for when there is no connection. */
class KeeperApi(private val phone: Phone, private val edge: String = "https://keeper-api-edge-stage.cookpool.workers.dev", private val web: String = "https://keeper-web-console-next-stage.cookpool.workers.dev") : Source {
    private var token: String? = null
    private var org = ""
    override var account = Account("", null, null)
        private set
    private var slug: String? = null
    private lateinit var kept: Kept
    override var reach by mutableStateOf(Reach.On)
        private set
    override var waiting by mutableIntStateOf(0)
        private set

    private val signedIn get() = org.isNotEmpty()
    @Volatile private var ended = false

    /** Someone is signed in here since before: false when not. */
    fun resume(): Boolean {
        phone.session?.let(::enter)
        return signedIn
    }

    private fun enter(session: Session) {
        token = session.token
        org = "/v1/organizations/${session.org}"
        slug = session.slug
        account = session.account
        kept = Kept(phone.home(session))
        count()
    }

    /** One at a time: a count that began before something was written here must not have the last word. */
    @Synchronized private fun count() {
        waiting = kept.ops.size + kept.unsent().size + kept.meetings().count { it != recorded }
    }

    /** Sends a code to `email`; answers the challenge it belongs to. */
    suspend fun startLogin(email: String): String = call("POST", "/v1/auth/login/start", JSONObject().put("email", email)).getString("challengeId")

    /** Signs in, to the first workspace the person is in; false when there is none. */
    suspend fun completeLogin(challenge: String, code: String): Boolean {
        token = call("POST", "/v1/auth/login/complete", JSONObject().put("challengeId", challenge).put("code", code)).getString("token")
        val user = call("GET", "/v1/auth/session").getJSONObject("user")
        val first = call("GET", "/v1/organizations").getJSONArray("organizations").rows { it }.firstOrNull() ?: return false
        val session = Session(token!!, user.getString("id"), first.getString("id"), first.text("slug"), Account(first.getString("name"), user.text("displayName"), user.text("email")))
        withContext(Dispatchers.IO) {
            phone.session = session
            enter(session)
        }
        return true
    }

    /** Asks, and keeps the answer; without a connection the last answer is it. */
    private suspend fun read(path: String, method: String = "GET", body: JSONObject? = null): JSONObject {
        val question = path + body?.toString().orEmpty()
        return try {
            call(method, path, body).also { withContext(Dispatchers.IO) { kept.keep(question, it.toString()) } }
        } catch (error: Exception) {
            if (error !is IOException && !(error is ApiError && answerOf(error.status) == Answer.Later)) throw error
            withContext(Dispatchers.IO) { kept.answer(question) }?.let(::JSONObject) ?: throw error
        }
    }

    // --- Changes that wait for a connection (keeper-offline section 3) ---

    private val sending = Mutex()
    /** Pages that were opened, to not send for one that sends for itself. */
    private val opened = java.util.concurrent.ConcurrentHashMap<String, EditorModel>()

    /** Kept first, then sent. The server's no is the caller's; no connection is nobody's trouble. */
    private suspend fun change(act: Act, page: String, title: String, method: String, path: String, body: JSONObject? = null) {
        val op = Op("${UUID.randomUUID()}", act, page, title, method, path, body?.toString(), System.currentTimeMillis())
        withContext(Dispatchers.IO) { kept.add(op) }
        count()
        send(op.key)
    }

    /** A page that was just made goes into the list that is here: without a connection it would be missing until the list comes again. */
    private fun list(made: JSONObject) {
        val all = kept.answer(library)?.let(::JSONObject) ?: return
        val pages = all.getJSONArray("pages").rows { it }
        if (pages.none { it.getString("id") == made.getString("id") }) kept.keep(library, all.put("pages", JSONArray(listOf(made) + pages)).toString())
    }

    /** Sends what waits, in its order; answers what the server did not take, but throws its no to `mine`. */
    private suspend fun send(mine: String? = null): List<String> = sending.withLock {
        val news = mutableListOf<String>()
        try {
            while (true) {
                val op = kept.ops.firstOrNull() ?: break
                try {
                    val said = send(op.method, op.path, op.body?.toByteArray(), "application/json", mapOf("idempotency-key" to op.key))
                    if (op.act == Act.Create) said.optJSONObject("page")?.let(::list)
                    kept.remove(listOf(op))
                } catch (_: IOException) {
                    break
                } catch (error: ApiError) {
                    if (answerOf(error.status) != Answer.Refused) break
                    val fallen = fallenWith(op, error.status, kept.ops)
                    // A page that was not made: what was written in it is not lost with it.
                    if (op.act == Act.Create) putAside(op.page)
                    kept.remove(fallen)
                    if (op.key == mine) throw error
                    news += "The server did not take a change to “${op.title.ifBlank { "Untitled" }}”. ${said(error)}"
                }
            }
        } finally {
            count()
        }
        news
    }

    override suspend fun sync(): List<String> = withContext(Dispatchers.IO) {
        val news = send().toMutableList()
        if (reach == Reach.Off) {
            // Is there a connection again?
            try {
                call("GET", "/v1/auth/session")
            } catch (_: IOException) {
                return@withContext news
            } catch (_: ApiError) {
                return@withContext news
            }
            news += send()
        }
        if (reach != Reach.On) return@withContext news
        for (id in kept.unsent()) {
            if (opened[id]?.owes == true) continue
            val mine = kept.page(id) ?: continue
            try {
                val doc = PageDoc.open(mine.state, mine.version.toUInt())
                val now = doc.stateVector()
                doc.apply(save(id, doc.changesSince(mine.sent), now, SCHEMA_VERSION))
                // Someone may have opened it, and written on, meanwhile.
                if (kept.page(id)?.state.contentEquals(mine.state)) kept.keep(KeptPage(id, mine.title, doc.state(), now, mine.version, mine.seen, mine.opened, false))
            } catch (_: IOException) {
                break
            } catch (error: ApiError) {
                if (answerOf(error.status) == Answer.Refused && error.code != TOO_NEW) news += "What you wrote in “${mine.title}” was not taken. It is in Settings."
            }
        }
        news += sendSound()
        fill()
        count()
        news
    }

    /** Favourites and what was opened lately come to the phone, one at a time. */
    private suspend fun fill() {
        val pages = kept.answer(library)?.let(::JSONObject)?.getJSONArray("pages")?.rows { it }.orEmpty().filter { it.optString("kind", "page") == "page" }
        val stars = kept.answer("$org/favorites")?.let(::JSONObject)?.getJSONArray("favorites")?.rows { it.getJSONObject("page") }.orEmpty()
        if (pages.isEmpty()) return
        val starred = stars.map { it.getString("id") }.toSet()
        val all = (pages + stars).associateBy { it.getString("id") }.values
        val (fetch, drop) = worthKeeping(all.map { Candidate(it.getString("id"), it.getString("updatedAt"), it.getString("id") in starred) }, kept.all(), System.currentTimeMillis())
        for (id in drop) if (opened[id]?.owes != true) kept.drop(id)
        for (id in fetch) {
            val row = all.first { it.getString("id") == id }
            try {
                val doc = call("GET", "$org/pages/$id/doc")
                if (opened[id]?.owes == true) continue
                val state = doc.getString("state").decoded()
                val version = doc.getInt("schemaVersion")
                val had = kept.page(id)
                if (had?.unsent == true) continue
                kept.keep(KeptPage(id, titled(row.text("title")), state, PageDoc.open(state, version.toUInt()).stateVector(), version, row.getString("updatedAt"), had?.opened ?: 0, false))
            } catch (error: ApiError) {
                if (answerOf(error.status) != Answer.Refused) return
            } catch (_: IOException) {
                return
            } catch (_: keeper.document.DocException) {
                continue
            }
        }
    }

    /** The words of a page that cannot be sent stay, in Settings, until the person puts them away. */
    @Synchronized private fun putAside(id: String) {
        val mine = kept.page(id) ?: return
        if (mine.unsent) {
            val words = PageDoc.open(mine.state, mine.version.toUInt()).blocks().joinToString("\n") { it.words }
            // An open page and what sends in the background can both hear no to the same words.
            if (kept.refused().none { it.title == mine.title && it.words == words }) kept.refuse("$id ${System.currentTimeMillis()}", mine.title, words)
        }
        kept.drop(id)
    }

    override fun refused(): List<Refused> = if (signedIn) kept.refused() else emptyList()
    override fun forget(one: Refused) = kept.forget(one)
    override fun end() {
        ended = true
        reach = Reach.Out
        if (signedIn) kept.end()
    }

    private val library get() = "$org/pages?all=1&sort=edited&limit=100"

    /** A page as it is known here, by an op that says little of it. */
    private fun rowOf(op: Op): PageRow = kept.answer(library)?.let(::JSONObject)?.getJSONArray("pages")?.rows { it }?.firstOrNull { it.getString("id") == op.page }?.let(::page)
        ?: PageRow(op.page, titled(op.title), null, Instant.ofEpochMilli(op.at))

    override suspend fun library() = read(library).getJSONArray("pages").rows(::page).with(kept.ops, listOf(Act.Create, Act.Restore), listOf(Act.Trash), { it.id }, ::rowOf)
    override suspend fun favorites() = read("$org/favorites").getJSONArray("favorites").rows { page(it.getJSONObject("page")) }.with(kept.ops, listOf(Act.Star), listOf(Act.Unstar, Act.Trash), { it.id }, ::rowOf)

    override suspend fun meetings() = read("$org/meetings").getJSONArray("meetings").rows { one ->
        one.optJSONObject("calendarEvent")?.let { invites[one.getString("id")] = it }
        meetingOf(one)
    }

    // --- Before a meeting (keeper-knowledge KE-9) ---

    /** The invites of what is coming, by the event's key, and of the meetings made from one, by their id. */
    private val invites = java.util.concurrent.ConcurrentHashMap<String, JSONObject>()

    /** An event of the calendar, as `GET …/calendar/events` has it. Its invite, as a meeting keeps it, goes into `invites`. */
    private fun comingOf(event: JSONObject): Coming {
        val people = event.getJSONArray("attendees").rows { it }
        val title = event.optString("title").trim().ifEmpty { "Untitled event" }.take(500)
        val from = Instant.parse(event.getString("startsAt"))
        val until = Instant.parse(event.getString("endsAt"))
        val key = event.getString("key")
        fun short(words: String?): Any = words?.take(320) ?: JSONObject.NULL
        invites[key] = JSONObject()
            .put("provider", event.getString("provider")).put("eventId", event.getString("id")).put("title", title)
            .put("startsAt", event.getString("startsAt")).put("endsAt", event.getString("endsAt")).put("day", from.atZone(ZoneId.systemDefault()).toLocalDate().toString())
            .put("attendees", JSONArray(people.take(100).map { JSONObject().put("name", short(it.text("name"))).put("email", short(it.text("email"))) }))
            .putOpt("ownAddress", people.firstOrNull { it.optBoolean("self") && it.text("email") != null }?.text("email"))
            .putOpt("seriesId", event.text("seriesId"))
        val others = people.filter { !it.optBoolean("self") }.mapNotNull { it.text("name")?.ifBlank { null } ?: it.text("email")?.ifBlank { null } }
        return Coming(key, title, from, until, others, event.optBoolean("allDay") || event.optBoolean("declined"))
    }

    private suspend fun briefOf(about: JSONObject): Brief? {
        account.displayName?.let { about.put("names", JSONArray(listOf(it))) }
        val from = read("$org/meeting-briefs", "POST", about).optJSONObject("brief") ?: return null
        fun <T> all(name: String, read: (JSONObject) -> T) = from.optJSONArray(name)?.rows(read).orEmpty()
        fun said(name: String) = all(name) { Brief.Said(it.getString("text"), it.getString("pageId"), it.optString("title"), it.getString("at")) }
        return Brief(
            all("people") { Brief.Invited(it.text("name"), it.getString("email"), it.text("pageId"), it.optJSONObject("company")?.text("name")) },
            said("promised"), said("waiting"), said("questions"),
            all("unfinished") { Brief.Draft(it.getString("pageId"), it.optString("title"), it.getString("why")) },
            from.optJSONObject("lastTime")?.let { Brief.Last(it.getString("pageId"), it.optString("title"), it.getString("at"), it.getJSONArray("decisions").strings()) },
            all("tasks") { Brief.Owed(it.getString("pageId"), it.optString("title"), it.text("due")) },
            all("points") { Brief.Point(it.getString("text"), it.getString("pageId"), it.optString("title")) },
            from.optBoolean("writing"),
        )
    }

    override suspend fun ahead(): Ahead? {
        val (from, until) = comingWindow(Instant.now(), ZoneId.systemDefault())
        val next = nextMeeting(read("$org/integrations/calendar/events?from=$from&to=$until").getJSONArray("events").rows(::comingOf), Instant.now()) ?: return null
        // The meeting stands without what was left open, when that does not come.
        val brief = try {
            briefOf(JSONObject().put("event", invites[next.key]))
        } catch (error: Exception) {
            said(error)
            null
        }
        return Ahead(next, brief)
    }

    override suspend fun brief(of: MeetingRow): Brief? {
        val invite = invites[of.id]
        if (invite == null && !namedByHand(of.title)) return null
        return briefOf(JSONObject().put("pageId", of.pageId).apply { if (invite != null) put("event", invite) else put("title", of.title) })
    }

    override suspend fun notepad(of: Coming): PageRow {
        fun page(one: JSONObject) = PageRow(one.getString("pageId"), titled(one.text("title")), null, Instant.now())
        val there = call("GET", "$org/meetings?calendarEvent=${URLEncoder.encode(of.key, "UTF-8")}").getJSONArray("meetings").rows { it }
        there.firstOrNull { one -> one.optJSONObject("calendarEvent")?.let { "${it.optString("provider")}:${it.optString("eventId")}" } == of.key }?.let { return page(it) }
        return page(call("POST", "$org/meetings", JSONObject().put("title", of.title).put("calendarEvent", invites[of.key])).getJSONObject("meeting"))
    }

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

    /** The meeting that is being recorded now: `Recording` sends its sound. */
    @Volatile private var recorded: String? = null

    override fun listening(meeting: String) {
        recorded = meeting
        kept.listen(meeting)
    }

    override fun keepChunk(meeting: String, chunk: Chunk) = kept.keep(meeting, chunk)

    override suspend fun sendChunk(meeting: String, chunk: Chunk) {
        try {
            // The microphone alone: who spoke is told apart by the voices, from the whole of it.
            send("PUT", "$org/meetings/$meeting/audio/${chunk.seq}?sources=1", chunk.bytes, "audio/webm", mapOf("x-audio-duration-ms" to "${chunk.durationMs}"))
        } catch (error: ApiError) {
            if (recordingEnded(error.code, error.detail) != null) silence(meeting) else if (answerOf(error.status) == Answer.Refused) kept.drop(meeting, chunk.seq)
            throw error
        }
        kept.drop(meeting, chunk.seq)
    }

    override suspend fun stopMeeting(meeting: String) {
        try {
            call("POST", "$org/meetings/$meeting/stop", JSONObject().put("day", LocalDate.now().toString()))
        } catch (error: ApiError) {
            if (answerOf(error.status) == Answer.Refused) silence(meeting)
            throw error
        }
        silence(meeting)
    }

    private fun silence(meeting: String) {
        kept.silence(meeting)
        if (recorded == meeting) recorded = null
        count()
    }

    /** A recording that the app was closed in: the rest of its sound goes, then its end. Answers what to tell the person. */
    private suspend fun sendSound(): List<String> {
        val news = mutableListOf<String>()
        for (meeting in kept.meetings()) if (meeting != recorded) try {
            for (seq in kept.chunks(meeting)) kept.chunk(meeting, seq)?.let { chunk ->
                try {
                    sendChunk(meeting, chunk)
                } catch (error: ApiError) {
                    if (answerOf(error.status) != Answer.Refused) return news
                    // Never dropped without a word.
                    val why = recordingEnded(error.code, error.detail) ?: "Part of a recording from before was not taken: the meeting was already over."
                    if (why !in news) news += why
                }
            }
            if (meeting in kept.meetings()) {
                stopMeeting(meeting)
                news += "A recording from before is with the server now. It is being written out."
            }
        } catch (_: IOException) {
            return news
        } catch (error: ApiError) {
            if (answerOf(error.status) != Answer.Refused) return news
        }
        return news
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
        val all = read("$org/databases/$id").getJSONObject("database")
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
        val got = read("$org/databases/$database/query", "POST", asked)
        val related = got.optJSONObject("related")
        val changes = kept.ops.filter { it.act == Act.Set }
        return Rows(
            got.getJSONArray("rows").rows { one ->
                val values = one.getJSONObject("values")
                // What was set here and is not sent yet.
                for (op in changes) if (op.page == one.getString("id")) op.body?.let(::JSONObject)?.let { set -> for (key in set.keys()) values.put(key, set.get(key)) }
                DataRow(one.getString("id"), one.getString("title"), one.text("icon"), values.keys().asSequence().mapNotNull { key -> valueOf(values.opt(key))?.let { key to it } }.toMap())
            },
            got.text("nextCursor"),
            related?.keys()?.asSequence()?.associateWith { titled(related.getJSONObject(it).text("title")) }.orEmpty(),
        )
    }

    override suspend fun setValue(row: String, property: Property, value: Value?) {
        change(Act.Set, row, property.name, "PATCH", "$org/pages/$row/values", JSONObject().put(property.id, jsonOf(value)))
    }

    override suspend fun addRow(database: String, title: String, values: Map<Property, Value>) {
        call("POST", "$org/databases/$database/rows", JSONObject().put("title", title).put("values", JSONObject(values.entries.associate { it.key.id to jsonOf(it.value) })))
    }

    override suspend fun rename(name: String?) {
        call("PATCH", "/v1/auth/profile", JSONObject().put("displayName", name ?: JSONObject.NULL))
        account = account.copy(displayName = name)
        phone.session?.let { phone.session = Session(it.token, it.user, it.org, it.slug, account) }
    }

    override suspend fun members() = call("GET", "$org/members").getJSONArray("members").rows { it }.filter { it.optString("subjectType") == "user" }.map { one ->
        val role = one.optJSONArray("roles")?.rows { it }?.firstOrNull { it.optString("scopeKind") == "organization" }?.text("role") ?: "member"
        Member(one.getString("id"), one.text("displayName") ?: one.text("email") ?: "Someone", one.text("email"), role.replace('_', ' ').replaceFirstChar { it.uppercase() })
    }

    override suspend fun habits() = call("GET", "$org/meeting-prefs").getJSONObject("prefs").let { Habits(it.optBoolean("autoEnhance"), it.optBoolean("hideNumbers"), it.text("noticeText")) }

    override suspend fun keep(habits: Habits) {
        call("PATCH", "$org/meeting-prefs", JSONObject().put("autoEnhance", habits.writeNotes).put("hideNumbers", habits.hideNumbers).put("noticeText", habits.notice ?: JSONObject.NULL))
    }

    override suspend fun trashed() = read("$org/trash?limit=100").getJSONArray("pages").rows { page(it) }.with(kept.ops, listOf(Act.Trash), listOf(Act.Restore), { it.id }, ::rowOf)

    override suspend fun signOut() {
        try {
            call("POST", "/v1/auth/logout")
        } finally {
            token = null
            withContext(NonCancellable + Dispatchers.IO) {
                end()
                phone.wipe()
            }
        }
    }

    override suspend fun readInbox(id: String) {
        call("PATCH", "$org/inbox/$id", JSONObject().put("read", true))
    }

    private fun meetingOf(from: JSONObject) = MeetingRow(
        from.getString("id"), from.getString("pageId"), titled(from.text("title")), from.getString("state"), Instant.parse(from.text("startedAt") ?: from.getString("createdAt")), from.text("notesAt") != null,
        from.getString("state") == "idle" && mayStillBe(from.optJSONObject("calendarEvent")?.text("endsAt")?.let(Instant::parse), Instant.parse(from.getString("createdAt")), Instant.now()),
    )

    private fun verdictOf(check: JSONObject) = check.optJSONObject("rule")?.let { Verdict(it.getString("ruleId"), it.getString("action"), it.text("message"), it.getString("version")) }

    override suspend fun inbox() = read("$org/inbox?filter=all").getJSONArray("items").rows {
        InboxRow(it.getString("id"), it.getString("pageId"), titled(it.text("pageTitle")), it.getString("kind"), it.optString("snippet"), Instant.parse(it.getString("createdAt")), it.text("readAt") == null, it.text("commentId") != null)
    }

    override suspend fun search(words: String) = try {
        call("GET", "$org/search?q=${URLEncoder.encode(words, "UTF-8")}").getJSONArray("results").rows {
            // The matched words come between two control characters.
            Hit(page(it.getJSONObject("page")), it.optString("snippet").filter { letter -> letter >= ' ' })
        }
    } catch (_: IOException) {
        // Without a connection, by their names.
        library().filter { it.title.contains(words.trim(), ignoreCase = true) }.map { Hit(it, "") }
    }

    /** Made here, so it works without a connection: its id, and its first bytes, are the ones the server would make. */
    override suspend fun create(title: String, words: String): PageRow {
        val id = "pg_" + "${UUID.randomUUID()}".replace("-", "")
        val now = System.currentTimeMillis()
        withContext(Dispatchers.IO) {
            val doc = PageDoc.open(seed(id)!!, SCHEMA_VERSION.toUInt())
            val first = doc.stateVector()
            if (words.isNotBlank()) Editor(doc).write(words)
            kept.keep(KeptPage(id, titled(title), doc.state(), first, SCHEMA_VERSION, "", now, words.isNotBlank()))
        }
        change(Act.Create, id, title, "POST", "$org/pages", JSONObject().put("id", id).put("title", title))
        return PageRow(id, titled(title), null, Instant.ofEpochMilli(now))
    }

    override suspend fun favorite(page: String, on: Boolean) = change(if (on) Act.Star else Act.Unstar, page, titleOf(page), if (on) "PUT" else "DELETE", "$org/favorites/$page")
    override suspend fun trash(page: String) = change(Act.Trash, page, titleOf(page), "DELETE", "$org/pages/$page")
    override suspend fun restore(page: String) = change(Act.Restore, page, titleOf(page), "POST", "$org/pages/$page/restore")

    private suspend fun titleOf(page: String): String = withContext(Dispatchers.IO) {
        for ((question, list) in listOf(library to "pages", "$org/trash?limit=100" to "pages")) {
            kept.answer(question)?.let(::JSONObject)?.getJSONArray(list)?.rows { it }?.firstOrNull { it.getString("id") == page }?.let { return@withContext titled(it.text("title")) }
        }
        kept.page(page)?.title.orEmpty()
    }

    /** The page as the server has it. */
    suspend fun state(page: String): ByteArray = call("GET", "$org/pages/$page/doc").getString("state").decoded()

    /** From the server, with what was written here and is not there yet; without a connection, as this phone has it. */
    override suspend fun open(page: PageRow): EditorModel {
        opened[page.id]?.takeIf { it.owes }?.let { return it }
        val mine = withContext(Dispatchers.IO) { kept.page(page.id) }
        val got = if (mine != null && kept.ops.any { it.act == Act.Create && it.page == page.id }) null else try {
            call("GET", "$org/pages/${page.id}/doc")
        } catch (error: Exception) {
            if (error is ApiError && answerOf(error.status) == Answer.Refused) {
                withContext(Dispatchers.IO) { putAside(page.id) }
                count()
            }
            if (mine == null || error !is IOException && !(error is ApiError && answerOf(error.status) == Answer.Later)) throw error
            null
        }
        val version = got?.getInt("schemaVersion") ?: mine!!.version
        val doc = PageDoc.open(got?.getString("state")?.decoded() ?: mine!!.state, version.toUInt())
        val sent = if (got != null) doc.stateVector() else mine!!.sent
        val owes = mine?.unsent == true
        if (owes && got != null) doc.apply(mine!!.state)
        val home = Home(this, page.id, page.title, version, if (got != null) "${page.updatedAt}" else mine!!.seen)
        home.keep(doc.state(), sent, owes)
        return EditorModel(doc, home, sent, owes).also {
            if (opened.size > 50) opened.values.removeAll { one -> !one.owes }
            opened[page.id] = it
        }
    }

    suspend fun keep(page: KeptPage) {
        withContext(Dispatchers.IO) { kept.keep(page) }
        count()
    }

    /** Sends a change; answers what the server has that this phone lacks. */
    suspend fun save(page: String, update: ByteArray, stateVector: ByteArray, schemaVersion: Int): ByteArray {
        // The page itself comes first, when it was made here.
        if (kept.ops.any { it.act == Act.Create && it.page == page }) {
            send()
            if (kept.ops.any { it.act == Act.Create && it.page == page }) throw IOException("The page is not made yet")
        }
        try {
            return call("POST", "$org/pages/$page/doc", JSONObject().put("update", update.encoded()).put("stateVector", stateVector.encoded()).put("schemaVersion", schemaVersion))
                .getString("update").decoded()
        } catch (error: ApiError) {
            // Others are writing in it at this moment: the server asks for the same again, in a while.
            if (error.status == 409 && error.code == "conflict") throw IOException("The page is being written by others")
            if (answerOf(error.status) == Answer.Refused && error.code != TOO_NEW) {
                withContext(Dispatchers.IO) { putAside(page) }
                count()
            }
            throw error
        }
    }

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
        if (ended) throw ApiError(401, "ended", "")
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
            reach = if (status == 401 && signedIn) Reach.Out else Reach.On
            val text = (if (status < 400) connection.inputStream else connection.errorStream)?.bufferedReader()?.readText().orEmpty()
            val answer = runCatching { JSONObject(text) }.getOrDefault(JSONObject())
            if (status >= 400) {
                val error = answer.optJSONObject("error")
                throw ApiError(status, error?.optString("code").orEmpty(), error?.optString("message").orEmpty(), error?.optJSONObject("details")?.optJSONObject("rule")?.text("message"))
            }
            answer.optJSONObject("data") ?: JSONObject()
        } catch (error: IOException) {
            reach = Reach.Off
            throw error
        } finally {
            connection.disconnect()
        }
    }
}

/** The server's no to a page written by a newer app: it stays here until this one is newer too. */
const val TOO_NEW = "schema_too_new"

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
fun JSONObject.text(name: String): String? = if (isNull(name)) null else optString(name)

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
