package ai.sourceplane.keeper

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import keeper.document.Block
import keeper.document.PageDoc
import keeper.editor.Answer
import keeper.editor.Caret
import keeper.editor.Editor
import keeper.editor.KeptPage
import keeper.editor.answerOf
import keeper.editor.words
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The version of the blocks this app was built for: what `native/keeper-doc` says. */
const val SCHEMA_VERSION = 9

enum class Saved { Here, Saving, Yes, Offline, ReadOnly }

/** Where a page goes when it changes: this phone, then the server. None for the sample, which only stays while the app is open. */
class Home(val api: KeeperApi, val page: String, private val title: String, private val version: Int, private val seen: String) {
    private val opened = System.currentTimeMillis()

    /** `sent`: what the server is known to have. */
    suspend fun keep(state: ByteArray, sent: ByteArray, unsent: Boolean) = api.keep(KeptPage(page, title, state, sent, version, seen, opened, unsent))
}

/** `sent`: what the server has of it; `owes`: there is writing in it from before, that the server has not got. */
class EditorModel(private val doc: PageDoc, private val home: Home?, private var sent: ByteArray = doc.stateVector(), owes: Boolean = false) : ViewModel() {
    val editor = Editor(doc)
    var blocks by mutableStateOf<List<Block>>(editor.blocks)
        private set

    /** Asked for and not yet given: the field that takes it calls `took`. */
    var caret by mutableStateOf<Caret?>(null)
        private set
    private var turn = 0
    var canUndo by mutableStateOf(false)
        private set
    var canRedo by mutableStateOf(false)
        private set
    var saved by mutableStateOf(if (!editor.writable) Saved.ReadOnly else if (home == null) Saved.Here else Saved.Yes)
        private set

    /** The person is writing in it: the frame keeps out of the way. */
    var caretIn by mutableStateOf(false)

    /** There is writing here that the server has not got. */
    var owes = owes
        private set
    private var sentEdits = 0
    private var saving: Job? = null

    init {
        editor.onChange = {
            blocks = editor.blocks
            editor.caret?.takeIf { it.turn != turn }?.let {
                turn = it.turn
                caret = it
                askedAt = android.os.SystemClock.uptimeMillis()
            }
            canUndo = editor.canUndo
            canRedo = editor.canRedo
            if (home != null && editor.writable && editor.edits > sentEdits) {
                this.owes = true
                later()
            }
        }
        if (owes && home != null && editor.writable) later(0)
    }

    private var askedAt = 0L

    /**
     * After Return the caret needs a moment to reach the new line, on a slow
     * phone a long one. What is typed meanwhile still comes from the old field:
     * it goes where the caret was asked to be, a Return or a Backspace too.
     */
    fun typedAhead(from: String, words: String): Boolean {
        val asked = caret ?: return false
        // Five seconds without the caret arriving: it never will, and the field is itself again.
        val now = android.os.SystemClock.uptimeMillis()
        if (asked.block == from || now - askedAt > 5_000) return false
        val was = editor.blocks.firstOrNull { it.id == asked.block }?.words ?: return false
        askedAt = now
        val at = asked.at.coerceAtMost(was.length)
        if (words.isEmpty() && at == 0) {
            editor.backspaceAtStart(asked.block)
            return true
        }
        // A Backspace takes a whole letter, however many units it has.
        val start = if (words.isNotEmpty()) at else java.text.BreakIterator.getCharacterInstance().run {
            setText(was)
            preceding(at)
        }
        editor.typed(asked.block, was.substring(0, start) + words + was.substring(at), start + words.length)
        if (caret == asked) caret = asked.copy(at = start + words.length)
        return true
    }

    /** A field that comes back on the screen later must not take the caret again. */
    fun took(asked: Caret) {
        if (caret == asked) caret = null
    }

    /** What was written on the server meanwhile comes into the page; what was typed here stays. */
    suspend fun refresh() {
        if (home != null) editor.takeIn(home.api.state(home.page))
    }

    /** Once the typing rests. What did not get through is in the next try: the server takes the same change twice as once. */
    private fun later(after: Long = 800) {
        if (saving?.isActive == true && saved == Saved.Saving) return
        saving?.cancel()
        saving = viewModelScope.launch {
            delay(after)
            val now = editor.stateVector()
            val edits = editor.edits
            // On the phone first: whatever happens to the app or the connection, it is written.
            home!!.keep(doc.state(), sent, true)
            saved = Saved.Saving
            val answer = try {
                home.api.save(home.page, editor.changesSince(sent), now, SCHEMA_VERSION)
            } catch (error: Exception) {
                if (error !is ApiError && error !is java.io.IOException) throw error
                if (error is ApiError && answerOf(error.status) == Answer.Refused) {
                    saved = Saved.ReadOnly
                    owes = false
                    return@launch
                }
                saved = Saved.Offline
                // Signing in again opens the page anew, with this in it.
                if (error is ApiError && answerOf(error.status) == Answer.SignIn) return@launch
                saving = null
                later(5_000)
                return@launch
            }
            sent = now
            sentEdits = edits
            saved = Saved.Yes
            saving = null
            owes = editor.edits > edits
            editor.takeIn(answer)
            home.keep(doc.state(), sent, owes)
        }
    }
}
