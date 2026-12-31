package ai.sourceplane.keeper

import android.content.Context
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import keeper.document.PageDoc
import kotlinx.coroutines.launch
import org.json.JSONObject

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { Ink { Trial() } }
    }
}

/** The website's ink and paper (globals.css). */
@Composable
fun Ink(content: @Composable () -> Unit) {
    val colours = if (isSystemInDarkTheme()) {
        darkColorScheme(primary = Color(0xFFE9E8F2), onPrimary = Color(0xFF1C1B2E), background = Color(0xFF181720), onBackground = Color(0xFFE9E8F2), surface = Color(0xFF1E1D28), surfaceVariant = Color(0xFF2A2937), onSurfaceVariant = Color(0xFFA9A7BF))
    } else {
        lightColorScheme(primary = Color(0xFF1C1B2E), onPrimary = Color.White, background = Color.White, onBackground = Color(0xFF1C1B2E), surface = Color.White, surfaceVariant = Color(0xFFF1F0F6), onSurfaceVariant = Color(0xFF5C5A72))
    }
    MaterialTheme(colours, content = content)
}

/** What outlives a turn of the phone. The session is only in memory: closing the app signs out. */
class TrialModel : ViewModel() {
    val api = KeeperApi()
    var org: String? = null
    var pages by mutableStateOf<List<PageRow>?>(null)
    var open by mutableStateOf<Pair<String, EditorModel>?>(null)
}

/** The page with every block, from the tests, to write in without an account. It stays on the phone. */
fun sample(context: Context): EditorModel {
    val all = JSONObject(context.assets.open("documents.json").bufferedReader().readText())
    val every = all.getJSONArray("documents").getJSONObject(0).getString("state")
    return EditorModel(PageDoc.open(java.util.Base64.getDecoder().decode(every), all.getInt("schemaVersion").toUInt()), null)
}

@Composable
private fun Trial(model: TrialModel = viewModel()) {
    val open = model.open
    val pages = model.pages
    when {
        open != null -> {
            BackHandler { model.open = null }
            PageScreen(open.second, open.first) { model.open = null }
        }
        pages != null -> Pages(model, pages)
        else -> SignIn(model)
    }
}

private fun said(error: Exception): String = when {
    error is ApiError && error.code == "sign_in_paused" -> "Too many tries. Wait an hour and try again."
    error is ApiError && error.message?.isNotBlank() == true -> error.message!!
    error is ApiError -> "The server said no (${error.status})."
    else -> "No connection. Check the internet and try again."
}

@Composable
private fun SignIn(model: TrialModel) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    var email by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var challenge by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    fun attempt(work: suspend () -> Unit) {
        busy = true
        problem = null
        scope.launch {
            try {
                work()
            } catch (error: ApiError) {
                problem = said(error)
            } catch (error: java.io.IOException) {
                problem = said(error)
            } finally {
                busy = false
            }
        }
    }
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).statusBarsPadding().navigationBarsPadding().imePadding().padding(24.dp), Arrangement.spacedBy(14.dp)) {
        Text("Writing in Keeper", fontSize = 32.sp, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onBackground)
        Text("A trial of the editor. It opens pages of Keeper's test copy, not your real ones.", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 16.sp)
        Button({ model.open = "Every kind of block" to sample(context) }, Modifier.fillMaxWidth().heightIn(min = 52.dp)) { Text("Open the sample page", fontSize = 16.sp) }
        val asked = challenge
        if (asked == null) {
            OutlinedTextField(email, { email = it }, Modifier.fillMaxWidth(), label = { Text("Email on the test copy") }, singleLine = true)
            TextButton({ attempt { challenge = model.api.startLogin(email.trim()) } }, enabled = !busy && '@' in email) { Text("Send me a code") }
        } else {
            OutlinedTextField(code, { code = it }, Modifier.fillMaxWidth(), label = { Text("Code from the email") }, singleLine = true)
            TextButton({
                attempt {
                    model.api.completeLogin(asked, code.trim())
                    model.org = model.api.workspace()
                    model.pages = model.org?.let { model.api.pages(it) }.orEmpty()
                }
            }, enabled = !busy && code.length >= 6) { Text("Sign in") }
        }
        problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    }
}

@Composable
private fun Pages(model: TrialModel, pages: List<PageRow>) {
    val scope = rememberCoroutineScope()
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).statusBarsPadding()) {
        Text("All pages", Modifier.padding(24.dp, 18.dp, 24.dp, 8.dp), fontSize = 32.sp, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onBackground)
        problem?.let { Text(it, Modifier.padding(horizontal = 24.dp), color = MaterialTheme.colorScheme.error) }
        if (pages.isEmpty()) Text("No pages yet. Make one on the web first.", Modifier.padding(24.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        LazyColumn(Modifier.weight(1f)) {
            items(pages, key = { it.id }) { page ->
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(enabled = !busy) {
                        busy = true
                        problem = null
                        scope.launch {
                            try {
                                val org = model.org!!
                                val doc = model.api.doc(org, page.id)
                                model.open = page.title to EditorModel(PageDoc.open(doc.state, doc.schemaVersion.toUInt()), Home(model.api, org, page.id))
                            } catch (error: ApiError) {
                                problem = said(error)
                            } catch (error: java.io.IOException) {
                                problem = said(error)
                            } finally {
                                busy = false
                            }
                        }
                    }.padding(horizontal = 24.dp),
                    Arrangement.spacedBy(12.dp),
                    Alignment.CenterVertically,
                ) {
                    Text(page.icon ?: "·", fontSize = 18.sp)
                    Text(page.title, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, color = MaterialTheme.colorScheme.onBackground)
                }
            }
        }
    }
}
