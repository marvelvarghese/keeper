package ai.sourceplane.keeper

import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import keeper.frame.ROW_ACTIONS
import keeper.frame.ago
import keeper.frame.byDay
import keeper.frame.comingWhen
import keeper.frame.greeting
import keeper.frame.othersWords
import keeper.frame.rowAt
import keeper.frame.rowStaysOpen
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Room for the foot under the last row. */
val LIST = PaddingValues(top = 8.dp, bottom = 120.dp)

/** What each of the app's places shows, under the button for the side menu. */
@Composable
fun Place(app: AppModel, onMenu: () -> Unit) {
    if (app.screen == Screen.Ask) return AskScreen(app, onMenu)
    val today = remember { LocalDate.now() }
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).statusBarsPadding()) {
        Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(R.drawable.ic_menu, "Menu", onMenu)
            Spacer(Modifier.weight(1f))
            if (app.source.reach == Reach.Off) NoLine()
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth().testTag("list"), contentPadding = LIST) {
            when (app.screen) {
                Screen.Home -> home(app, today)
                Screen.Pages -> pages(app, today)
                Screen.Meetings -> meetings(app, today)
                Screen.Inbox -> inbox(app)
                Screen.Settings -> {
                    title("Settings")
                    settings(app)
                }
                Screen.Ask -> Unit
            }
        }
    }
}

private fun LazyListScope.title(words: String, above: String? = null) = item(key = "title") {
    Column(Modifier.padding(start = 24.dp, end = 24.dp, bottom = 8.dp)) {
        if (above != null) Text(above, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 15.sp)
        Text(words, Modifier.semantics { heading() }, style = Titles.large)
    }
}

