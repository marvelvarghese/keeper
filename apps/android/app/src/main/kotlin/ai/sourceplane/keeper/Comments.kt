package ai.sourceplane.keeper

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.ZoneId
import keeper.editor.words
import keeper.frame.Comment
import keeper.frame.Discussion
import keeper.frame.Person
import keeper.frame.addressed
import keeper.frame.ago
import keeper.frame.fitting
import keeper.frame.inOrder
import keeper.frame.named
import keeper.frame.naming
import keeper.frame.spoken
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What is said beside the page that is open. The iPhone's is `Comments.swift`. */
class Comments(private val source: Source, private val scope: CoroutineScope) {
    private var page: String? = null
    var all by mutableStateOf<List<Discussion>>(emptyList())
        private set
    var people by mutableStateOf<List<Person>>(emptyList())
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    var sending by mutableStateOf(false)
        private set
    /** The sheet is there. */
    var shown by mutableStateOf(false)
    var resolved by mutableStateOf(false)
    /** What the next one is on, or the discussion that it answers. */
    var block by mutableStateOf<String?>(null)
        private set
    var answers by mutableStateOf<Discussion?>(null)
    val open get() = all.count { !it.resolved }

    fun of(page: String?) {
        if (page == this.page) return
        this.page = page
        all = emptyList()
        problem = null
        shown = false
        if (page != null) scope.launch { load() }
    }

    /** `on`: the block to say something about. */
    fun show(on: String? = null) {
        block = on
        answers = null
        resolved = false
        shown = true
    }

    suspend fun load() {
        val of = page ?: return
        try {
            val now = source.comments(of)
            if (of == page) all = now
            if (people.isEmpty()) people = source.people()
            problem = null
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            problem = said(error)
        }
    }

    private fun change(done: () -> Unit = {}, work: suspend (String) -> Unit) {
        val of = page ?: return
        if (sending) return
        sending = true
        scope.launch {
            try {
                work(of)
                done()
                load()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                problem = said(error)
            } finally {
                sending = false
            }
        }
    }

    /** `done` once it was taken: until then the words are still in the box. */
    fun say(words: String, first: String, done: () -> Unit) {
        val to = answers
        change({
            answers = null
            resolved = false
            done()
        }) { source.comment(it, to?.block ?: block ?: first, words, to?.id) }
    }

    fun resolve(one: Discussion, on: Boolean) = change { source.resolve(it, one.id, on) }
}

/** Over the page, from below: what was said, and a box to say something. */
@Composable
fun CommentsSheet(app: AppModel, model: EditorModel) {
    val comments = app.comments
    val colours = MaterialTheme.colorScheme
    val order = model.blocks.map { it.id }
    val rows = comments.all.filter { it.resolved == comments.resolved }.inOrder(order)
    LaunchedEffect(Unit) {
        while (true) {
            comments.load()
            delay(30_000)
        }
    }
    Box(Modifier.fillMaxSize()) {
        Behind { comments.shown = false }
        Column(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().fillMaxHeight(0.86f).clip(RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
                .background(colours.background).pointerInput(Unit) { detectTapGestures {} }.imePadding().navigationBarsPadding(),
        ) {
            Row(Modifier.fillMaxWidth().padding(start = 22.dp, end = 10.dp, top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Comments", Modifier.weight(1f).semantics { heading() }, style = Titles.small.copy(colours.onBackground))
                TextButton({ comments.resolved = !comments.resolved }) { Text(if (comments.resolved) "Show open" else "Show resolved") }
                TextButton({ comments.shown = false }) { Text("Done", fontWeight = FontWeight.Bold) }
            }
            LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
                if (rows.isEmpty()) item { Text(if (comments.resolved) "Nothing resolved yet." else "No comments yet.", Modifier.padding(22.dp), colours.onSurfaceVariant) }
                items(rows, key = { it.id }) { one -> DiscussionRow(app, one, model.blocks.firstOrNull { it.id == one.block }?.words) }
            }
            comments.problem?.let { Text(it, Modifier.padding(horizontal = 22.dp, vertical = 6.dp), colours.error) }
            SayBox(comments, model)
        }
    }
}

@Composable
private fun DiscussionRow(app: AppModel, one: Discussion, about: String?) {
    val comments = app.comments
    val colours = MaterialTheme.colorScheme
    Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp, vertical = 10.dp)) {
        Text(
            if (about == null) "On something that is no longer in the page" else "On: ${about.ifBlank { "an empty line" }}",
            color = colours.onSurfaceVariant, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
        for (comment in one.comments) CommentRow(comment, comments.people, app.library.rows.orEmpty())
        if (one.count > one.comments.size) Text("${one.count - one.comments.size} more on the web", color = colours.onSurfaceVariant, fontSize = 14.sp)
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            if (!one.resolved) TextButton({ comments.answers = one }) { Text("Reply") }
            TextButton({ comments.resolve(one, !one.resolved) }, enabled = !comments.sending) { Text(if (one.resolved) "Open again" else "Resolve") }
        }
    }
}

