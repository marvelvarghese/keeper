package ai.sourceplane.keeper

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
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
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import keeper.document.Block
import keeper.document.Span
import keeper.editor.Editor
import keeper.editor.words
import keeper.frame.BriefGroup
import keeper.frame.BriefRow
import org.json.JSONObject

/**
 * Stands before the first letter of each field: a keyboard says nothing when
 * Backspace is pressed at the start of one, but it does take this out.
 */
private const val START = "\u200B"

private val KINDS = listOf(
    Triple("Text", "paragraph", 0),
    Triple("Heading 1", "heading", 1),
    Triple("Heading 2", "heading", 2),
    Triple("Heading 3", "heading", 3),
    Triple("List", "bulletListItem", 0),
    Triple("Numbered list", "numberedListItem", 0),
    Triple("To-do", "checkListItem", 0),
    Triple("Quote", "quote", 0),
    Triple("Callout", "callout", 0),
    Triple("Code", "codeBlock", 0),
)

/** Where the person is writing. */
private data class Writing(val block: String, val from: Int, val until: Int)

/** `before`: what was left open for the meeting this page is of. */
@Composable
fun PageScreen(model: EditorModel, title: String, comments: Comments, onShare: () -> Unit, before: List<BriefGroup> = emptyList(), onBefore: (BriefRow) -> Unit = {}, onMenu: () -> Unit) {
    var writing by remember { mutableStateOf<Writing?>(null) }
    LaunchedEffect(writing != null) { model.caretIn = writing != null }
    DisposableEffect(Unit) { onDispose { model.caretIn = false } }
    val list = rememberLazyListState()
    val focus = LocalFocusManager.current
    // A new line made below the last one on the screen is brought into view, or it could not take the caret.
    LaunchedEffect(model.caret) {
        val asked = model.caret ?: return@LaunchedEffect
        val index = model.blocks.indexOfFirst { it.id == asked.block }
        val at = index + if (before.isEmpty()) 0 else 1
        if (index >= 0 && list.layoutInfo.visibleItemsInfo.none { it.index == at }) list.scrollToItem(at)
    }
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).statusBarsPadding().imePadding()) {
        Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(R.drawable.ic_menu, "Menu", onMenu)
            Text(title, Modifier.weight(1f).padding(horizontal = 8.dp), maxLines = 1, fontWeight = FontWeight.SemiBold)
            Text(
                when (model.saved) {
                    Saved.Here -> "Sample"
                    Saved.Saving -> "Saving"
                    Saved.Yes -> "Saved"
                    Saved.Offline -> "Kept on this phone"
                    Saved.ReadOnly -> "Read only"
                },
                Modifier.padding(end = 8.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                fontSize = 14.sp,
            )
            IconButton(R.drawable.ic_share, "Share") {
                focus.clearFocus()
                onShare()
            }
            Box {
                IconButton(R.drawable.ic_comment, if (comments.open == 0) "Comments" else "Comments, ${comments.open} open") {
                    focus.clearFocus()
                    comments.show()
                }
                if (comments.open > 0) Box(Modifier.align(Alignment.TopEnd).padding(10.dp).size(9.dp).clip(RoundedCornerShape(5.dp)).background(Mark))
            }
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), list, PaddingValues(bottom = 120.dp)) {
            if (before.isNotEmpty()) item(key = "before the meeting") {
                BriefGroups(before, Modifier.padding(horizontal = 20.dp), onBefore)
                HorizontalDivider(Modifier.padding(horizontal = 20.dp, vertical = 12.dp))
            }
            items(model.blocks, key = { it.id }) { block ->
                BlockRow(model, block, numberOf(model.blocks, block), onWriting = { writing = it }, onLeft = { if (writing?.block == block.id) writing = null })
            }
        }
        val at = writing
        if (at != null && model.saved != Saved.ReadOnly) {
            HorizontalDivider()
            Tools(model, at, onComment = {
                focus.clearFocus()
                comments.show(at.block)
            }) { focus.clearFocus() }
        } else Spacer(Modifier.navigationBarsPadding())
    }
}

