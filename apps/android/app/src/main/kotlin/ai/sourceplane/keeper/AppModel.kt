package ai.sourceplane.keeper

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import java.time.Instant
import java.time.ZoneId
import keeper.document.DocException
import keeper.editor.Refused
import keeper.frame.BriefGroup
import keeper.frame.BriefRow
import keeper.frame.Place
import keeper.frame.noteOf
import keeper.frame.whole
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex

enum class Screen(val title: String, val place: Place?) {
    Home("Home", Place.Home), Meetings("Meetings", Place.Meetings), Ask("Ask", Place.Ask), Pages("All pages", null), Inbox("Inbox", null), Settings("Settings", null)
}

/** A list from the source: the last one stays while a new one is on its way, or when it does not come. */
class Shelf<T>(private val read: suspend () -> List<T>) {
    var rows by mutableStateOf<List<T>?>(null)
    var problem by mutableStateOf<String?>(null)
        private set

    suspend fun load() {
        try {
            rows = read()
            problem = null
        } catch (error: Exception) {
            problem = said(error)
        }
    }
}

/** Says what went wrong, or passes on what is not the network's or the server's doing. */
fun said(error: Exception): String = when {
    error is ApiError && error.code == "sign_in_paused" -> "Too many tries. Wait an hour and try again."
    error is ApiError && error.message?.isNotBlank() == true -> error.message!!
    error is ApiError -> "The server said no (${error.status})."
    error is java.io.IOException -> "No connection. Check the internet and try again."
    error is DocException || error is org.json.JSONException -> "This could not be read."
    else -> throw error
}

class OpenPage(val row: PageRow, val model: EditorModel, val under: OpenPage?)

/** A line at the foot for a moment, with one thing to press. */
class Notice(val words: String, val button: String? = null, val act: () -> Unit = {})

class AppModel(val source: Source, private val onLeft: () -> Unit = {}) : ViewModel() {
    var screen by mutableStateOf(Screen.Home)
        private set
    var page by mutableStateOf<OpenPage?>(null)
        private set
    /** The database that is open, under `page` when one of its rows is. */
    var base by mutableStateOf<Base?>(null)
        private set
    var writing by mutableStateOf(false)
    var notice by mutableStateOf<Notice?>(null)
    val library = Shelf { source.library() }
    val favorites = Shelf { source.favorites() }
    val meetings = Shelf { source.meetings() }
    val inbox = Shelf { source.inbox() }
    /** The next meeting, for Home: none or one. */
    val ahead = Shelf { listOfNotNull(source.ahead()) }
    private var lookedAhead = 0L
    private var before by mutableStateOf<Reminder?>(null)
    private var reminding: Job? = null
    val asking = Asking(source, viewModelScope)
    val recording = Recording(source, viewModelScope, onStarted = { made ->
        // Its page is there to write in while it is recorded.
        attempt {
            library.load()
            open(PageRow(made.pageId, made.title, null, made.at))
        }
    }, onEnded = ::follow)
    val comments = Comments(source, viewModelScope)
    val sharing = Sharing(source, viewModelScope)
    /** The sheet to write a question in. */
    var wondering by mutableStateOf(false)

    /** Writing that the server did not take. */
    var refused by mutableStateOf(source.refused())
        private set
    private val syncing = Mutex()

    init {
        refresh()
        viewModelScope.launch { keepUp() }
    }

    fun refresh() {
        refused = source.refused()
        for (shelf in listOf(meetings, inbox, asking.earlier)) viewModelScope.launch { shelf.load() }
        // The calendar is somebody else's: not asked each time Home is opened.
        if (screen == Screen.Home && System.currentTimeMillis() - lookedAhead > 60_000) {
            lookedAhead = System.currentTimeMillis()
            viewModelScope.launch { ahead.load() }
        }
        viewModelScope.launch {
            library.load()
            favorites.load()
            catchUp()
        }
        if (screen == Screen.Settings) for (shelf in listOf(members, habits, trashed)) viewModelScope.launch { shelf.load() }
    }

    fun go(to: Screen) {
        page = null
        base = null
        screen = to
        refresh()
    }

    /** `inside`: from a page, which Back returns to. */
    fun open(row: PageRow) = attempt {
        if (row.kind == "database") {
            page = null
            base = Base(source, viewModelScope, row)
            return@attempt
        }
        page = opened(row)
    }

    /** What the inbox tells of is read then; one that was said in a comment shows the comments. */
    fun open(row: InboxRow) = attempt {
        val of = library.rows?.firstOrNull { it.id == row.pageId } ?: PageRow(row.pageId, row.pageTitle, null, row.at)
        page = opened(of)
        if (row.comment) {
            comments.of(of.id)
            comments.show()
        }
        if (row.unread) {
            source.readInbox(row.id)
            inbox.load()
        }
    }

    private suspend fun opened(row: PageRow): OpenPage {
        val model = source.open(row)
        remind(row.id)
        return OpenPage(row, model, null)
    }

    /** The page to write in at the next meeting. */
    fun open(next: Ahead) = attempt {
        val row = source.notepad(next.meeting)
        meetings.load()
        page = opened(row)
        library.load()
    }

    fun open(row: BriefRow) {
        row.page?.let { openById(it, row.title) }
    }

    /** What the open page has above its own words: what was left open for its meeting, until that is recorded. */
    val reminder: List<BriefGroup> get() {
        val id = page?.row?.id ?: return emptyList()
        if (meetings.rows?.any { it.pageId == id && it.coming } != true) return emptyList()
        return before?.takeIf { it.page == id }?.brief?.whole(Instant.now(), ZoneId.systemDefault()).orEmpty()
    }

