package ai.sourceplane.keeper

import android.content.Context
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.Base64
import java.util.UUID
import keeper.document.Chunk
import keeper.document.PageDoc
import keeper.editor.Refused
import keeper.frame.Brief
import keeper.frame.Coming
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import org.json.JSONObject

data class Account(val workspace: String, val displayName: String?, val email: String?)

data class PageRow(val id: String, val title: String, val icon: String?, val updatedAt: Instant, val under: String? = null, val kind: String = "page")

data class MeetingRow(val id: String, val pageId: String, val title: String, val state: String, val at: Instant, val notes: Boolean, /** Not recorded, and it may still be to come. */ val coming: Boolean = false)

data class InboxRow(val id: String, val pageId: String, val pageTitle: String, val kind: String, val snippet: String, val at: Instant, val unread: Boolean, /** It is said in a comment. */ val comment: Boolean = false)

data class Hit(val page: PageRow, val snippet: String)

data class ChatRow(val id: String, val title: String, val at: Instant)

/** A question that was taken, and the answer that is being written. */
class Asked(val chat: String, val question: Talk, val answer: Talk)

/** Is there a connection: yes, no, or the server wants the person to sign in again. */
enum class Reach { On, Off, Out }

/** Where the app's pages come from: Keeper's test copy, or a sample that stays on the phone. */
interface Source {
    val account: Account
    val reach: Reach
    /** How much was done here that the server has not got. */
    val waiting: Int
    /** Sends what waits and brings what is worth having here; answers what to tell the person. */
    suspend fun sync(): List<String>
    /** What the server did not take. */
    fun refused(): List<Refused>
    fun forget(one: Refused)
    /** Another takes its place: nothing more is written here. */
    fun end() = Unit
    suspend fun library(): List<PageRow>
    suspend fun favorites(): List<PageRow>
    suspend fun meetings(): List<MeetingRow>
    suspend fun inbox(): List<InboxRow>
    suspend fun search(words: String): List<Hit>
    suspend fun create(title: String, words: String): PageRow
    suspend fun favorite(page: String, on: Boolean)
    suspend fun trash(page: String)
    suspend fun restore(page: String)
    suspend fun open(page: PageRow): EditorModel
    suspend fun chats(): List<ChatRow>
    suspend fun chat(id: String): List<Talk>
    /** In `chat`, or a new one: about one page, or everything the person can open. */
    suspend fun ask(chat: String?, words: String, page: String?): Asked
    /** The answer being written, until it is over or the connection is lost. */
    fun follow(chat: String): Flow<Live>
    suspend fun stop(chat: String)
    /** What a recording is made with. */
    fun microphone(context: Context): Microphone
    /** A meeting, and its page, to record now. */
    suspend fun startMeeting(): MeetingRow
    /** The workspace's rule for it, when one applies. */
    suspend fun recordingRule(meeting: String): Verdict?
    /** The person read `rule` and confirms it; answers the rule that still applies. */
    suspend fun confirmRule(meeting: String, rule: Verdict): Verdict?
    /** What to tell the people who are recorded, with a link to see and stop it. */
    suspend fun recordingNotice(meeting: String): String
    /** The microphone is open for this meeting: from here its sound is kept until the server has it. */
    fun listening(meeting: String)
    fun keepChunk(meeting: String, chunk: Chunk)
    suspend fun sendChunk(meeting: String, chunk: Chunk)
    suspend fun stopMeeting(meeting: String)
    suspend fun meeting(id: String): MeetingRow
    /** The next meeting in the person's calendar; null without one. */
    suspend fun ahead(): Ahead?
    /** The page to write in at that meeting, made when it is not there yet. */
    suspend fun notepad(of: Coming): PageRow
    /** What was left open for a meeting that is still to come. */
    suspend fun brief(of: MeetingRow): Brief?
    /** Has the notes written into the meeting's page. */
    suspend fun writeNotes(meeting: String)
    suspend fun comments(page: String): List<Discussion>
    /** On a block, or in the discussion `answers`. */
    suspend fun comment(page: String, block: String, words: String, answers: String?)
    suspend fun resolve(page: String, discussion: String, on: Boolean)
    suspend fun people(): List<Person>
    suspend fun readInbox(id: String)
    suspend fun access(page: String): Access
    suspend fun share(page: String, change: Change)
    /** Its public address, when it has one. */
    suspend fun published(page: String): String?
    suspend fun publish(page: String, on: Boolean)
    /** Where the website has it, for who can open it. */
    fun address(page: String): String?
    suspend fun database(id: String): Database
    /** The view's rows from `cursor` on; `days`: only those whose date property has one of these. */
    suspend fun rows(database: String, view: DataView, cursor: String?, days: Triple<String, LocalDate, LocalDate>?): Rows
    suspend fun setValue(row: String, property: Property, value: Value?)
    suspend fun addRow(database: String, title: String, values: Map<Property, Value>)
    /** The person's own name, for everyone in the workspace. */
    suspend fun rename(name: String?)
    suspend fun members(): List<Member>
    suspend fun habits(): Habits
    suspend fun keep(habits: Habits)
    suspend fun trashed(): List<PageRow>
    suspend fun signOut()
}