/** "3." is counted, never stored: the lines of its list before it, as deep as it. */
private fun numberOf(blocks: List<Block>, block: Block): Int {
    if (block.kind != "numberedListItem") return 0
    var count = 1
    for (before in blocks.subList(0, blocks.indexOf(block)).asReversed()) {
        if (before.depth > block.depth) continue
        if (before.depth < block.depth || before.kind != block.kind) break
        count++
    }
    return count
}

@Composable
private fun BlockRow(model: EditorModel, block: Block, number: Int, onWriting: (Writing) -> Unit, onLeft: () -> Unit) {
    val props = remember(block.props) { JSONObject(block.props) }
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    val side = Modifier.fillMaxWidth().padding(start = 20.dp + 22.dp * block.depth.toInt(), end = 20.dp)
    if (!block.editable) return Other(block, props, side)
    val style = styleOf(block.kind, props.optInt("level", 1))
    Row(side.padding(top = if (block.kind == "heading") 18.dp else 3.dp, bottom = 3.dp)) {
        when (block.kind) {
            "bulletListItem" -> Text("•", Modifier.width(22.dp), style = style)
            "numberedListItem" -> Text("$number.", Modifier.widthIn(min = 26.dp), style = style, color = quiet)
            "toggleListItem" -> Text("▾", Modifier.width(22.dp), style = style, color = quiet)
            "quote" -> Box(Modifier.padding(end = 14.dp).width(3.dp).height(26.dp).background(MaterialTheme.colorScheme.onBackground))
            "checkListItem" -> Checkbox(
                props.optBoolean("checked"),
                { model.editor.check(block.id, it) },
                Modifier.size(28.dp).padding(end = 6.dp).semantics { contentDescription = "Done: ${block.words}" },
                enabled = model.saved != Saved.ReadOnly,
            )
        }
        val box = when (block.kind) {
            "codeBlock", "callout" -> Modifier.clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.surfaceVariant).padding(12.dp)
            else -> Modifier
        }
        Row(box.weight(1f)) {
            if (block.kind == "callout") Text(props.optString("emoji"), Modifier.padding(end = 8.dp), style = style)
            Field(model, block, style, onWriting, onLeft)
        }
    }
}

@Composable
private fun Field(model: EditorModel, block: Block, style: TextStyle, onWriting: (Writing) -> Unit, onLeft: () -> Unit) {
    val words = block.words
    var value by remember { mutableStateOf(TextFieldValue(START + words)) }
    // What the document says wins, but never while a word is being composed: that would break Malayalam or Japanese typing.
    if (value.text != START + words && value.composition == null) {
        val at = value.selection.end.coerceIn(1, words.length + 1)
        value = TextFieldValue(START + words, TextRange(at))
    }
    val focus = remember { FocusRequester() }
    LaunchedEffect(model.caret) {
        val asked = model.caret ?: return@LaunchedEffect
        if (asked.block != block.id) return@LaunchedEffect
        value = TextFieldValue(START + block.words, TextRange((asked.at + 1).coerceIn(1, block.words.length + 1)))
        focus.requestFocus()
        model.took(asked)
    }
    BasicTextField(
        value = value,
        onValueChange = { next ->
            if (!next.text.startsWith(START)) {
                // Only the mark before the first letter is gone: Backspace at the start.
                if (next.text == value.text.removePrefix(START)) {
                    if (!model.typedAhead(block.id, "")) model.editor.backspaceAtStart(block.id)
                    return@BasicTextField
                }
            }
            val text = next.text.replace(START, "")
            val shift = if (next.text.startsWith(START)) 0 else 1
            val held = value.text.removePrefix(START)
            if (text != held && model.typedAhead(block.id, Editor.difference(held, text, next.selection.end + shift - 1).third)) return@BasicTextField
            val selection = TextRange((next.selection.start + shift).coerceIn(1, text.length + 1), (next.selection.end + shift).coerceIn(1, text.length + 1))
            value = next.copy(text = START + text, selection = selection)
            onWriting(Writing(block.id, selection.min - 1, selection.max - 1))
            model.editor.typed(block.id, text, selection.end - 1)
        },
        modifier = Modifier
            .fillMaxWidth()
            .focusRequester(focus)
            .onFocusChanged { if (it.isFocused) onWriting(Writing(block.id, value.selection.min - 1, value.selection.max - 1)) else onLeft() }
            .semantics { contentDescription = block.id },
        readOnly = model.saved == Saved.ReadOnly,
        textStyle = style,
        cursorBrush = SolidColor(MaterialTheme.colorScheme.onBackground),
        visualTransformation = Styled(block.spans, MaterialTheme.colorScheme.surfaceVariant),
    )
}

