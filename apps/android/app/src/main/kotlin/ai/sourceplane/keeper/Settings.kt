package ai.sourceplane.keeper

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

data class Member(val id: String, val name: String, val email: String?, val role: String)

/** How the person's recordings are kept. `notice`: their own words for the others, or null for ours. */
data class Habits(val writeNotes: Boolean, val hideNumbers: Boolean, val notice: String?)

/** You, how your meetings are kept, the workspace, and the trash. The rest is on the website. */
fun LazyListScope.settings(app: AppModel) {
    val who = app.source.account
    item { Entry("Name", who.displayName ?: "Not set") { app.changing = Changing.Name } }
    item { Entry("Email", who.email ?: "Not signed in", null) }
    if (app.refused.isNotEmpty()) {
        part("Not taken by the server")
        items(app.refused, key = { "refused ${it.key}" }) { one -> Entry(one.title, "Send it somewhere or put it away") { app.reading = one } }
    }
    part("Your meetings")
    val habits = app.habits.rows?.firstOrNull()
    item { app.habits.problem?.let { Quiet(it) } }
    if (habits != null) {
        item { Toggle("Write the notes by itself", "When a recording of yours has been written out", habits.writeNotes) { app.keep(habits.copy(writeNotes = it)) } }
        item { Toggle("Hide numbers", "Cards, bank accounts, IDs, phones and addresses are taken out of what was said", habits.hideNumbers) { app.keep(habits.copy(hideNumbers = it)) } }
        item { Entry("What the others are told", habits.notice ?: "Keeper's own words") { app.changing = Changing.Notice } }
    }
    part(who.workspace)
    item { app.members.problem?.let { Quiet(it) } }
    items(app.members.rows.orEmpty(), key = { it.id }) { one -> Entry(one.name, listOfNotNull(one.role, one.email.takeIf { it != one.name }).joinToString(" · "), null) }
    part("Trash")
    item { app.trashed.problem?.let { Quiet(it) } }
    if (app.trashed.rows?.isEmpty() == true) item { Quiet("Nothing in the trash.") }
    items(app.trashed.rows.orEmpty(), key = { "trash ${it.id}" }) { row ->
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 24.dp, end = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(listOfNotNull(row.icon, row.title).joinToString(" "), Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 17.sp)
            TextButton({ app.restore(row) }, Modifier.semantics { contentDescription = "Put back ${row.title}" }) { Text("Put back") }
        }
    }
    item { Quiet("Everything else, like templates, integrations and security, is on the website.") }
    item { TextButton({ app.changing = Changing.Leaving }, Modifier.padding(horizontal = 12.dp)) { Text("Sign out", color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.SemiBold) } }
}

private fun LazyListScope.part(words: String) = item { Text(words, Modifier.padding(start = 24.dp, end = 24.dp, top = 22.dp, bottom = 4.dp), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 14.sp, fontWeight = FontWeight.SemiBold) }

@Composable
private fun Entry(name: String, words: String, onClick: (() -> Unit)?) = Column(
    Modifier.fillMaxWidth().then(if (onClick == null) Modifier else Modifier.clickable(role = Role.Button, onClick = onClick)).heightIn(min = 56.dp).padding(horizontal = 24.dp, vertical = 8.dp),
) {
    Text(name, fontSize = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    Text(words, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 15.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun Toggle(name: String, words: String, on: Boolean, onChange: (Boolean) -> Unit) = Row(
    Modifier.fillMaxWidth().toggleable(on, role = Role.Switch, onValueChange = onChange).padding(horizontal = 24.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
) {
    Column(Modifier.weight(1f).padding(end = 12.dp)) {
        Text(name, fontSize = 17.sp)
        Text(words, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 15.sp, lineHeight = 20.sp)
    }
    Switch(on, null)
}

/** Writing that the server did not take: a page that is gone, or closed to this person. It is only here. */
@Composable
fun RefusedDialog(app: AppModel) {
    val one = app.reading ?: return
    val context = LocalContext.current
    AlertDialog(
        { app.reading = null },
        { TextButton({ pass(context, "${one.title}\n\n${one.words}") }) { Text("Send it somewhere", fontWeight = FontWeight.Bold) } },
        dismissButton = { TextButton({ app.forget(one) }) { Text("Delete it", color = MaterialTheme.colorScheme.error) } },
        title = { Text(one.title) },
        text = { Text(one.words, Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState())) },
    )
}

enum class Changing { Name, Notice, Leaving }

@Composable
fun ChangeDialog(app: AppModel) {
    val what = app.changing ?: return
    val close = { app.changing = null }
    if (what == Changing.Leaving) return AlertDialog(
        close,
        {
            TextButton({
                close()
                app.leave()
            }) { Text("Sign out", color = MaterialTheme.colorScheme.error) }
        },
        dismissButton = { TextButton(close) { Text("Cancel") } },
        title = { Text("Sign out of Keeper?") },
        text = { Text(if (app.unsaved) "Something you did here has not reached the server yet. It is lost if you sign out now." else "Your notes stay in your workspace.") },
    )
    val name = what == Changing.Name
    var text by remember(what) { mutableStateOf((if (name) app.source.account.displayName else app.habits.rows?.firstOrNull()?.notice).orEmpty()) }
    AlertDialog(
        close,
        {
            TextButton({
                close()
                if (name) app.call(text) else app.habits.rows?.firstOrNull()?.let { app.keep(it.copy(notice = text.trim().ifEmpty { null })) }
            }) { Text("Save", fontWeight = FontWeight.Bold) }
        },
        dismissButton = { TextButton(close) { Text("Cancel") } },
        title = { Text(if (name) "Your name" else "What the others are told") },
        text = {
            Column {
                OutlinedTextField(text, { text = it.take(if (name) 100 else 1000) }, Modifier.fillMaxWidth().semantics { contentDescription = "New words" }, singleLine = name)
                if (!name) Text("{link} is where the link to see and stop the recording goes. Leave it empty for Keeper's own words.", Modifier.padding(top = 8.dp), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 14.sp)
            }
        },
    )
}