/** Invented pages, to try the app without an account. What is written stays until the app closes. */
class Sample(context: Context) : Source {
    override var account = Account("Example workspace", "Ada Example", null)
        private set
    private var habits = Habits(false, true, null)
    override val reach = Reach.On
    override val waiting = 0
    override suspend fun sync() = emptyList<String>()
    override fun refused() = emptyList<Refused>()
    override fun forget(one: Refused) = Unit

    override suspend fun rename(name: String?) {
        account = account.copy(displayName = name)
    }

    override suspend fun members() = listOf(Member(ada.id, account.displayName ?: "Ada Example", ada.email, "Owner"), Member(grace.id, grace.name, grace.email, "Builder"))
    override suspend fun habits() = habits
    override suspend fun keep(habits: Habits) {
        this.habits = habits
    }
    override suspend fun trashed() = gone.values.toList()
    override suspend fun signOut() = Unit
    private val fixtures = JSONObject(context.assets.open("documents.json").bufferedReader().readText())
    private val now = Instant.now()
    private fun page(id: String, title: String, icon: String?, hours: Long, under: String? = null) = PageRow(id, title, icon, now.minus(hours, ChronoUnit.HOURS), under)
    private var pages = listOf(
        page(EVERY, "Every kind of block", "🧱", 0),
        page("onboarding", "Onboarding plan", "🌱", 3, "Product"),
        page("weekly", "Weekly review", null, 26),
        page("research", "What people ask for", "🔎", 60, "Product"),
        page("reading", "Reading list", "📚", 24 * 5),
        page("trip", "Trip ideas", "🧭", 24 * 12),
        page("budget", "Budget, second draft", null, 24 * 40, "Team"),
        page("tasks", "Launch tasks", "🚀", 24 * 6).copy(kind = "database"),
    )
    private var starred = setOf("onboarding", "reading")
    private var gone = mapOf<String, PageRow>()
    private val open = mutableMapOf<String, EditorModel>()

    override suspend fun library() = pages
    override suspend fun favorites() = pages.filter { it.id in starred }
    private var met = listOf(
        MeetingRow("m1", "weekly", "Weekly review", "ready", now.minus(2, ChronoUnit.HOURS), true),
        MeetingRow("m2", "research", "Call with a customer", "ready", now.minus(27, ChronoUnit.HOURS), false),
        MeetingRow("m3", "onboarding", "Planning", "ready", now.minus(24 * 4, ChronoUnit.HOURS), true),
    )

    override suspend fun meetings() = met
    override suspend fun meeting(id: String) = met.first { it.id == id }

