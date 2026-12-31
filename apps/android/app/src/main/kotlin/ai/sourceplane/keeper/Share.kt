package ai.sourceplane.keeper

import android.content.Context
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import keeper.frame.Access
import keeper.frame.AccessLine
import keeper.frame.Change
import keeper.frame.Choice
import keeper.frame.Person
import keeper.frame.Role
import keeper.frame.Who
import keeper.frame.change
import keeper.frame.invitee
import keeper.frame.lines
import keeper.frame.notPublished
import keeper.frame.notShared
import keeper.frame.suggest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Who can open the page that is open. The iPhone's is `Share.swift`. */
class Sharing(private val source: Source, private val scope: CoroutineScope) {
    var page by mutableStateOf<PageRow?>(null)
        private set
    var access by mutableStateOf<Access?>(null)
        private set
    var people by mutableStateOf<List<Person>>(emptyList())
        private set
    /** Where anyone can read it, once it is published. */
    var published by mutableStateOf<String?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
    var busy by mutableStateOf(false)
        private set

    fun show(of: PageRow) {
        page = of
        access = null
        published = null
        problem = null
        work(::said) {}
    }

    fun close() {
        page = null
    }

    private suspend fun load(of: PageRow) {
        val now = source.access(of.id)
        val address = source.published(of.id)
        val known = people.ifEmpty { source.people() }
        if (page?.id != of.id) return
        access = now
        published = address
        people = known
    }

    private fun work(why: (Exception) -> String, done: () -> Unit = {}, act: suspend (String) -> Unit) {
        val of = page ?: return
        if (busy) return
        busy = true
        problem = null
        scope.launch {
            try {
                act(of.id)
                done()
                load(of)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                problem = why(error)
            } finally {
                busy = false
            }
        }
    }

    fun change(line: AccessLine, next: Choice) {
        access?.change(line, next)?.let { change -> apply(change) }
    }

    fun apply(change: Change, done: () -> Unit = {}) = work({ if (it is ApiError) notShared(it.status, it.code) else said(it) }, done) { source.share(it, change) }
    fun publish(on: Boolean) = work({ if (it is ApiError) notPublished(it.status, it.code) else said(it) }) { source.publish(it, on) }
}

private fun pass(context: Context, words: String) = context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, words), null))

@Composable
fun ShareSheet(app: AppModel) {
    val sharing = app.sharing
    val page = sharing.page ?: return
    val access = sharing.access
    val colours = MaterialTheme.colorScheme
    val context = LocalContext.current
    Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.25f)).clickable(onClickLabel = "Close", onClick = sharing::close)) {
        Column(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().fillMaxHeight(0.86f).clip(RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
                .background(colours.background).pointerInput(Unit) { detectTapGestures {} }.imePadding().navigationBarsPadding(),
        ) {
            Row(Modifier.fillMaxWidth().padding(start = 22.dp, end = 10.dp, top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Share", Modifier.weight(1f).semantics { heading() }, style = Titles.small.copy(colours.onBackground))
                app.source.address(page.id)?.let { address -> TextButton({ pass(context, address) }) { Text("Send link") } }
                TextButton(sharing::close) { Text("Done", fontWeight = FontWeight.Bold) }
            }
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 22.dp)) {
                sharing.problem?.let { Text(it, Modifier.padding(vertical = 8.dp), colours.error) }
                if (access == null) {
                    if (sharing.busy) Text("Looking who can open it", Modifier.padding(vertical = 14.dp), colours.onSurfaceVariant)
                    return@Column
                }
                if (access.canShare) Invite(sharing, access)
                for (line in access.lines(app.source.account.workspace, sharing.people)) LineOf(line, !sharing.busy) { sharing.change(line, it) }
                if (!access.canShare) Text("Only people with full access can change this.", Modifier.padding(vertical = 8.dp), color = colours.onSurfaceVariant, fontSize = 14.sp)
                HorizontalDivider(Modifier.padding(vertical = 14.dp))
                Publish(sharing, access) { pass(context, it) }
                Spacer(Modifier.height(24.dp))
            }
        }
    }
}

