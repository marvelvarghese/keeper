package ai.sourceplane.keeper

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.format.TextStyle as Named
import java.util.Locale
import keeper.frame.DataRow
import keeper.frame.DataView
import keeper.frame.Database
import keeper.frame.Property
import keeper.frame.Value
import keeper.frame.cardOf
import keeper.frame.columns
import keeper.frame.dateOf
import keeper.frame.dayWords
import keeper.frame.drawn
import keeper.frame.groupOf
import keeper.frame.monthDays
import keeper.frame.onDay
import keeper.frame.read
import keeper.frame.says
import keeper.frame.shownIn
import keeper.frame.typed
import keeper.frame.typedAs
import keeper.frame.writable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** A part of a view's rows. `names`: the linked rows' titles, by id. */
class Rows(val rows: List<DataRow>, val next: String?, val names: Map<String, String> = emptyMap())

/** The database that is open, in one of its views. The iPhone's is `Data.swift`. */
class Base(private val source: Source, private val scope: CoroutineScope, val row: PageRow) {
    var about by mutableStateOf<Database?>(null)
        private set
    var view by mutableStateOf<DataView?>(null)
        private set
    var rows by mutableStateOf<List<DataRow>?>(null)
        private set
    var names by mutableStateOf<Map<String, String>>(emptyMap())
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    /** There are more rows than were asked for. */
    var next by mutableStateOf<String?>(null)
        private set
    /** The calendar's month and day. */
    var day by mutableStateOf(LocalDate.now())
        private set
    /** The row whose sheet is there. */
    var picked by mutableStateOf<String?>(null)
    var naming by mutableStateOf(false)
    private var loading: Job? = null

    init {
        scope.launch {
            guarded {
                val now = source.database(row.id)
                about = now
                names = names + source.people().associate { it.id to it.name }
                view = now.views.firstOrNull { it.drawn != null } ?: now.views.firstOrNull()
                load()
            }
        }
    }

    private suspend fun guarded(work: suspend () -> Unit) = try {
        work()
        problem = null
    } catch (error: CancellationException) {
        throw error
    } catch (error: Exception) {
        problem = said(error)
    }

    fun show(other: DataView) {
        if (other == view) return
        view = other
        rows = null
        load()
    }

    fun go(to: LocalDate) {
        val moved = to.withDayOfMonth(1) != day.withDayOfMonth(1)
        day = to
        if (moved) load()
    }

    fun load(more: Boolean = false) {
        val of = view ?: return
        val base = about ?: return
        if (of.drawn == null) return
        // A calendar asks for the days it shows.
        val days = if (of.kind == "calendar") (base.dateOf(of) ?: return run { rows = emptyList() }).let { by -> monthDays(day).let { Triple(by.id, it.first(), it.last()) } } else null
        val from = if (more) next ?: return else null
        loading?.cancel()
        loading = scope.launch {
            guarded {
                val got = source.rows(row.id, of, from, days)
                rows = if (more) rows.orEmpty() + got.rows else got.rows
                names = names + got.names
                next = got.next
            }
        }
    }

    /** Shown at once; when the server says no, what it has comes back. */
    fun set(id: String, property: Property, value: Value?) {
        rows = rows?.map { if (it.id == id) it.copy(values = if (value == null) it.values - property.id else it.values + (property.id to value)) else it }
        scope.launch {
            try {
                source.setValue(id, property, value)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                load()
                loading?.join()
                problem = said(error)
            }
        }
    }

    fun add(title: String) {
        naming = false
        if (title.isBlank()) return
        val by = about?.let { base -> view?.takeIf { it.kind == "calendar" }?.let(base::dateOf) }
        scope.launch {
            guarded {
                source.addRow(row.id, title.trim(), if (by == null) emptyMap() else mapOf(by to Value.Day(day.toString())))
                load()
            }
        }
    }
}

private val COLOURS = mapOf(
    "gray" to Color(0xFF9B9A97), "brown" to Color(0xFF8D5B4C), "red" to Color(0xFFD1383D), "orange" to Color(0xFFC9651B), "yellow" to Color(0xFFB98E00),
    "green" to Color(0xFF3F7F57), "blue" to Color(0xFF2E6FA8), "purple" to Color(0xFF7446A8), "pink" to Color(0xFFB0417F),
)