    private val next = LocalDate.now().plusDays(1).atTime(10, 30).atZone(ZoneId.systemDefault()).toInstant().let { Coming("sample:1", "Catch-up with Grace", it, it.plus(30, ChronoUnit.MINUTES), listOf("Grace Example")) }
    private val reminder: Brief get() {
        val at = now.minus(4, ChronoUnit.DAYS).toString()
        fun said(words: String) = Brief.Said(words, "onboarding", "Onboarding plan", at)
        return Brief(
            people = listOf(Brief.Invited(grace.name, grace.email.orEmpty(), null, null)),
            promised = listOf(said("Send Grace the second draft"), said("Book a room for the first day")),
            questions = listOf(said("Who writes the welcome letter?")),
            unfinished = listOf(Brief.Draft("reading", "Reading list", "2 boxes to tick")),
            lastTime = Brief.Last("onboarding", "Onboarding plan", at, listOf("The first week has no meetings")),
        )
    }

    override suspend fun ahead() = Ahead(next, reminder)
    override suspend fun brief(of: MeetingRow) = reminder

    override suspend fun notepad(of: Coming): PageRow {
        met.firstOrNull { it.id == of.key }?.let { there -> pages.firstOrNull { it.id == there.pageId } }?.let { return it }
        val made = create(of.title, "")
        met = listOf(MeetingRow(of.key, made.id, made.title, "idle", of.from, false, coming = true)) + met
        return made
    }

    override fun microphone(context: Context) = SampleMicrophone()
    override suspend fun recordingRule(meeting: String): Verdict? = null
    override suspend fun confirmRule(meeting: String, rule: Verdict): Verdict? = null
    override suspend fun recordingNotice(meeting: String) = noticeText(null, null, null)

    /** How much of each meeting came here, in milliseconds: nothing leaves the phone. */
    val heard = mutableMapOf<String, Long>()

    override suspend fun startMeeting(): MeetingRow {
        val made = create("New meeting", "")
        return MeetingRow(UUID.randomUUID().toString(), made.id, made.title, "recording", Instant.now(), false).also { met = listOf(it) + met }
    }

    override fun listening(meeting: String) = Unit
    override fun keepChunk(meeting: String, chunk: Chunk) = Unit
    override suspend fun sendChunk(meeting: String, chunk: Chunk) {
        heard[meeting] = (heard[meeting] ?: 0) + chunk.durationMs.toLong()
    }

    override suspend fun stopMeeting(meeting: String) {
        met = met.map { if (it.id == meeting) it.copy(state = "ready") else it }
    }

    override suspend fun writeNotes(meeting: String) {
        val of = meeting(meeting)
        val page = open(pages.first { it.id == of.pageId })
        page.editor.typed("first", "These are sample notes: nothing was heard, so there is nothing to write.", 0)
        met = met.map { if (it.id == meeting) it.copy(notes = true) else it }
    }

    private val ada = Person("usr_" + "a".repeat(32), "Ada Example", "ada@example.com")
    private val grace = Person("usr_" + "b".repeat(32), "Grace Example", "grace@example.com")
    private val said = mutableMapOf(
        "onboarding" to listOf(Discussion("c1", "first", false, listOf(Comment("c1", grace.id, "@[${ada.id}] can you look at the second step?", now.minus(40, ChronoUnit.MINUTES))))),
    )

    override suspend fun people() = listOf(ada, grace)
    override suspend fun comments(page: String) = said[page].orEmpty()

    override suspend fun comment(page: String, block: String, words: String, answers: String?) {
        val made = Comment(UUID.randomUUID().toString(), ada.id, words, Instant.now())
        val all = said[page].orEmpty()
        said[page] = if (answers == null) all + Discussion(made.id, block, false, listOf(made))
        else all.map { if (it.id == answers) it.copy(comments = it.comments + made, count = it.count + 1) else it }
    }

    override suspend fun resolve(page: String, discussion: String, on: Boolean) {
        said[page] = said[page].orEmpty().map { if (it.id == discussion) it.copy(resolved = on) else it }
    }