@Composable
private fun styleOf(kind: String, level: Int): TextStyle {
    val ink = MaterialTheme.colorScheme.onBackground
    return when {
        kind == "heading" && level == 1 -> Titles.large.copy(ink)
        kind == "heading" && level == 2 -> Titles.medium.copy(ink)
        kind == "heading" -> Titles.small.copy(ink)
        kind == "codeBlock" -> TextStyle(ink, 15.sp, fontFamily = FontFamily.Monospace, lineHeight = 22.sp)
        else -> TextStyle(ink, 17.sp, lineHeight = 26.sp)
    }
}

/** The styles of the document over the words of the field, and a name for each thing that is not text. */
private class Styled(private val spans: List<Span>, private val shade: Color) : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val out = AnnotatedString.Builder(START)
        // Where each unit of the field is in what is shown.
        val shown = IntArray(text.length + 1)
        var at = 1
        for (span in spans) {
            val name = span.atom?.let { labelOf(it, span.props) }
            if (name != null) {
                if (at < text.length) shown[at] = out.length
                out.pushStyle(SpanStyle(fontWeight = FontWeight.Medium, background = shade))
                out.append(name)
                out.pop()
                at++
                continue
            }
            out.pushStyle(styleOf(span))
            for (unit in span.text) {
                if (at < text.length) shown[at] = out.length
                out.append(unit)
                at++
            }
            out.pop()
        }
        // While a word is being composed the field is ahead of the document: then the field as it is.
        if (at != text.length) return TransformedText(text, OffsetMapping.Identity)
        shown[text.length] = out.length
        val whole = out.toAnnotatedString()
        return TransformedText(
            whole,
            object : OffsetMapping {
                override fun originalToTransformed(offset: Int) = shown[offset.coerceIn(0, text.length)]
                override fun transformedToOriginal(offset: Int): Int {
                    val found = shown.indexOfLast { it <= offset }
                    return found.coerceIn(0, text.length)
                }
            },
        )
    }

    override fun equals(other: Any?) = other is Styled && other.spans == spans && other.shade == shade
    override fun hashCode() = spans.hashCode()

    private fun styleOf(span: Span): SpanStyle {
        val marks = span.marks.associate { it.name to it.value }
        val lines = listOfNotNull(
            TextDecoration.Underline.takeIf { "underline" in marks || "link" in marks },
            TextDecoration.LineThrough.takeIf { "strike" in marks },
        )
        return SpanStyle(
            color = marks["textColor"]?.let { COLOURS[it] } ?: Color.Unspecified,
            background = marks["backgroundColor"]?.let { COLOURS[it]?.copy(alpha = 0.25f) } ?: if ("code" in marks) shade else Color.Unspecified,
            fontWeight = FontWeight.Bold.takeIf { "bold" in marks },
            fontStyle = FontStyle.Italic.takeIf { "italic" in marks },
            fontFamily = FontFamily.Monospace.takeIf { "code" in marks },
            textDecoration = if (lines.isEmpty()) null else TextDecoration.combine(lines),
        )
    }
}