private fun LazyListScope.section(words: String) = item(key = "section $words") {
    Text(words, Modifier.padding(start = 24.dp, end = 24.dp, top = 20.dp, bottom = 4.dp).semantics { heading() }, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** Loading, failed or empty; answers the rows when there are some. */
private fun <T> LazyListScope.rowsOf(shelf: Shelf<T>, empty: String): List<T> {
    val rows = shelf.rows
    shelf.problem?.let { item(key = "problem") { Quiet(it) } }
    when {
        rows == null && shelf.problem == null -> items(5) { Waiting() }
        rows != null && rows.isEmpty() -> item(key = "empty") { Quiet(empty) }
    }
    return rows.orEmpty()
}

private fun LazyListScope.home(app: AppModel, today: LocalDate) {
    title(app.source.account.run { greeting(LocalTime.now().hour, displayName, email) }, today.format(DateTimeFormatter.ofPattern("EEEE, MMMM d", Locale.ENGLISH)))
    app.ahead.rows?.firstOrNull()?.takeIf { it.shows }?.let { next ->
        section("Next meeting")
        item(key = "ahead") {
            Line(null, R.drawable.ic_meetings, next.meeting.title, "${comingWhen(next.meeting.from, Instant.now(), ZoneId.systemDefault())} · ${othersWords(next.meeting.others)}", null, false) { app.open(next) }
            BriefGroups(next.open, Modifier.padding(start = 60.dp, end = 24.dp)) { app.open(it) }
        }
    }
    val waiting = app.meetings.rows.orEmpty().filter { it.waits }
    if (waiting.isNotEmpty()) {
        section("Waiting for notes")
        items(waiting, key = { "waiting ${it.id}" }) { MeetingLine(app, it) }
    }
    section("Recent pages")
    items(rowsOf(app.library, "Nothing here yet. Write something below.").take(8), key = { it.id }) { PageLine(it) { app.open(it) } }
}

private fun LazyListScope.pages(app: AppModel, today: LocalDate) {
    title("All pages")
    val rows = rowsOf(app.library, "No pages yet.")
    val starred = app.favorites.rows.orEmpty().map { it.id }.toSet()
    for ((day, under) in byDay(rows, today, ZoneId.systemDefault()) { it.updatedAt }) {
        section(day)
        items(under, key = { it.id }) { row -> SwipeRow(row, row.id in starred, { app.favorite(row, it) }, { app.trash(row) }) { PageLine(row) { app.open(row) } } }
    }
}

private val MeetingRow.waits get() = state == "ready" && !notes

private fun LazyListScope.meetings(app: AppModel, today: LocalDate) {
    title("Meetings")
    for ((day, under) in byDay(rowsOf(app.meetings, "No meetings yet."), today, ZoneId.systemDefault()) { it.at }) {
        section(day)
        items(under, key = { it.id }) { MeetingLine(app, it) }
    }
}

private fun LazyListScope.inbox(app: AppModel) {
    title("Inbox")
    items(rowsOf(app.inbox, "Nothing new."), key = { it.id }) { row ->
        val what = when (row.kind) {
            "mention" -> "Mentioned you"
            "comment" -> "Mentioned you in a comment"
            "reply" -> "Replied to you"
            "reminder" -> "Reminder"
            else -> "Automation"
        }
        Line(null, R.drawable.ic_inbox, row.pageTitle, listOf(what, row.snippet).filter { it.isNotBlank() }.joinToString(": "), row.at, row.unread) { app.open(row) }
    }
}

@Composable
private fun MeetingLine(app: AppModel, row: MeetingRow) {
    val state = when (row.state) {
        "recording" -> "Recording"
        "transcribing" -> "Being written out"
        "failed" -> "Could not be written out"
        "ready" -> if (row.notes) "Notes ready" else "Waiting for notes"
        else -> "Not recorded"
    }
    Line(null, R.drawable.ic_audio, row.title, state, row.at, row.waits) { app.openById(row.pageId, row.title) }
}

@Composable
private fun PageLine(row: PageRow, onClick: () -> Unit) = Line(row.icon, R.drawable.ic_page, row.title, row.under, row.updatedAt, false, onClick)

@Composable
fun Line(icon: String?, picture: Int, title: String, more: String?, at: Instant?, marked: Boolean, onClick: () -> Unit) {
    val colours = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().background(colours.background).clickable(onClick = onClick).heightIn(min = 60.dp).padding(horizontal = 24.dp, vertical = 8.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        if (icon != null) Text(icon, Modifier.width(24.dp).clearAndSetSemantics {}, fontSize = 19.sp) else Icon(painterResource(picture), null, Modifier.size(22.dp), colours.onSurfaceVariant)
        Column(Modifier.weight(1f)) {
            Text(title, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = colours.onBackground, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(listOfNotNull(more, at?.let { ago(it, Instant.now(), ZoneId.systemDefault()) }).joinToString(" · "), fontSize = 14.sp, color = colours.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (marked) Box(Modifier.size(9.dp).clip(CircleShape).background(Mark))
    }
}

@Composable
private fun Waiting() = Row(Modifier.fillMaxWidth().height(60.dp).padding(horizontal = 24.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
    val shade = MaterialTheme.colorScheme.surfaceVariant
    Box(Modifier.size(22.dp).clip(RoundedCornerShape(6.dp)).background(shade))
    Box(Modifier.fillMaxWidth(0.7f).height(14.dp).clip(CircleShape).background(shade))
}

@Composable
fun Quiet(words: String) = Text(words, Modifier.padding(horizontal = 24.dp, vertical = 12.dp), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 16.sp, lineHeight = 23.sp)

/** A row that slides to the left for Favorite and Trash. To the right it leaves the finger to the side menu. */
@Composable
private fun SwipeRow(row: PageRow, starred: Boolean, onFavorite: (Boolean) -> Unit, onTrash: () -> Unit, content: @Composable () -> Unit) {
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current.density
    val colours = MaterialTheme.colorScheme
    val at = remember { Animatable(0f) }
    fun settle(open: Boolean, speed: Float = 0f) = scope.launch { at.animateTo(if (open) -ROW_ACTIONS else 0f, springOf(0.3, 0.8), speed) }
    Box(
        Modifier.fillMaxWidth().semantics {
            customActions = listOf(
                CustomAccessibilityAction(if (starred) "Remove from favorites" else "Add to favorites") { onFavorite(!starred); true },
                CustomAccessibilityAction("Move to the trash") { onTrash(); true },
            )
        }.pointerInput(row.id) {
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                val from = at.value
                var dx = 0f
                val tracker = VelocityTracker()
                val first = awaitHorizontalTouchSlopOrCancellation(down.id) { change, over ->
                    if (over < 0 || from < 0) {
                        change.consume()
                        dx = over
                    }
                } ?: return@awaitEachGesture
                scope.launch { at.snapTo(rowAt(from, dx / density)) }
                val whole = horizontalDrag(first.id) { change ->
                    dx += change.position.x - change.previousPosition.x
                    tracker.addPosition(change.uptimeMillis, change.position)
                    change.consume()
                    scope.launch { at.snapTo(rowAt(from, dx / density)) }
                }
                val speed = if (whole) tracker.calculateVelocity().x / density else 0f
                settle(rowStaysOpen(rowAt(from, dx / density), speed), speed)
            }
        },
    ) {
        if (at.value < 0f) Row(Modifier.matchParentSize(), Arrangement.End) {
            Action(R.drawable.ic_star, if (starred) "Remove" else "Favorite", colours.surfaceVariant, colours.onBackground) {
                settle(false)
                onFavorite(!starred)
            }
            Action(R.drawable.ic_trash, "Trash", Color(0xFFCD2B31), Color.White) {
                settle(false)
                onTrash()
            }
        }
        Box(Modifier.offset { IntOffset((at.value * density).roundToInt(), 0) }) { content() }
    }
}

@Composable
private fun Action(picture: Int, words: String, fill: Color, ink: Color, onClick: () -> Unit) {
    Column(Modifier.width((ROW_ACTIONS / 2).dp).fillMaxHeight().background(fill).clickable(onClick = onClick), Arrangement.Center, Alignment.CenterHorizontally) {
        Icon(painterResource(picture), null, Modifier.size(20.dp), ink)
        Text(words, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = ink)
    }
}

/** Search over everything, from the side menu. */
@Composable
fun SearchScreen(app: AppModel, onBack: () -> Unit) {
    var words by rememberSaveable { mutableStateOf("") }
    var hits by remember { mutableStateOf<List<Hit>?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    LaunchedEffect(words) {
        if (words.isBlank()) {
            hits = null
            return@LaunchedEffect
        }
        delay(250)
        try {
            hits = app.source.search(words)
            problem = null
        } catch (error: Exception) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            problem = said(error)
        }
    }
    val colours = MaterialTheme.colorScheme
    Column(Modifier.fillMaxSize().background(colours.background).statusBarsPadding().imePadding()) {
        Row(Modifier.fillMaxWidth().height(64.dp).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(R.drawable.ic_back, "Back", onBack)
            Box(Modifier.weight(1f).padding(end = 12.dp).height(46.dp).clip(CircleShape).background(colours.surfaceVariant).padding(horizontal = 18.dp), Alignment.CenterStart) {
                if (words.isEmpty()) Text("Search", color = colours.onSurfaceVariant, fontSize = 17.sp)
                BasicTextField(
                    words, { words = it }, Modifier.fillMaxWidth().focusRequester(focus).semantics { contentDescription = "Search" }, singleLine = true,
                    textStyle = TextStyle(colours.onBackground, 17.sp), cursorBrush = SolidColor(colours.onBackground),
                )
            }
        }
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = 24.dp)) {
            val found = hits
            problem?.let { item { Quiet(it) } }
            if (found == null) {
                section("Recent")
                items(app.library.rows.orEmpty().take(8), key = { it.id }) { PageLine(it) { app.open(it) } }
            } else {
                if (found.isEmpty()) item { Quiet("Nothing with these words.") }
                items(found, key = { it.page.id }) { hit -> Line(hit.page.icon, R.drawable.ic_page, hit.page.title, hit.snippet.ifBlank { hit.page.under }, hit.page.updatedAt, false) { app.open(hit.page) } }
            }
        }
    }
}

/** All that says there is no connection: the app goes on with what is on the phone. */
@Composable
fun NoLine() = Icon(painterResource(R.drawable.ic_offline), "No connection", Modifier.padding(horizontal = 10.dp).size(20.dp), MaterialTheme.colorScheme.onSurfaceVariant)

/** The dark behind a sheet. Beside the sheet and not around it: a button reads out all that is in it as one. */
@Composable
fun Behind(onClose: () -> Unit) = Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.25f)).clickable(onClick = onClose).semantics { contentDescription = "Close" })

