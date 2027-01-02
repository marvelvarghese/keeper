package ai.sourceplane.keeper

import android.Manifest
import android.content.Intent
import android.os.Build
import android.content.res.Configuration
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import android.app.Application
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { Ink { Trial() } }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // The clock and the battery are dark on paper and light on ink.
        enableEdgeToEdge()
    }
}

/** The website's ink and paper (globals.css). */
@Composable
fun Ink(content: @Composable () -> Unit) {
    val colours = if (isSystemInDarkTheme()) {
        darkColorScheme(primary = Color(0xFFE9E8F2), onPrimary = Color(0xFF1C1B2E), background = Color(0xFF181720), onBackground = Color(0xFFE9E8F2), surface = Color(0xFF1E1D28), onSurface = Color(0xFFE9E8F2), surfaceVariant = Color(0xFF2A2937), onSurfaceVariant = Color(0xFFA9A7BF))
    } else {
        lightColorScheme(primary = Color(0xFF1C1B2E), onPrimary = Color.White, background = Color.White, onBackground = Color(0xFF1C1B2E), surface = Color(0xFFF4F4F8), onSurface = Color(0xFF1C1B2E), surfaceVariant = Color(0xFFF1F0F6), onSurfaceVariant = Color(0xFF5C5A72))
    }
    MaterialTheme(colours) { CompositionLocalProvider(LocalContentColor provides colours.onBackground, content = content) }
}

/** Titles and headings are in the website's own letters; everything else in the phone's. */
object Titles {
    @OptIn(ExperimentalTextApi::class)
    private val letters = FontFamily(Font(R.font.familjen_grotesk, FontWeight.Bold, variationSettings = FontVariation.Settings(FontVariation.weight(700))))
    val large = TextStyle(fontFamily = letters, fontWeight = FontWeight.Bold, fontSize = 34.sp, lineHeight = 37.sp)
    val medium = large.copy(fontSize = 24.sp, lineHeight = 29.sp)
    val small = large.copy(fontSize = 20.sp, lineHeight = 25.sp)
}

/** Yellow means one thing: look here. */
val Mark = Color(0xFFE8C33A)

/** What outlives a turn of the phone. Who signed in stays signed in, until they sign out or the server ends it. */
class TrialModel(context: Application) : AndroidViewModel(context) {
    val phone = Phone(context)
    var app by mutableStateOf<AppModel?>(null)
        private set

    init {
        KeeperApi(phone).takeIf { it.resume() }?.let(::enter)
    }

    fun enter(source: Source) {
        app?.source?.end()
        app = AppModel(source) { app = null }
    }
}

@Composable
private fun Trial(trial: TrialModel = viewModel()) {
    val context = LocalContext.current.applicationContext
    val app = trial.app
    // The server ended the session: what is on this phone stays for when they are back.
    val again = app?.source?.reach == Reach.Out
    if (app != null && !again) App(app) else SignIn(trial.phone, again, onSample = { trial.enter(Sample(context)) }, onSignedIn = trial::enter)
}

/** The whole app: the page over the side menu, the foot, and what comes over them. */
@Composable
fun App(app: AppModel) {
    val recording = app.recording
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxSize()) {
        if (recording.shown) RecordingStrip(recording) {
            scope.launch {
                try {
                    val words = recording.notice() ?: return@launch
                    context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, words), null))
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    app.notice = Notice(said(error))
                }
            }
        }
        // The strip has the top of the screen while it is there.
        Box(Modifier.weight(1f).then(if (recording.shown) Modifier.consumeWindowInsets(WindowInsets.statusBars) else Modifier)) { Screens(app) }
    }
    RuleDialog(recording)
    ChangeDialog(app)
    RefusedDialog(app)
    recording.problem?.let { AlertDialog({ recording.problem = null }, { TextButton({ recording.problem = null }) { Text("OK") } }, text = { Text(it) }) }
}

/** Opens the microphone, once the person allows it. */
@Composable
private fun recorder(app: AppModel): () -> Unit {
    val context = LocalContext.current.applicationContext
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { given ->
        if (given[Manifest.permission.RECORD_AUDIO] == true) app.recording.begin(app.source.microphone(context))
        else app.notice = Notice("Keeper needs the microphone to record. You can allow it in the phone's settings.")
    }
    return {
        val microphone = app.source.microphone(context)
        if (microphone.asks) ask.launch(listOfNotNull(Manifest.permission.RECORD_AUDIO, if (Build.VERSION.SDK_INT >= 33) Manifest.permission.POST_NOTIFICATIONS else null).toTypedArray())
        else app.recording.begin(microphone)
    }
}

