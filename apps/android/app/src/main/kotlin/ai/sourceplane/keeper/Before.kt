package ai.sourceplane.keeper

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.ZoneId
import keeper.frame.Brief
import keeper.frame.BriefGroup
import keeper.frame.BriefRow
import keeper.frame.Coming
import keeper.frame.comingWindow
import keeper.frame.firstOfEach
import keeper.frame.open

/** The next meeting in the person's calendar, and what was left open for it. */
class Ahead(val meeting: Coming, val brief: Brief?) {
    /** What Home says of it. */
    val open: List<BriefGroup> get() = firstOfEach(brief?.open(Instant.now(), ZoneId.systemDefault()).orEmpty())

    /** One of a later day is there only when something was left open for it. */
    val shows: Boolean get() = meeting.from < comingWindow(Instant.now(), ZoneId.systemDefault()).first.plusSeconds(86_400) || open.isNotEmpty()
}

/** What a page has above its own words, when it is that of a meeting still to come. */
class Reminder(val page: String, val brief: Brief)

/** What was left open, each kind under its name: on Home and on the meeting's page. */
@Composable
fun BriefGroups(groups: List<BriefGroup>, modifier: Modifier = Modifier, onRow: (BriefRow) -> Unit) {
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    Column(modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp)) {
        for (group in groups) for ((at, row) in group.rows.withIndex()) {
            val press = if (row.page == null) Modifier.semantics(mergeDescendants = true) {} else Modifier.clickable { onRow(row) }
            Column(Modifier.fillMaxWidth().then(press).heightIn(min = 48.dp).padding(vertical = 4.dp), Arrangement.Center) {
                if (at == 0) Text(group.label, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = quiet)
                Text(row.text, fontSize = 16.sp, lineHeight = 22.sp, color = MaterialTheme.colorScheme.onBackground)
                row.more?.let { Text(it, fontSize = 14.sp, color = quiet) }
            }
        }
    }
}