@Composable
fun BaseScreen(base: Base, onMenu: () -> Unit) {
    val colours = MaterialTheme.colorScheme
    val about = base.about
    val view = base.view
    Column(Modifier.fillMaxSize().background(colours.background).statusBarsPadding()) {
        Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(R.drawable.ic_menu, "Menu", onMenu)
            Text(base.row.title, Modifier.weight(1f).padding(horizontal = 8.dp).semantics { heading() }, maxLines = 1, overflow = TextOverflow.Ellipsis, style = Titles.small.copy(colours.onBackground))
        }
        if (about != null) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), Arrangement.spacedBy(6.dp)) {
            for (one in about.views) {
                val on = one.id == view?.id
                Text(
                    one.name, Modifier.clip(CircleShape).background(if (on) colours.primary else colours.surfaceVariant).clickable { base.show(one) }.semantics { selected = on }.padding(horizontal = 16.dp, vertical = 10.dp),
                    color = if (on) colours.onPrimary else colours.onBackground, fontWeight = FontWeight.SemiBold, fontSize = 15.sp,
                )
            }
        }
        base.problem?.let { Text(it, Modifier.padding(horizontal = 22.dp, vertical = 8.dp), colours.error) }
        val rows = base.rows
        Box(Modifier.weight(1f).fillMaxWidth().padding(top = 10.dp)) {
            when {
                about == null || view == null -> if (base.problem == null) Saying("Opening")
                view.drawn == null -> Saying("This view is on the website for now.")
                rows == null -> if (base.problem == null) Saying("Opening")
                view.kind == "board" -> about.groupOf(view)?.let { Board(base, about, view, it, rows) } ?: Saying("A board needs a status or a select property.")
                view.kind == "calendar" -> about.dateOf(view)?.let { Days(base, about, view, it, rows) } ?: Saying("A calendar needs a date property.")
                rows.isEmpty() -> Saying("No rows yet.")
                view.kind == "table" -> Table(base, about, view, rows)
                else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 130.dp)) {
                    items(rows, key = { it.id }) { RowLine(base, about, view, it) }
                    more(base)
                }
            }
        }
    }
}

@Composable
private fun Saying(words: String) = Text(words, Modifier.padding(22.dp), MaterialTheme.colorScheme.onSurfaceVariant)

private fun androidx.compose.foundation.lazy.LazyListScope.more(base: Base) {
    if (base.next != null) item { TextButton({ base.load(more = true) }, Modifier.padding(horizontal = 12.dp)) { Text("Show more") } }
}

private fun nameOf(row: DataRow) = listOfNotNull(row.icon, row.title.ifBlank { "Untitled" }).joinToString(" ")