@Composable
private fun Invite(sharing: Sharing, access: Access) {
    val colours = MaterialTheme.colorScheme
    var text by remember { mutableStateOf("") }
    var picked by remember { mutableStateOf<Person?>(null) }
    var role by remember { mutableStateOf(Role.Edit) }
    Row(Modifier.fillMaxWidth().padding(top = 6.dp).clip(RoundedCornerShape(14.dp)).background(colours.surfaceVariant).padding(start = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f).heightIn(min = 52.dp), Alignment.CenterStart) {
            if (text.isEmpty()) Text("Email or name", color = colours.onSurfaceVariant, fontSize = 17.sp)
            BasicTextField(
                text,
                {
                    text = it
                    picked = null
                    sharing.problem = null
                },
                Modifier.fillMaxWidth().semantics { contentDescription = "Email or name" }, singleLine = true,
                textStyle = TextStyle(colours.onBackground, 17.sp), cursorBrush = SolidColor(colours.onBackground), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
            )
        }
        Pick(role.label, "Role: ${role.label}", Role.entries.map { Choice.As(it) }, true) { role = (it as Choice.As).role }
    }
    if (picked == null) for (one in access.suggest(text, sharing.people)) TextButton({
        picked = one
        text = one.name
    }) { Text(listOfNotNull(one.name, one.email.takeIf { it != one.name }).joinToString(" · "), maxLines = 1, overflow = TextOverflow.Ellipsis) }
    TextButton({
        val who = picked?.let { Who.Member(it.id) } ?: invitee(text, sharing.people)
        if (who == null) sharing.problem = "Pick a member, or type an email address."
        else sharing.apply(Change.Give(who, role)) {
            text = ""
            picked = null
        }
    }, enabled = text.isNotBlank() && !sharing.busy) { Text("Invite", fontWeight = FontWeight.Bold) }
}

@Composable
private fun LineOf(line: AccessLine, enabled: Boolean, onChoose: (Choice) -> Unit) {
    val colours = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(line.label, fontSize = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            line.detail?.let { Text(it, color = colours.onSurfaceVariant, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
        if (line.choices.isEmpty()) Text(line.value.label, color = colours.onSurfaceVariant, fontSize = 15.sp)
        else Pick(line.value.label, "${line.label}: ${line.value.label}", line.choices, enabled, onChoose)
    }
}

@Composable
private fun Pick(now: String, name: String, choices: List<Choice>, enabled: Boolean, onChoose: (Choice) -> Unit) {
    var choosing by remember { mutableStateOf(false) }
    Box {
        TextButton({ choosing = true }, Modifier.semantics { contentDescription = name }, enabled) { Text("$now ▾") }
        DropdownMenu(choosing, { choosing = false }) {
            for (one in choices) DropdownMenuItem({ Text(one.label, color = if (one == Choice.Remove) MaterialTheme.colorScheme.error else Color.Unspecified) }, {
                choosing = false
                onChoose(one)
            })
        }
    }
}

@Composable
private fun Publish(sharing: Sharing, access: Access, onPass: (String) -> Unit) {
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    val address = sharing.published
    Text("On the web", Modifier.semantics { heading() }, fontWeight = FontWeight.SemiBold)
    if (address != null) {
        Text(address, Modifier.padding(vertical = 6.dp), quiet, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Row {
            TextButton({ onPass(address) }) { Text("Send public link") }
            if (access.canShare) TextButton({ sharing.publish(false) }, enabled = !sharing.busy) { Text("Unpublish") }
        }
        return
    }
    Text("Anyone with the link can read this page and the pages under it, without signing in. Restricted pages stay private.", Modifier.padding(vertical = 6.dp), quiet, lineHeight = 22.sp)
    if (!access.mayPublish) Text(notPublished(0, "turned_off_by_workspace"), color = quiet)
    else if (access.canShare) TextButton({ sharing.publish(true) }, enabled = !sharing.busy) { Text("Publish to web") }
    else Text("Not published. Someone with full access can publish it.", color = quiet)
}