    /** It may take the server a moment to read the notes: what is there is shown, and asked for again. */
    private fun remind(id: String) {
        reminding?.cancel()
        before = null
        reminding = viewModelScope.launch {
            if (meetings.rows == null) meetings.load()
            val of = meetings.rows?.firstOrNull { it.pageId == id && it.coming } ?: return@launch
            repeat(10) {
                val brief = try {
                    source.brief(of)
                } catch (error: Exception) {
                    // The page is there without it.
                    said(error)
                    null
                } ?: return@launch
                before = Reminder(id, brief)
                if (!brief.writing) return@launch
                delay(3_000)
            }
        }
    }

    fun openById(id: String, title: String) = open(library.rows?.firstOrNull { it.id == id } ?: PageRow(id, title, null, java.time.Instant.now()))

    fun back(): Boolean {
        val now = page
        if (now != null) page = now.under else if (base != null) base = null else return false
        base?.load()
        refresh()
        return true
    }

    fun newPage() = attempt {
        val made = source.create("", "")
        library.load()
        page = opened(made)
    }

    /** What was written in the box, as a page of its own. */
    fun save(text: String) {
        writing = false
        if (text.isBlank()) return
        val (title, words) = noteOf(text)
        attempt {
            val made = source.create(title, words)
            library.load()
            notice = Notice("Saved as a new page", "Open") { open(made) }
            catchUp()
        }
    }

    /** From a page, a question is about that page, in a conversation of its own. */
    fun ask(words: String) {
        wondering = false
        if (words.isBlank()) return
        asking.ask(words.trim(), page?.row)
        page = null
        base = null
        screen = Screen.Ask
    }

    /** The meeting of the page that is open, when its notes are still to be written. */
    val unwritten get() = meetings.rows?.firstOrNull { it.pageId == page?.row?.id && it.state == "ready" && !it.notes }
    var composing by mutableStateOf(false)
        private set

    fun writeNotes(of: MeetingRow) {
        if (composing) return
        composing = true
        attempt {
            try {
                source.writeNotes(of.id)
                meetings.load()
                page?.takeIf { it.row.id == of.pageId }?.model?.refresh()
            } finally {
                composing = false
            }
        }
    }

    /** After Stop the server writes out what was said: its row changes when that is done. */
    private fun follow(meeting: MeetingRow) = attempt {
        meetings.load()
        notice = Notice("The recording is saved. It is being written out.")
        repeat(60) {
            val now = source.meeting(meeting.id)
            if (now.state != "transcribing" && now.state != "recording") {
                meetings.load()
                return@attempt
            }
            delay(10_000)
        }
    }

    val members = Shelf { source.members() }
    val habits = Shelf { listOf(source.habits()) }
    val trashed = Shelf { source.trashed() }
    var changing by mutableStateOf<Changing?>(null)

    fun call(name: String) = attempt {
        source.rename(name.trim().ifEmpty { null })
        members.load()
    }

    /** Shown at once; when the server says no, what it has comes back. */
    fun keep(now: Habits) = attempt {
        habits.rows = listOf(now)
        try {
            source.keep(now)
        } finally {
            habits.load()
        }
    }

    fun restore(row: PageRow) = attempt {
        source.restore(row.id)
        trashed.load()
        library.load()
        notice = Notice("Put back")
    }

    /** Something done here has not reached the server. */
    val unsaved get() = source.waiting > 0

    /** One of those, to read, pass on or put away. */
    var reading by mutableStateOf<Refused?>(null)

    fun forget(one: Refused) {
        source.forget(one)
        refused = source.refused()
        reading = null
    }

    /** What waits here goes to the server, and what is worth having comes. */
    private suspend fun catchUp() {
        if (!syncing.tryLock()) return
        try {
            source.sync().firstOrNull()?.let { notice = Notice(it) }
            refused = source.refused()
        } finally {
            syncing.unlock()
        }
    }

    /** Often while something waits or there is no connection, seldom otherwise. */
    private suspend fun keepUp() {
        var quiet = 0
        while (source.reach != Reach.Out) {
            delay(10_000)
            val away = source.reach == Reach.Off
            if (source.waiting == 0 && !away && ++quiet < 12) continue
            quiet = 0
            catchUp()
            if (away && source.reach == Reach.On) refresh()
        }
    }

    fun leave() {
        if (recording.phase != Recording.Phase.Idle) {
            notice = Notice("Stop the recording first")
            return
        }
        // Gone from the phone whether or not the server hears of it.
        viewModelScope.launch {
            runCatching { source.signOut() }
            onLeft()
        }
    }

    fun favorite(row: PageRow, on: Boolean) = attempt {
        favorites.rows = favorites.rows.orEmpty().filter { it.id != row.id } + if (on) listOf(row) else emptyList()
        source.favorite(row.id, on)
        favorites.load()
    }

    fun trash(row: PageRow) = attempt {
        source.trash(row.id)
        library.rows = library.rows?.filter { it.id != row.id }
        favorites.load()
        notice = Notice("Moved to the trash", "Undo") {
            attempt {
                source.restore(row.id)
                library.load()
            }
        }
    }

    private fun attempt(work: suspend () -> Unit) {
        viewModelScope.launch {
            try {
                work()
            } catch (error: Exception) {
                notice = Notice(said(error))
            }
        }
    }
}
