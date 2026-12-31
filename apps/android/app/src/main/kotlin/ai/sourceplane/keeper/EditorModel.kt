package ai.sourceplane.keeper

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import keeper.document.Block
import keeper.document.PageDoc
import keeper.editor.Caret
import keeper.editor.Editor
import keeper.editor.words
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The version of the blocks this app was built for: what `native/keeper-doc` says. */
const val SCHEMA_VERSION = 9

enum class Saved { Here, Saving, Yes, Offline, ReadOnly }

/** Where a page goes when it changes; none for the sample, which stays on the phone. */
class Home(val api: KeeperApi, val page: String)

class EditorModel(doc: PageDoc, private val home: Home?) : ViewModel() {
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

    /** What the server is known to have. */
    private var sent = editor.stateVector()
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
            if (home != null && editor.writable && editor.edits > sentEdits) later()
        }
    }

    private var askedAt = 0L

    /**
     * After Return the caret needs a moment to reach the new line. What is typed
     * meanwhile still comes from the old field: it goes where the caret was asked to be.
     */
    fun typedAhead(from: String, words: String): Boolean {
        val asked = caret ?: return false
        if (asked.block == from || words.isEmpty() || android.os.SystemClock.uptimeMillis() - askedAt > 1_000) return false
        val was = editor.blocks.firstOrNull { it.id == asked.block }?.words ?: return false
        val at = asked.at.coerceAtMost(was.length)
        editor.typed(asked.block, was.substring(0, at) + words + was.substring(at), at + words.length)
        if (caret == asked) caret = asked.copy(at = at + words.length)
        return true
    }

    /** A field that comes back on the screen later must not take the caret again. */
    fun took(asked: Caret) {
        if (caret == asked) caret = null
    }

    /** Once the typing rests. What did not get through is in the next try: the server takes the same change twice as once. */
    private fun later(after: Long = 800) {
        if (saving?.isActive == true && saved == Saved.Saving) return
        saving?.cancel()
        saving = viewModelScope.launch {
            delay(after)
            val now = editor.stateVector()
            val edits = editor.edits
            saved = Saved.Saving
            val answer = try {
                home!!.api.save(home.page, editor.changesSince(sent), now, SCHEMA_VERSION)
            } catch (error: Exception) {
                if (error is ApiError && error.status < 500) {
                    saved = if (error.code == "schema_too_new" || error.status == 403) Saved.ReadOnly else Saved.Offline
                    return@launch
                }
                if (error !is ApiError && error !is java.io.IOException) throw error
                saved = Saved.Offline
                saving = null
                later(5_000)
                return@launch
            }
            sent = now
            sentEdits = edits
            saved = Saved.Yes
            saving = null
            editor.takeIn(answer)
        }
    }
}