    private val stage = Property("p1", "Stage", "status", listOf(Option("o1", "To do", "gray"), Option("o2", "Doing", "blue"), Option("o3", "Done", "green")))
    private val due = Property("p2", "Due", "date")
    private val tasks = Database(
        "tasks", "Launch tasks",
        listOf(
            stage, due, Property("p3", "Who", "person"), Property("p4", "Price", "number", format = "currency"),
            Property("p5", "Tags", "multi_select", listOf(Option("t1", "Paper", "red"), Option("t2", "Web", "purple"))), Property("p6", "Paid", "checkbox"), Property("p7", "Link", "url"),
        ),
        listOf(DataView("v1", "All", "table"), DataView("v2", "Board", "board"), DataView("v3", "Names", "list", listOf("p2", "p5")), DataView("v4", "Month", "calendar"), DataView("v5", "Chart", "chart")),
    )
    private fun daysOn(days: Long) = Value.Day(LocalDate.now().plusDays(days).toString())
    private var lines = listOf(
        DataRow("r1", "Print the poster", null, mapOf("p1" to Value.Words("o2"), "p2" to daysOn(0), "p3" to Value.Many(listOf(ada.id)), "p4" to Value.Number(240.0), "p5" to Value.Many(listOf("t1")))),
        DataRow("r2", "Write the page", null, mapOf("p1" to Value.Words("o1"), "p2" to daysOn(3), "p3" to Value.Many(listOf(grace.id)), "p5" to Value.Many(listOf("t2")))),
        DataRow("r3", "Pick the name", null, mapOf("p1" to Value.Words("o3"), "p6" to Value.Flag(true))),
    )

    override suspend fun database(id: String) = tasks

    override suspend fun rows(database: String, view: DataView, cursor: String?, days: Triple<String, LocalDate, LocalDate>?) =
        Rows(if (days == null) lines else lines.filter { it.values[days.first] is Value.Day }, null)

    override suspend fun setValue(row: String, property: Property, value: Value?) {
        lines = lines.map { if (it.id == row) it.copy(values = if (value == null) it.values - property.id else it.values + (property.id to value)) else it }
    }

    override suspend fun addRow(database: String, title: String, values: Map<Property, Value>) {
        lines = lines + DataRow(UUID.randomUUID().toString(), title, null, values.mapKeys { it.key.id })
    }

    private val doors = mutableMapOf<String, Access>()
    private val public = mutableSetOf<String>()

    override suspend fun access(page: String) = doors.getOrPut(page) { Access(true, false, null, listOf(Grant("own", Who.Member(ada.id), Role.Full))) }

    override suspend fun share(page: String, change: Change) {
        val now = access(page)
        doors[page] = when (change) {
            Change.Close -> now.copy(closed = true)
            Change.Open -> now.copy(closed = false, grants = now.grants.filter { it.who !is Who.Everyone })
            is Change.Take -> now.copy(grants = now.grants.filter { it.id != change.grant })
            is Change.Give -> now.copy(grants = now.grants.filter { it.who != change.who } + Grant(UUID.randomUUID().toString(), change.who, change.role))
        }
    }

    /** Nothing goes on the web from here: the address is an example. */
    override suspend fun published(page: String) = if (page in public) "https://example.com/s/sample" else null

    override suspend fun publish(page: String, on: Boolean) {
        if (on) public += page else public -= page
    }

    override fun address(page: String): String? = null

    private val read = mutableSetOf<String>()

    override suspend fun readInbox(id: String) {
        read += id
    }

    override suspend fun inbox() = listOf(
        InboxRow("i1", "onboarding", "Onboarding plan", "mention", "Can you look at the second step?", now.minus(40, ChronoUnit.MINUTES), "i1" !in read, true),
        InboxRow("i2", "budget", "Budget, second draft", "reply", "Changed, thank you.", now.minus(30, ChronoUnit.HOURS), false),
    )

    override suspend fun search(words: String) = pages.filter { it.title.contains(words.trim(), ignoreCase = true) }.map { Hit(it, "") }

    override suspend fun create(title: String, words: String): PageRow {
        val made = PageRow(UUID.randomUUID().toString(), title.ifBlank { "Untitled" }, null, Instant.now())
        pages = listOf(made) + pages
        if (words.isNotEmpty()) open(made).editor.typed("first", words, words.length)
        return made
    }