@Composable
private fun Screens(app: AppModel) {
    val record = recorder(app)
    var searching by rememberSaveable { mutableStateOf(false) }
    val page = app.page
    val base = app.base.takeIf { page == null }
    LaunchedEffect(page, base) { if (page != null || base != null) searching = false }
    if (searching) {
        BackHandler { searching = false }
        SearchScreen(app) { searching = false }
        return
    }
    var away by remember { mutableStateOf(false) }
    val scrolls = remember {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (available.y < -5) away = true else if (available.y > 5) away = false
                return Offset.Zero
            }
        }
    }
    LaunchedEffect(page, app.screen) { away = false }
    BackHandler(page != null || base != null) { app.back() }
    Frame(app, pull = page?.model?.caretIn != true, onSearch = { searching = true }) { menu ->
        Box(Modifier.fillMaxSize().nestedScroll(scrolls)) {
            if (base != null) BaseScreen(base) { menu.move(true) } else if (page == null) Place(app) { menu.move(true) } else key(page) { PageScreen(page.model, page.row.title, app.comments, before = app.reminder, onBefore = { app.open(it) }, onShare = { app.sharing.show(page.row) }, onMenu = { menu.move(true) }) }
            if (page?.model?.caretIn != true) {
                val waiting = app.meetings.rows.orEmpty().any { it.state == "ready" && !it.notes }
                Foot(if (page == null && base == null) app.screen.place else null, waiting, away && page != null, { place -> app.go(Screen.entries.first { it.place == place }) }) {
                    when {
                        page != null && app.unwritten != null -> WideButton(if (app.composing) "Writing the notes" else "Write the notes", R.drawable.ic_pen) { app.unwritten?.let(app::writeNotes) }
                        page != null -> Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
                            FootBox("Ask about this page", Modifier.weight(1f)) { app.wondering = true }
                            RoundButton(R.drawable.ic_pen, "New note") { app.writing = true }
                        }
                        base != null -> if (base.about != null) WideButton("New row", R.drawable.ic_plus) { base.naming = true }
                        app.screen == Screen.Meetings && app.recording.phase == Recording.Phase.Idle -> WideButton("Record now", R.drawable.ic_audio, record)
                        app.screen == Screen.Ask -> FootBox("Ask your notes", Modifier.fillMaxWidth()) { app.wondering = true }
                        app.screen == Screen.Home -> FootBox("Write anything", Modifier.fillMaxWidth()) { app.writing = true }
                        app.screen == Screen.Pages -> WideButton("New page", R.drawable.ic_plus) { app.newPage() }
                    }
                }
            }
            app.notice?.let { Said(it) { app.notice = null } }
        }
    }
    if (app.writing) {
        BackHandler { app.writing = false }
        NoteSheet("Write anything", "Save", onSave = app::save)
    }
    if (base?.picked != null) {
        BackHandler { base.picked = null }
        RowSheet(base) { row -> app.open(PageRow(row.id, row.title.ifBlank { "Untitled" }, row.icon, java.time.Instant.now(), base.row.title)) }
    }
    if (base?.naming == true) {
        BackHandler { base.naming = false }
        NoteSheet("Name the new row", "Add", onSave = base::add)
    }
    LaunchedEffect(page?.row?.id) { app.comments.of(page?.row?.id) }
    if (page != null && app.sharing.page != null) {
        BackHandler { app.sharing.close() }
        ShareSheet(app)
    }
    if (page != null && app.comments.shown) {
        BackHandler { app.comments.shown = false }
        CommentsSheet(app, page.model)
    }
    if (app.wondering) {
        BackHandler { app.wondering = false }
        NoteSheet(if (page == null) "Ask your notes" else "Ask about this page", "Ask", app.asking.unsent, app::ask)
    }
}

@Composable
private fun Said(notice: Notice, onGone: () -> Unit) {
    val hands = LocalAccessibilityManager.current
    LaunchedEffect(notice) {
        val usual = if (notice.button == null) 4_000L else 7_000L
        // Whoever asked their phone for more time to act gets it.
        delay(hands?.calculateRecommendedTimeoutMillis(usual, containsText = true, containsControls = notice.button != null) ?: usual)
        onGone()
    }
    val colours = MaterialTheme.colorScheme
    Box(Modifier.fillMaxSize().navigationBarsPadding().padding(start = 14.dp, end = 14.dp, bottom = 78.dp), Alignment.BottomCenter) {
        Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).clip(RoundedCornerShape(16.dp)).background(colours.primary).padding(start = 18.dp, end = 6.dp).semantics { liveRegion = LiveRegionMode.Polite }, verticalAlignment = Alignment.CenterVertically) {
            Text(notice.words, Modifier.weight(1f), color = colours.onPrimary, fontSize = 16.sp)
            if (notice.button != null) TextButton({
                onGone()
                notice.act()
            }) { Text(notice.button, color = colours.onPrimary, fontWeight = FontWeight.Bold) }
        }
    }
}

@Composable
private fun SignIn(phone: Phone, again: Boolean, onSample: () -> Unit, onSignedIn: (KeeperApi) -> Unit) {
    val api = remember { KeeperApi(phone) }
    val scope = rememberCoroutineScope()
    var email by rememberSaveable { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var challenge by rememberSaveable { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    fun attempt(work: suspend () -> Unit) {
        busy = true
        problem = null
        scope.launch {
            try {
                work()
            } catch (error: Exception) {
                problem = said(error)
            } finally {
                busy = false
            }
        }
    }
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).statusBarsPadding().navigationBarsPadding().imePadding().padding(24.dp), Arrangement.spacedBy(14.dp)) {
        Text("All your notes", style = Titles.large, color = MaterialTheme.colorScheme.onBackground)
        Text(if (again) "Please sign in again. What you wrote is still on this phone." else "A trial. It opens Keeper's test copy, not your real pages.", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 16.sp)
        Button(onSample, Modifier.fillMaxWidth().heightIn(min = 52.dp)) { Text("Try it with sample pages", fontSize = 16.sp) }
        val asked = challenge
        if (asked == null) {
            OutlinedTextField(email, { email = it }, Modifier.fillMaxWidth(), label = { Text("Email on the test copy") }, singleLine = true)
            TextButton({ attempt { challenge = api.startLogin(email.trim()) } }, enabled = !busy && '@' in email) { Text("Send me a code") }
        } else {
            OutlinedTextField(code, { code = it }, Modifier.fillMaxWidth(), label = { Text("Code from the email") }, singleLine = true)
            TextButton({
                attempt { if (api.completeLogin(asked, code.trim())) onSignedIn(api) else problem = "There is no workspace for this email yet. Make one on the web first." }
            }, enabled = !busy && code.length >= 6) { Text("Sign in") }
        }
        problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    }
}
