package ai.sourceplane.keeper

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import kotlin.concurrent.thread
import kotlin.math.PI
import kotlin.math.sin

/** Mono sound as 16-bit little-endian numbers, on a thread of its own, until it is stopped. */
interface Microphone {
    /** The person has to allow it first. */
    val asks: Boolean
    fun start(onSound: (pcm: ByteArray, rate: Int) -> Unit, onLost: () -> Unit)
    fun stop()
}

/** The phone's own, also with the screen locked. From apps/desktop/src-tauri/keeper-mobile-audio (KG-13). */
class PhoneMicrophone(private val context: Context) : Microphone {
    override val asks = true
    private var record: AudioRecord? = null
    private var reader: Thread? = null

    @Volatile
    private var running = false

    @SuppressLint("MissingPermission")
    override fun start(onSound: (ByteArray, Int) -> Unit, onLost: () -> Unit) {
        val rate = intArrayOf(16_000, 48_000, 44_100).first { AudioRecord.getMinBufferSize(it, CHANNEL, ENCODING) > 0 }
        // Android 14 lets it begin only while the app is in front, which it is now.
        ContextCompat.startForegroundService(context, Intent(context, RecordingService::class.java))
        val opened = AudioRecord(MediaRecorder.AudioSource.MIC, rate, CHANNEL, ENCODING, maxOf(AudioRecord.getMinBufferSize(rate, CHANNEL, ENCODING), rate * 2))
        try {
            check(opened.state == AudioRecord.STATE_INITIALIZED) { "The microphone did not open" }
            opened.startRecording()
        } catch (error: IllegalStateException) {
            opened.release()
            context.stopService(Intent(context, RecordingService::class.java))
            throw error
        }
        record = opened
        running = true
        reader = thread(name = "keeper-mic", priority = Thread.MAX_PRIORITY) {
            val quarter = ByteArray(rate / 4 * 2)
            while (running) {
                val heard = opened.read(quarter, 0, quarter.size)
                if (heard > 0) onSound(quarter.copyOf(heard), rate)
                if (heard < 0) {
                    if (running) onLost()
                    break
                }
            }
        }
    }

    override fun stop() {
        running = false
        try {
            record?.stop()
        } catch (_: IllegalStateException) {
        }
        reader?.join(2_000)
        record?.release()
        record = null
        reader = null
        context.stopService(Intent(context, RecordingService::class.java))
    }

    private companion object {
        const val CHANNEL = AudioFormat.CHANNEL_IN_MONO
        const val ENCODING = AudioFormat.ENCODING_PCM_16BIT
    }
}

/** A tone, for the sample: nothing in the room is heard. */
class SampleMicrophone : Microphone {
    override val asks = false

    @Volatile
    private var running = false

    override fun start(onSound: (ByteArray, Int) -> Unit, onLost: () -> Unit) {
        running = true
        thread(name = "keeper-sample-mic") {
            val quarter = ByteArray(8_000)
            for (i in 0 until 4_000) (sin(i * 440 * 2 * PI / 16_000) * 9_000).toInt().let {
                quarter[2 * i] = it.toByte()
                quarter[2 * i + 1] = (it shr 8).toByte()
            }
            while (running) {
                onSound(quarter, 16_000)
                Thread.sleep(250)
            }
        }
    }

    override fun stop() {
        running = false
    }
}

/** Keeps a recording going with the screen locked, and says so. */
class RecordingService : Service() {
    private var awake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ServiceCompat.startForeground(this, 1, notification(), if (Build.VERSION.SDK_INT >= 30) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0)
        if (awake == null) {
            // Given back in onDestroy; the four hours are for when that never comes.
            awake = (getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "keeper:meeting").apply { acquire(4 * 60 * 60 * 1000L) }
        }
        // Were it started again, there would be no recorder.
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        awake?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }

    private fun notification(): Notification {
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel("recording", "Recording a meeting", NotificationManager.IMPORTANCE_LOW))
        val open = packageManager.getLaunchIntentForPackage(packageName)?.let { PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE) }
        return NotificationCompat.Builder(this, "recording").setContentTitle("Recording a meeting").setContentText("Keeper hears the microphone. Open it to stop.")
            .setSmallIcon(R.drawable.ic_audio).setOngoing(true).setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE).setContentIntent(open).build()
    }
}
