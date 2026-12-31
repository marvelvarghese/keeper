package ai.sourceplane.keeper

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import keeper.frame.Going
import keeper.frame.Piece
import keeper.frame.Shape
import keeper.frame.Talk
import keeper.frame.after
import keeper.frame.endedEarly
import keeper.frame.label
import keeper.frame.notTaken
import keeper.frame.paragraphs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** One conversation with the notes, and the ones before it. */
class Asking(private val source: Source, private val scope: CoroutineScope) {
    private var chat: String? = null
    private var following: Job? = null
    val earlier = Shelf { source.chats() }
    var talks by mutableStateOf<List<Talk>>(emptyList())
        private set
    /** The page it is about, when it is about one. */
    var about by mutableStateOf<String?>(null)
        private set
    /** On its way to the server. */
    var sending by mutableStateOf<String?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    /** Words that were not taken are still the person's. */
    var unsent by mutableStateOf("")
        private set
    val running get() = talks.lastOrNull()?.going == Going.Running
    val empty get() = talks.isEmpty() && sending == null

    fun fresh() {
        following?.cancel()
        chat = null
        talks = emptyList()
        about = null
        sending = null
        problem = null
    }

    /** `page`: a new conversation about it. Without one, this conversation goes on. */
    fun ask(words: String, page: PageRow? = null) {
        if (sending != null || running && page == null) {
            unsent = words
            problem = notTaken("chat_busy")
            return
        }
        if (page != null) {
            fresh()
            about = page.title
        }
        problem = null
        unsent = ""
        sending = words
        following = scope.launch {
            try {
                val asked = source.ask(chat, words, page?.id)
                chat = asked.chat
                talks = talks + asked.question + asked.answer
                sending = null
                launch { earlier.load() }
                follow(asked.chat)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                sending = null
                unsent = words
                problem = (error as? ApiError)?.let { notTaken(it.code) } ?: said(error)
            }
        }
    }

    /** A connection that drops is opened again; what the server kept is read when it says no more. */
    private suspend fun follow(id: String) {
        for (wait in listOf(1_000L, 2_000L, 5_000L, 5_000L, 5_000L, 10_000L)) {
            try {
                source.follow(id).collect { talks = talks.after(it) }
                if (!running) return
                val kept = source.chat(id)
                // An answer still being written is ahead here of what was kept of it.
                if (kept.lastOrNull()?.going != Going.Running) talks = kept
                if (!running) return
            } catch (error: Exception) {
                if (error is CancellationException) throw error
            }
            delay(wait)
        }
        problem = "The connection was lost. Open this chat again to see the answer."
    }

    fun open(row: ChatRow) {
        fresh()
        chat = row.id
        sending = ""
        following = scope.launch {
            try {
                talks = source.chat(row.id)
                sending = null
                if (running) follow(row.id)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                sending = null
                problem = said(error)
            }
        }
    }

    fun stop() {
        val id = chat ?: return
        scope.launch {
            try {
                source.stop(id)
                val kept = source.chat(id)
                if (chat == id && kept.lastOrNull()?.going != Going.Running) talks = kept
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                problem = "It could not be stopped. ${said(error)}"
            }
        }
    }
}

private val IDEAS = listOf("What did we decide in this week's meetings?", "Which of my tasks are due soon?", "What changed in the last few days?")

/** Asking everything the person can open. What is typed is typed in the sheet the foot opens. */
@Composable
fun AskScreen(app: AppModel, onMenu: () -> Unit) {
    val asking = app.asking
    val colours = MaterialTheme.colorScheme
    val list = rememberLazyListState()
    // The question just asked goes to the top, and its answer is written under it.
    LaunchedEffect(asking.talks.size) { if (asking.talks.size > 2) list.animateScrollToItem(asking.talks.indexOfLast { it.mine }) }
    Column(Modifier.fillMaxSize().background(colours.background).statusBarsPadding()) {
        Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(R.drawable.ic_menu, "Menu", onMenu)
            Text(asking.about?.let { "About $it" }.orEmpty(), Modifier.weight(1f), fontWeight = FontWeight.SemiBold, maxLines = 1)
            if (!asking.empty) IconButton(R.drawable.ic_plus, "New chat") { asking.fresh() }
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth().testTag("list"), list, contentPadding = LIST) {
            if (asking.empty) {
                item { Text("Ask", Modifier.padding(horizontal = 24.dp).semantics { heading() }, style = Titles.large) }
                asking.problem?.let { item { Quiet(it) } }
                items(IDEAS) { idea ->
                    Box(Modifier.padding(horizontal = 20.dp, vertical = 5.dp).clip(RoundedCornerShape(20.dp)).background(colours.surface).clickable { asking.ask(idea) }.padding(horizontal = 16.dp, vertical = 13.dp)) { Text(idea, fontSize = 16.sp) }
                }
                val earlier = asking.earlier.rows.orEmpty()
                if (earlier.isNotEmpty()) item { Text("Earlier", Modifier.padding(start = 24.dp, end = 24.dp, top = 20.dp, bottom = 4.dp).semantics { heading() }, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = colours.onSurfaceVariant) }
                items(earlier, key = { it.id }) { row -> Line(null, R.drawable.ic_ask, row.title, null, row.at, false) { asking.open(row) } }
            } else {
                items(asking.talks, key = { it.id }) { talk -> if (talk.mine) Question(talk.words) else Answer(talk, asking::stop) { app.openById(it.pageId, it.title) } }
                asking.sending?.let { words ->
                    item {
                        if (words.isNotEmpty()) Question(words)
                        Busy(if (words.isEmpty()) "Opening" else "Asking")
                    }
                }
                asking.problem?.let { item { Quiet(it) } }
            }
        }
    }
}