/** What the box at the foot opens: a note that becomes a page, or a question, as large as it needs. */
@Composable
fun NoteSheet(words: String, button: String, start: String = "", onSave: (String) -> Unit) {
    var text by rememberSaveable { mutableStateOf(start) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    val colours = MaterialTheme.colorScheme
    Box(Modifier.fillMaxSize()) {
        Behind { if (text.isBlank()) onSave("") }
        Column(
            Modifier.align(Alignment.BottomCenter).imePadding().navigationBarsPadding().padding(12.dp).fillMaxWidth()
                .shadow(14.dp, RoundedCornerShape(24.dp)).clip(RoundedCornerShape(24.dp)).background(colours.background).pointerInput(Unit) { detectTapGestures {} }.padding(18.dp),
        ) {
            Box(Modifier.heightIn(min = 96.dp, max = 320.dp)) {
                if (text.isEmpty()) Text(words, color = colours.onSurfaceVariant, fontSize = 18.sp)
                BasicTextField(
                    text, { text = it }, Modifier.fillMaxWidth().focusRequester(focus).semantics { contentDescription = words },
                    textStyle = TextStyle(colours.onBackground, 18.sp, lineHeight = 26.sp), cursorBrush = SolidColor(colours.onBackground),
                    keyboardOptions = KeyboardOptions(KeyboardCapitalization.Sentences),
                )
            }
            Row(Modifier.fillMaxWidth(), Arrangement.End, Alignment.CenterVertically) {
                TextButton({ onSave("") }) { Text("Cancel") }
                TextButton({ onSave(text) }, enabled = text.isNotBlank()) { Text(button, fontWeight = FontWeight.Bold) }
            }
        }
    }
}
