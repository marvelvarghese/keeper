// keeper-meetings KG-13: the microphone on Android, from Rust
// (tauri-plugin-keeper-mobile-audio, src/mobile.rs). `start` asks for the
// microphone (and, on Android 13+, notifications), starts the foreground
// service and the recorder, and resolves with the rate it records at;
// blocks go to Rust through the channel it was given. `stop` stops both.

package ai.sourceplane.keeper.audio

import android.Manifest
import android.app.Activity
import android.os.Build
import android.util.Base64
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

private const val MICROPHONE = "microphone"
private const val NOTIFICATIONS = "notifications"

@InvokeArg
class StartArgs {
    lateinit var channel: Channel
    var sampleRate: Int = 16000
}

@TauriPlugin(
    permissions = [
        Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = MICROPHONE),
        Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = NOTIFICATIONS),
    ]
)
class MobileAudioPlugin(private val activity: Activity) : Plugin(activity) {

    @Command
    fun start(invoke: Invoke) {
        if (getPermissionState(MICROPHONE) != PermissionState.GRANTED) {
            // The notification is asked for with the microphone; refusing it
            // does not stop the recording (the service still runs, its
            // notification is only in the task manager).
            val aliases = if (Build.VERSION.SDK_INT >= 33) arrayOf(MICROPHONE, NOTIFICATIONS) else arrayOf(MICROPHONE)
            requestPermissionForAliases(aliases, invoke, "afterPermissions")
            return
        }
        begin(invoke)
    }

    @PermissionCallback
    private fun afterPermissions(invoke: Invoke) {
        if (getPermissionState(MICROPHONE) != PermissionState.GRANTED) {
            invoke.reject("microphone permission denied")
            return
        }
        begin(invoke)
    }

    private fun begin(invoke: Invoke) {
        val args = invoke.parseArgs(StartArgs::class.java)
        val channel = args.channel
        try {
            val rate = MeetingRecorder.start(
                activity.applicationContext,
                args.sampleRate,
                { pcm, sampleRate ->
                    val message = JSObject()
                    message.put("kind", "pcm")
                    message.put("data", Base64.encodeToString(pcm, Base64.NO_WRAP))
                    message.put("rate", sampleRate)
                    channel.send(message)
                },
                { error ->
                    val message = JSObject()
                    message.put("kind", "error")
                    message.put("message", error)
                    channel.send(message)
                },
            )
            val answer = JSObject()
            answer.put("sampleRate", rate)
            invoke.resolve(answer)
        } catch (e: Exception) {
            // MeetingRecorder cleaned up after itself (and a refusal because
            // one is running leaves that one alone).
            invoke.reject("microphone: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    @Command
    fun stop(invoke: Invoke) {
        MeetingRecorder.stop(activity.applicationContext)
        invoke.resolve()
    }
}
