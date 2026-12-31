package ai.sourceplane.keeper

import android.content.Context
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.Base64
import java.util.UUID
import keeper.document.PageDoc
import org.json.JSONObject

data class Account(val workspace: String, val displayName: String?, val email: String?)

data class PageRow(val id: String, val title: String, val icon: String?, val updatedAt: Instant, val under: String? = null, val kind: String = "page")

data class MeetingRow(val id: String, val pageId: String, val title: String, val state: String, val at: Instant, val notes: Boolean)

data class InboxRow(val id: String, val pageId: String, val pageTitle: String, val kind: String, val snippet: String, val at: Instant, val unread: Boolean)

data class Hit(val page: PageRow, val snippet: String)

/** Where the app's pages come from: Keeper's test copy, or a sample that stays on the phone. */
interface Source {
    val account: Account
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
}

/** Invented pages, to try the app without an account. What is written stays until the app closes. */
class Sample(context: Context) : Source {
    override val account = Account("Example workspace", "Ada Example", null)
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
    )
    private var starred = setOf("onboarding", "reading")
    private var gone = mapOf<String, PageRow>()
    private val open = mutableMapOf<String, EditorModel>()

    override suspend fun library() = pages
    override suspend fun favorites() = pages.filter { it.id in starred }
    override suspend fun meetings() = listOf(
        MeetingRow("m1", "weekly", "Weekly review", "ready", now.minus(2, ChronoUnit.HOURS), true),
        MeetingRow("m2", "research", "Call with a customer", "ready", now.minus(27, ChronoUnit.HOURS), false),
        MeetingRow("m3", "onboarding", "Planning", "ready", now.minus(24 * 4, ChronoUnit.HOURS), true),
    )

    override suspend fun inbox() = listOf(
        InboxRow("i1", "onboarding", "Onboarding plan", "mention", "Can you look at the second step?", now.minus(40, ChronoUnit.MINUTES), true),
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

    companion object {
        const val EVERY = "every"
        private const val EMPTY = "AQcHAAcBCGRvY3VtZW50AwpibG9ja0dyb3VwBwAHAAMOYmxvY2tDb250YWluZXIHAAcBAwlwYXJhZ3JhcGgoAAcBAmlkAXcFZmlyc3QoAAcCD2JhY2tncm91bmRDb2xvcgF3B2RlZmF1bHQoAAcCCXRleHRDb2xvcgF3B2RlZmF1bHQoAAcCDXRleHRBbGlnbm1lbnQBdwRsZWZ0AA=="
    }
}