    override suspend fun favorite(page: String, on: Boolean) {
        starred = if (on) starred + page else starred - page
    }

    override suspend fun trash(page: String) {
        gone = gone + pages.filter { it.id == page }.associateBy { it.id }
        pages = pages.filter { it.id != page }
    }

    override suspend fun restore(page: String) {
        val back = gone[page] ?: return
        gone = gone - page
        pages = (pages + back).sortedByDescending { it.updatedAt }
    }

    override suspend fun open(page: PageRow) = open.getOrPut(page.id) {
        val state = if (page.id == EVERY) fixtures.getJSONArray("documents").getJSONObject(0).getString("state") else EMPTY
        EditorModel(PageDoc.open(Base64.getDecoder().decode(state), fixtures.getInt("schemaVersion").toUInt()), null)
    }

    private class Chat(val row: ChatRow, var talks: List<Talk>, val page: String?)

    private var chats = listOf<Chat>()

    override suspend fun chats() = chats.map { it.row }
    override suspend fun chat(id: String) = chats.first { it.row.id == id }.talks

    override suspend fun ask(chat: String?, words: String, page: String?): Asked {
        val into = chats.firstOrNull { it.row.id == chat } ?: Chat(ChatRow(UUID.randomUUID().toString(), words, Instant.now()), emptyList(), page).also { chats = listOf(it) + chats }
        val question = Talk(UUID.randomUUID().toString(), true, words, Going.Done)
        val answer = Talk(UUID.randomUUID().toString(), false, "", Going.Running)
        into.talks += listOf(question, answer)
        return Asked(into.row.id, question, answer)
    }

    /** No one is asked: it compares the question with the titles, and says so. */
    override fun follow(chat: String): Flow<Live> = flow {
        val into = chats.first { it.row.id == chat }
        val answer = into.talks.last()
        fun keep(talk: Talk): Live {
            into.talks = into.talks.dropLast(1) + talk
            return Live.Whole(talk)
        }
        emit(keep(answer.copy(looking = "Looking at the titles")))
        delay(300)
        val asked = into.talks[into.talks.size - 2].words.lowercase().split(Regex("""\W+""")).filter { it.length > 3 }
        val fit = pages.filter { page -> if (into.page != null) page.id == into.page else asked.any { it in page.title.lowercase() } }
        val words = if (fit.isEmpty()) "These are sample pages, so I only look at titles. None fits your question." else "These are sample pages, so I only look at titles. This fits:\n\n" + fit.withIndex().joinToString("\n") { (i, page) -> "- **${page.title}** [${i + 1}]" }
        for (word in words.split(Regex("(?<= )"))) {
            if (into.talks.last().going != Going.Running) return@flow
            into.talks = into.talks.dropLast(1) + into.talks.last().let { it.copy(words = it.words + word, looking = null, open = true) }
            emit(Live.More(answer.id, word))
            delay(40)
        }
        emit(keep(answer.copy(words = words, going = Going.Done, found = fit.withIndex().map { (i, page) -> Found(i + 1, page.id, page.title) })))
    }

    override suspend fun stop(chat: String) {
        chats.first { it.row.id == chat }.let { it.talks = it.talks.dropLast(1) + it.talks.last().copy(going = Going.Stopped, looking = null) }
    }

    companion object {
        const val EVERY = "every"
        private const val EMPTY = "AQcHAAcBCGRvY3VtZW50AwpibG9ja0dyb3VwBwAHAAMOYmxvY2tDb250YWluZXIHAAcBAwlwYXJhZ3JhcGgoAAcBAmlkAXcFZmlyc3QoAAcCD2JhY2tncm91bmRDb2xvcgF3B2RlZmF1bHQoAAcCCXRleHRDb2xvcgF3B2RlZmF1bHQoAAcCDXRleHRBbGlnbm1lbnQBdwRsZWZ0AA=="
    }
}
