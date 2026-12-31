package ai.sourceplane.keeper

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean
import keeper.document.Chunk
import keeper.document.Voice
import keeper.document.VoiceException
import keeper.frame.Verdict
import keeper.frame.clock
import keeper.frame.recordingEnded
import keeper.frame.words
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * One recording at a time: a new meeting, what the workspace's rules say of
 * it, the microphone, and its chunks sent in the order they were said. A chunk
 * that finds no connection waits, and with it those behind it.
 */
class Recording(private val source: Source, private val scope: CoroutineScope, private val onStarted: (MeetingRow) -> Unit, private val onEnded: (MeetingRow) -> Unit) {
    enum class Phase { Idle, Starting, Asked, On, Sending }

    var phase by mutableStateOf(Phase.Idle)
        private set
    var rule by mutableStateOf<Verdict?>(null)
        private set
    var seconds by mutableLongStateOf(0)
        private set
    var level by mutableFloatStateOf(0f)
        private set
    /** There is no connection: what was said waits on the phone. */
    var waiting by mutableStateOf(false)
        private set
    /** Why it did not begin, or ended by itself. */
    var problem by mutableStateOf<String?>(null)
    private var meeting: MeetingRow? = null
    private var microphone: Microphone? = null
    private var voice: Voice? = null
    private var chunks: Channel<Chunk>? = null
    private var sending: Job? = null
    val shown get() = phase == Phase.On || phase == Phase.Sending

    fun begin(with: Microphone) {
        if (phase != Phase.Idle) return
        phase = Phase.Starting
        problem = null
        microphone = with
        scope.launch {
            guarded {
                val made = source.startMeeting()
                meeting = made
                val said = source.recordingRule(made.id)
                if (said == null) listen() else ask(said)
            }
        }
    }

    private fun ask(said: Verdict) {
        rule = said
        phase = Phase.Asked
    }

    /** The person read the rule and goes on. */
    fun accept() {
        val read = rule ?: return
        val of = meeting ?: return
        rule = null
        phase = Phase.Starting
        scope.launch {
            guarded {
                // Another rule, or the same one in other words, is read again.
                val next = if (read.action == "confirm") source.confirmRule(of.id, read) else null
                if (next == null) listen() else ask(next)
            }
        }
    }

    /** Nothing was recorded, so the meeting made for it goes to the trash. */
    fun cancel() {
        val of = meeting
        reset()
        if (of != null) scope.launch { runCatching { source.trash(of.pageId) } }
    }

    private suspend fun guarded(work: suspend () -> Unit) = try {
        work()
    } catch (error: CancellationException) {
        throw error
    } catch (error: Exception) {
        cancel()
        problem = if (error is IllegalStateException || error is SecurityException) "The microphone could not be opened. Another app may be using it." else said(error)
    }

    private fun listen() {
        val of = meeting ?: return
        val hearing = Voice()
        val out = Channel<Chunk>(Channel.UNLIMITED)
        val lost = AtomicBoolean(false)
        source.listening(of.id)
        microphone!!.start({ pcm, rate ->
            try {
                hearing.push(pcm, rate.toUInt()).forEach { hold(of.id, it, out) }
            } catch (_: VoiceException) {
                // It was stopped while this came in.
            }
        }) { lost.set(true) }
        voice = hearing
        chunks = out
        phase = Phase.On
        onStarted(of)
        sending = scope.launch { for (chunk in out) if (!send(of.id, chunk)) break }
        scope.launch {
            while (voice === hearing) {
                seconds = hearing.lengthMs().toLong() / 1000
                level = hearing.level()
                if (lost.get()) {
                    problem = "The microphone went away, so the recording ended. What was said until then is kept."
                    stop()
                }
                delay(250)
            }
        }
    }

    /** On the phone first, then in the row to be sent: an app that is closed loses no more than the last half minute. */
    private fun hold(id: String, chunk: Chunk, out: Channel<Chunk>) {
        source.keepChunk(id, chunk)
        out.trySend(chunk)
    }