private val COLOURS = mapOf(
    "gray" to Color(0xFF9B9A97), "brown" to Color(0xFF8D5B4C), "red" to Color(0xFFD1383D), "orange" to Color(0xFFC9651B), "yellow" to Color(0xFFB98E00),
    "green" to Color(0xFF3F7F57), "blue" to Color(0xFF2E6FA8), "purple" to Color(0xFF7446A8), "pink" to Color(0xFFB0417F),
)

private fun labelOf(kind: String, props: String): String {
    val all = runCatching { JSONObject(props) }.getOrDefault(JSONObject())
    fun first(vararg names: String) = names.firstNotNullOfOrNull { all.optString(it).takeIf { word -> word.isNotBlank() } }
    return when (kind) {
        "mention" -> "@" + (first("label", "name") ?: "someone")
        "pageLink" -> first("title", "label") ?: "Page"
        "dateMention" -> first("date", "start", "label") ?: "Date"
        "inlineEquation" -> first("latex") ?: "Equation"
        else -> kind
    }
}

/** What is not written in here: shown, or named, and left as it is. */
@Composable
private fun Other(block: Block, props: JSONObject, side: Modifier) {
    // The columns' blocks follow as their own rows.
    if (block.kind == "column" || block.kind == "columnList") return
    if (block.kind == "divider") return HorizontalDivider(side.padding(vertical = 14.dp))
    val name = when (block.kind) {
        "image" -> "Picture"
        "tableOfContents" -> "Contents"
        "syncedBlock" -> "Synced block"
        else -> block.kind.replaceFirstChar { it.uppercase() }
    }
    val more = listOf("caption", "title", "name", "label", "url").firstNotNullOfOrNull { props.optString(it).takeIf { word -> word.isNotBlank() } }
    Column(side.padding(vertical = 6.dp).clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surfaceVariant).padding(14.dp).semantics { contentDescription = block.id }) {
        Text(name, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
        Text(more ?: if (block.known) "Open it on the web to change it" else "This app does not know this yet. It is kept as it is.", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 14.sp)
    }
}

@Composable
private fun Tools(model: EditorModel, at: Writing, onComment: () -> Unit, onDone: () -> Unit) {
    var choosing by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()), Arrangement.spacedBy(2.dp), Alignment.CenterVertically) {
            Box {
                Tool("Aa", "Kind of block") { choosing = true }
                DropdownMenu(choosing, { choosing = false }) {
                    for ((name, kind, level) in KINDS) {
                        DropdownMenuItem({ Text(name) }, {
                            choosing = false
                            model.editor.turnInto(at.block, kind, level, at.until)
                        })
                    }
                }
            }
            for ((letter, name, style) in listOf(Triple("B", "Bold", "bold"), Triple("I", "Italic", "italic"), Triple("U", "Underline", "underline"), Triple("S", "Strikethrough", "strike"), Triple("<>", "Code", "code"))) {
                val on = at.from < at.until && model.editor.hasAll(at.block, at.from, at.until, style)
                Tool(letter, name, at.from < at.until, on) { model.editor.toggle(at.block, at.from, at.until, style) }
            }
            Tool("+", "New line below") { model.editor.insertAfter(at.block) }
            Tool("↶", "Undo", model.canUndo) { model.editor.undo() }
            Tool("↷", "Redo", model.canRedo) { model.editor.redo() }
            IconButton(R.drawable.ic_comment, "Comment on this", onComment)
        }
        TextButton(onDone) { Text("Done") }
    }
}

@Composable
private fun Tool(letter: String, name: String, enabled: Boolean = true, on: Boolean = false, onClick: () -> Unit) {
    val colours = MaterialTheme.colorScheme
    Box(
        Modifier.size(48.dp).clip(RoundedCornerShape(12.dp)).background(if (on) colours.surfaceVariant else Color.Transparent)
            .clickable(enabled, onClick = onClick).semantics { contentDescription = name },
        Alignment.Center,
    ) { Text(letter, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = if (enabled) colours.onBackground else colours.onSurfaceVariant.copy(alpha = 0.4f)) }
}