@Composable
private fun CommentRow(comment: Comment, people: List<Person>, pages: List<PageRow>) {
    val colours = MaterialTheme.colorScheme
    val who = if (comment.byAgent) "An agent" else people.firstOrNull { it.id == comment.author }?.name ?: "Someone"
    Column(Modifier.padding(top = 8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(who, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
            Text(ago(comment.at, Instant.now(), ZoneId.systemDefault()), color = colours.onSurfaceVariant, fontSize = 14.sp)
        }
        if (comment.deleted) Text("Deleted", color = colours.onSurfaceVariant)
        else Text(spoken(comment.body, people, pages.associate { it.id to it.title }), fontSize = 16.sp, lineHeight = 23.sp)
    }
}

@Composable
private fun SayBox(comments: Comments, model: EditorModel) {
    val colours = MaterialTheme.colorScheme
    var value by rememberSaveable(stateSaver = TextFieldValue.Saver) { mutableStateOf(TextFieldValue("")) }
    var picked by rememberSaveable { mutableStateOf(emptyList<String>()) }
    val text = value.text
    val first = model.blocks.firstOrNull()?.id ?: return
    val on = model.blocks.firstOrNull { it.id == (comments.block ?: first) }?.words.orEmpty().ifBlank { "an empty line" }
    val answers = comments.answers
    Column(Modifier.fillMaxWidth().background(colours.surfaceVariant).padding(start = 18.dp, end = 8.dp, top = 8.dp, bottom = 4.dp)) {
        naming(text)?.let { typed ->
            for (one in comments.people.fitting(typed)) TextButton({
                named(text, one).let { value = TextFieldValue(it, TextRange(it.length)) }
                picked += one.id
            }) { Text(one.name) }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            val whom = answers?.comments?.firstOrNull()?.let { said -> comments.people.firstOrNull { it.id == said.author }?.name ?: "someone" }
            Text(if (answers != null) "Answering $whom" else "On: $on", Modifier.weight(1f), color = colours.onSurfaceVariant, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (answers != null) TextButton({ comments.answers = null }) { Text("Cancel") }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f).heightIn(min = 40.dp, max = 140.dp), Alignment.CenterStart) {
                if (text.isEmpty()) Text("Write a comment", color = colours.onSurfaceVariant, fontSize = 17.sp)
                BasicTextField(
                    value, { value = it }, Modifier.fillMaxWidth().semantics { contentDescription = "Write a comment" },
                    textStyle = TextStyle(colours.onBackground, 17.sp, lineHeight = 24.sp), cursorBrush = SolidColor(colours.onBackground),
                    keyboardOptions = KeyboardOptions(KeyboardCapitalization.Sentences),
                )
            }
            TextButton({
                comments.say(addressed(text, comments.people.filter { it.id in picked }), first) {
                    value = TextFieldValue("")
                    picked = emptyList()
                }
            }, enabled = text.isNotBlank() && !comments.sending) { Text("Send", fontWeight = FontWeight.Bold) }
        }
    }
}