@Composable
private fun RowLine(base: Base, about: Database, view: DataView, row: DataRow) {
    Column(Modifier.fillMaxWidth().clickable { base.picked = row.id }.padding(horizontal = 22.dp, vertical = 11.dp)) {
        Text(nameOf(row), fontSize = 17.sp, fontWeight = FontWeight.Medium)
        val words = about.cardOf(row, view, base.names).joinToString(" · ") { it.second }
        if (words.isNotEmpty()) Text(words, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun Table(base: Base, about: Database, view: DataView, rows: List<DataRow>) {
    val colours = MaterialTheme.colorScheme
    val shown = about.shownIn(view)
    // Every line moves sideways with the others; the names stay.
    val side = rememberScrollState()
    @Composable
    fun line(name: String, cells: List<String>, bold: Boolean, onClick: (() -> Unit)?) {
        Row(Modifier.fillMaxWidth().then(if (onClick == null) Modifier else Modifier.clickable(onClick = onClick)).heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(name, Modifier.width(170.dp).padding(start = 22.dp, end = 10.dp), fontWeight = if (bold) FontWeight.SemiBold else FontWeight.Medium, color = if (bold) colours.onSurfaceVariant else colours.onBackground, fontSize = if (bold) 14.sp else 16.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Row(Modifier.weight(1f).horizontalScroll(side)) {
                for (cell in cells) Text(cell, Modifier.width(140.dp).padding(horizontal = 8.dp), color = if (bold) colours.onSurfaceVariant else colours.onBackground, fontSize = if (bold) 14.sp else 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        HorizontalDivider()
    }
    Column {
        line("Name", shown.map { it.name }, true, null)
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 130.dp)) {
            items(rows, key = { it.id }) { row -> line(nameOf(row), shown.map { it.says(row.values[it.id], base.names) }, false) { base.picked = row.id } }
            more(base)
        }
    }
}

@Composable
private fun Board(base: Base, about: Database, view: DataView, by: Property, rows: List<DataRow>) {
    val colours = MaterialTheme.colorScheme
    LazyRow(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 18.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        items(columns(by, rows, view.hideEmpty), key = { it.option?.id ?: "" }) { column ->
            LazyColumn(Modifier.width(280.dp).fillMaxHeight(), contentPadding = PaddingValues(bottom = 130.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                item {
                    Row(Modifier.padding(vertical = 6.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                        Box(Modifier.size(10.dp).clip(CircleShape).background(COLOURS[column.option?.colour] ?: colours.onSurfaceVariant))
                        Text(column.option?.name ?: "No ${by.name.lowercase()}", Modifier.semantics { heading() }, fontWeight = FontWeight.SemiBold)
                        Text("${column.rows.size}", color = colours.onSurfaceVariant)
                    }
                }
                items(column.rows, key = { it.id }) { row ->
                    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(colours.surfaceVariant).clickable { base.picked = row.id }.padding(14.dp)) {
                        Text(nameOf(row), fontWeight = FontWeight.Medium)
                        for ((_, words) in about.cardOf(row, view, base.names, by)) Text(words, color = colours.onSurfaceVariant, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                if (column.option == null) more(base)
            }
        }
    }
}

@Composable
private fun Days(base: Base, about: Database, view: DataView, by: Property, rows: List<DataRow>) {
    val colours = MaterialTheme.colorScheme
    val month = base.day
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 130.dp)) {
        item {
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                TextButton({ base.go(month.minusMonths(1).withDayOfMonth(1)) }, Modifier.semantics { contentDescription = "Month before" }) { Text("‹", fontSize = 22.sp) }
                Text("${month.month.getDisplayName(Named.FULL, Locale.ENGLISH)} ${month.year}", Modifier.weight(1f), textAlign = TextAlign.Center, fontWeight = FontWeight.SemiBold)
                TextButton({ base.go(month.plusMonths(1).withDayOfMonth(1)) }, Modifier.semantics { contentDescription = "Month after" }) { Text("›", fontSize = 22.sp) }
            }
            Column(Modifier.padding(horizontal = 14.dp)) {
                Row { for (name in listOf("M", "T", "W", "T", "F", "S", "S")) Text(name, Modifier.weight(1f), colours.onSurfaceVariant, textAlign = TextAlign.Center, fontSize = 13.sp) }
                for (week in monthDays(month).chunked(7)) Row {
                    for (day in week) {
                        val some = onDay(rows, by, day).size
                        val on = day == base.day
                        Column(
                            Modifier.weight(1f).height(48.dp).clip(RoundedCornerShape(12.dp)).background(if (on) colours.primary else Color.Transparent).clickable { base.go(day) }
                                .semantics(mergeDescendants = true) {
                                    contentDescription = "${dayWords(day.toString())}, ${if (some == 1) "1 row" else "$some rows"}"
                                    selected = on
                                },
                            Arrangement.Center, Alignment.CenterHorizontally,
                        ) {
                            Text("${day.dayOfMonth}", color = if (on) colours.onPrimary else if (day.month == month.month) colours.onBackground else colours.onSurfaceVariant.copy(alpha = 0.5f), fontWeight = if (day == LocalDate.now()) FontWeight.Bold else FontWeight.Normal)
                            Box(Modifier.size(6.dp).clip(CircleShape).background(if (some > 0) Mark else Color.Transparent))
                        }
                    }
                }
            }
            HorizontalDivider(Modifier.padding(top = 8.dp))
        }
        val here = onDay(rows, by, base.day)
        if (here.isEmpty()) item { Saying("Nothing on ${dayWords(base.day.toString())}.") }
        items(here, key = { it.id }) { RowLine(base, about, view, it) }
        more(base)
    }
}

/** One row, over its view: every property, and the way to its page. */
@Composable
fun RowSheet(base: Base, onOpen: (DataRow) -> Unit) {
    val about = base.about ?: return
    val row = base.rows?.firstOrNull { it.id == base.picked } ?: return
    val colours = MaterialTheme.colorScheme
    Box(Modifier.fillMaxSize()) {
        Behind { base.picked = null }
        Column(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().fillMaxHeight(0.8f).clip(RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
                .background(colours.background).pointerInput(Unit) { detectTapGestures {} }.navigationBarsPadding(),
        ) {
            Row(Modifier.fillMaxWidth().padding(start = 22.dp, end = 10.dp, top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(nameOf(row), Modifier.weight(1f).semantics { heading() }, maxLines = 2, overflow = TextOverflow.Ellipsis, style = Titles.small.copy(colours.onBackground))
                TextButton({ onOpen(row) }) { Text("Open page") }
                TextButton({ base.picked = null }) { Text("Done", fontWeight = FontWeight.Bold) }
            }
            base.problem?.let { Text(it, Modifier.padding(horizontal = 22.dp, vertical = 6.dp), colours.error) }
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
                for (property in about.properties) PropertyLine(property, row.values[property.id], base.names) { base.set(row.id, property, it) }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PropertyLine(property: Property, value: Value?, names: Map<String, String>, onSet: (Value?) -> Unit) {
    val colours = MaterialTheme.colorScheme
    var open by remember { mutableStateOf(false) }
    val words = property.says(value, names)
    Box {
        Row(
            Modifier.fillMaxWidth().then(
                if (!property.writable) Modifier else Modifier.clickable { if (property.kind == "checkbox") onSet(Value.Flag((value as? Value.Flag)?.on != true)) else open = true },
            ).semantics(mergeDescendants = true) { contentDescription = "${property.name}: ${words.ifEmpty { "Empty" }}" }.heightIn(min = 52.dp).padding(horizontal = 22.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(property.name, Modifier.width(120.dp), colours.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (property.kind == "checkbox") {
                val on = (value as? Value.Flag)?.on == true
                Box(Modifier.size(22.dp).clip(RoundedCornerShape(6.dp)).border(2.dp, colours.onBackground, RoundedCornerShape(6.dp)).background(if (on) colours.primary else Color.Transparent), Alignment.Center) { if (on) Text("✓", color = colours.onPrimary, fontSize = 14.sp) }
            } else Text(words.ifEmpty { "Empty" }, Modifier.weight(1f), if (words.isEmpty()) colours.onSurfaceVariant else colours.onBackground)
        }
        if (!open) return@Box
        when {
            property.typed -> TypeIn(property, value, { open = false }, onSet)
            property.kind == "date" -> {
                val was = value as? Value.Day
                val state = rememberDatePickerState(was?.let { LocalDate.parse(it.start.take(10)).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() })
                DatePickerDialog({ open = false }, {
                    TextButton({
                        open = false
                        state.selectedDateMillis?.let { onSet(Value.Day(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString())) }
                    }) { Text("Set") }
                }, dismissButton = {
                    if (was != null) TextButton({
                        open = false
                        onSet(null)
                    }) { Text("Clear") }
                }) { DatePicker(state) }
            }
            else -> DropdownMenu(true, { open = false }) {
                val many = (value as? Value.Many)?.ids.orEmpty()
                val one = (value as? Value.Words)?.text
                for (option in property.options) {
                    val on = option.id == one || option.id in many
                    DropdownMenuItem({ Text(option.name, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal) }, {
                        if (property.kind == "multi_select") onSet((if (on) many - option.id else many + option.id).takeIf { it.isNotEmpty() }?.let(Value::Many))
                        else {
                            open = false
                            onSet(Value.Words(option.id))
                        }
                    }, leadingIcon = { Box(Modifier.size(10.dp).clip(CircleShape).background(COLOURS[option.colour] ?: colours.onSurfaceVariant)) }, trailingIcon = { if (on) Text("✓") })
                }
                if (value != null) DropdownMenuItem({ Text("Clear", color = colours.onSurfaceVariant) }, {
                    open = false
                    onSet(null)
                })
            }
        }
    }
}

@Composable
private fun TypeIn(property: Property, value: Value?, onClose: () -> Unit, onSet: (Value?) -> Unit) {
    var text by rememberSaveable { mutableStateOf(property.typedAs(value)) }
    var wrong by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onClose,
        {
            TextButton({
                val (next, why) = property.read(text)
                wrong = why
                if (why == null) {
                    onClose()
                    if (next != value) onSet(next)
                }
            }) { Text("Save", fontWeight = FontWeight.Bold) }
        },
        dismissButton = { TextButton(onClose) { Text("Cancel") } },
        title = { Text(property.name) },
        text = {
            OutlinedTextField(text, {
                text = it
                wrong = null
            }, Modifier.fillMaxWidth().semantics { contentDescription = "New ${property.name}" }, isError = wrong != null, supportingText = wrong?.let { { Text(it) } })
        },
    )
}