    /** False when the server takes no more of it. */
    private suspend fun send(id: String, chunk: Chunk): Boolean {
        var tries = 0
        while (true) {
            try {
                source.sendChunk(id, chunk)
                waiting = false
                return true
            } catch (error: IOException) {
                waiting = true
            } catch (error: ApiError) {
                recordingEnded(error.code, error.detail)?.let {
                    halt(it)
                    return false
                }
                // The server's answer stands; what may pass is tried again.
                if (error.status < 500 && error.status != 429) {
                    problem = "A part of the recording was not taken. ${said(error)}"
                    return true
                }
                waiting = true
            }
            delay(minOf(15_000L, 1_000L shl minOf(tries++, 4)))
        }
    }

    fun stop() {
        val of = meeting ?: return
        val hearing = voice ?: return
        val out = chunks ?: return
        phase = Phase.Sending
        voice = null
        scope.launch {
            withContext(Dispatchers.IO) { microphone?.stop() }
            runCatching { hearing.finish() }.getOrNull()?.let { withContext(Dispatchers.IO) { hold(of.id, it, out) } }
            out.close()
            sending?.join()
            // It may have ended meanwhile, by a rule or by someone in the meeting.
            if (phase != Phase.Sending) return@launch
            while (true) {
                try {
                    source.stopMeeting(of.id)
                    break
                } catch (error: IOException) {
                    waiting = true
                    delay(5_000)
                } catch (error: ApiError) {
                    problem = said(error)
                    break
                }
            }
            reset()
            onEnded(of)
        }
    }

    private fun halt(why: String) {
        val mic = microphone
        chunks?.close()
        reset()
        problem = why
        scope.launch(Dispatchers.IO) { mic?.stop() }
    }

    private fun reset() {
        phase = Phase.Idle
        rule = null
        meeting = null
        microphone = null
        voice = null
        chunks = null
        sending = null
        seconds = 0
        level = 0f
        waiting = false
    }

    suspend fun notice(): String? = meeting?.let { source.recordingNotice(it.id) }
}

private val Red = Color(0xFFCD2B31)
private val Dark = Color(0xFF1C1B2E)

/** Over every screen while the microphone is open: that it is, how long, and how to stop it. */
@Composable
fun RecordingStrip(recording: Recording, onTell: () -> Unit) {
    val on = recording.phase == Recording.Phase.On
    Row(Modifier.fillMaxWidth().background(Dark).statusBarsPadding().heightIn(min = 52.dp).padding(start = 18.dp, end = 6.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
        Box(Modifier.size(10.dp).clip(CircleShape).background(if (on) Red else Color.Gray))
        Text(
            when {
                recording.waiting -> "No connection, kept here"
                on -> clock(recording.seconds)
                else -> "Sending the rest"
            },
            Modifier.semantics { if (on) contentDescription = "Recording, ${clock(recording.seconds)}" }, color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1,
        )
        Box(Modifier.weight(1f)) { if (on) Box(Modifier.width((4 + 44 * recording.level.coerceIn(0f, 1f)).dp).heightIn(min = 4.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.6f))) }
        if (on) {
            TextButton(onTell) { Text("Tell others", color = Color.White) }
            TextButton(recording::stop) { Text("Stop", color = Color.White, fontWeight = FontWeight.Bold) }
        }
    }
}

/** What the workspace says of this meeting, before the microphone opens. */
@Composable
fun RuleDialog(recording: Recording) {
    val words = recording.rule?.words() ?: return
    AlertDialog(
        onDismissRequest = recording::cancel,
        title = { Text(words.title) },
        text = { Text(words.text) },
        confirmButton = { if (words.go != null) TextButton(recording::accept) { Text(words.go!!, fontWeight = FontWeight.Bold) } else TextButton(recording::cancel) { Text("OK") } },
        dismissButton = { if (words.go != null) TextButton(recording::cancel) { Text("Cancel") } },
    )
}