@Composable
private fun Question(words: String) = Box(Modifier.fillMaxWidth().padding(start = 56.dp, end = 20.dp, top = 18.dp, bottom = 6.dp), Alignment.CenterEnd) {
    Text(words, Modifier.clip(RoundedCornerShape(20.dp)).background(MaterialTheme.colorScheme.surfaceVariant).padding(horizontal = 16.dp, vertical = 11.dp), fontSize = 17.sp, lineHeight = 24.sp)
}

@Composable
private fun Busy(words: String) = Row(Modifier.padding(horizontal = 24.dp, vertical = 10.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }, Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
    CircularProgressIndicator(Modifier.size(16.dp), MaterialTheme.colorScheme.onSurfaceVariant, 2.dp)
    Text(words, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 15.sp)
}

@Composable
private fun Answer(talk: Talk, onStop: () -> Unit, onSource: (keeper.frame.Found) -> Unit) {
    val colours = MaterialTheme.colorScheme
    val read = remember(talk.words) { paragraphs(talk.words) }
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp).semantics { if (talk.going != Going.Running) liveRegion = LiveRegionMode.Polite }) {
        for (para in read) {
            val words = written(para.pieces)
            Row(Modifier.padding(start = (24 + 18 * para.depth).dp, end = 24.dp, top = 5.dp, bottom = 5.dp)) {
                when (para.shape) {
                    Shape.Bullet -> Text("•", Modifier.width(18.dp), fontSize = 17.sp, lineHeight = 26.sp)
                    Shape.Number -> Text("${para.number}.", Modifier.widthIn(min = 26.dp), fontSize = 17.sp, lineHeight = 26.sp)
                    Shape.Quote -> Box(Modifier.padding(end = 12.dp, top = 3.dp).width(3.dp).height(20.dp).background(colours.onSurfaceVariant))
                    else -> Unit
                }
                when (para.shape) {
                    Shape.Heading -> Text(words, Modifier.padding(top = 6.dp).semantics { heading() }, style = Titles.small)
                    Shape.Code -> Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(colours.surfaceVariant).horizontalScroll(rememberScrollState()).padding(14.dp)) {
                        Text(para.pieces.single().text, fontFamily = FontFamily.Monospace, fontSize = 14.sp, lineHeight = 20.sp)
                    }
                    else -> Text(words, fontSize = 17.sp, lineHeight = 26.sp)
                }
            }
        }
        if (talk.going == Going.Running) Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { Busy(talk.looking ?: if (talk.words.isEmpty()) "Thinking" else "Writing") }
            TextButton(onStop, Modifier.padding(end = 12.dp)) { Text("Stop", fontWeight = FontWeight.Bold) }
        }
        if (talk.going == Going.Stopped) Quiet("Stopped.")
        if (talk.going == Going.Failed) Quiet(endedEarly(talk.error))
        if (talk.proposes) Quiet("It suggests a change to your notes. Nothing is changed until you look at it and apply it, on the website for now.")
        for (one in talk.found) {
            Row(
                Modifier.fillMaxWidth().testTag("source-${one.n}").clickable { onSource(one) }.heightIn(min = 48.dp).padding(horizontal = 24.dp),
                Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
            ) {
                Text("${one.n}", Modifier.widthIn(min = 18.dp), color = links(), fontWeight = FontWeight.Bold, fontSize = 14.sp)
                Text(one.label(), fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
            }
        }
    }
}

/** Links, mentions and what is cited, as on the website. */
@Composable
private fun links() = if (androidx.compose.foundation.isSystemInDarkTheme()) Color(0xFFA5A0E6) else Color(0xFF3F3B7D)

@Composable
private fun written(pieces: List<Piece>): AnnotatedString {
    val link = links()
    val shade = MaterialTheme.colorScheme.surfaceVariant
    return buildAnnotatedString {
        for (piece in pieces) {
            val look = when {
                piece.source -> SpanStyle(link, 13.sp, FontWeight.Bold)
                piece.code -> SpanStyle(fontFamily = FontFamily.Monospace, fontSize = 15.sp, background = shade)
                else -> SpanStyle(fontWeight = if (piece.bold) FontWeight.Bold else null, fontStyle = if (piece.italic) FontStyle.Italic else null)
            }
            withStyle(look) { append(if (piece.source) "\u00A0${piece.text}" else piece.text) }
        }
    }
}
