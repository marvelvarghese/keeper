// keeper-meetings KG-13: the microphone, read on a thread of its own while
// RecordingService keeps the app in the foreground (and the CPU awake), so
// the recording goes on with the screen locked. Mono PCM16 at 16 kHz when
// the device offers it (every device must offer 44.1 kHz; Rust resamples
// whatever rate this reports, keeper-audio capture/push.rs), in 250 ms blocks.

package ai.sourceplane.keeper.audio

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder

object MeetingRecorder {
    private const val CHANNEL = AudioFormat.CHANNEL_IN_MONO
    private const val ENCODING = AudioFormat.ENCODING_PCM_16BIT

    private var record: AudioRecord? = null
    private var thread: Thread? = null

    @Volatile
    private var running = false

    private fun pickRate(wanted: Int): Int {
        for (rate in intArrayOf(wanted, 16000, 48000, 44100)) {
            if (rate > 0 && AudioRecord.getMinBufferSize(rate, CHANNEL, ENCODING) > 0) return rate
        }
        throw IllegalStateException("no microphone")
    }

    /** Start; returns the rate. The caller has the RECORD_AUDIO permission. */
    @SuppressLint("MissingPermission")
    @Synchronized
    fun start(
        context: Context,
        wantedRate: Int,
        onPcm: (ByteArray, Int) -> Unit,
        onError: (String) -> Unit,
    ): Int {
        if (running) throw IllegalStateException("a recording is already running")
        val rate = pickRate(wantedRate)
        // A quarter second per read; the buffer holds a second.
        val block = rate / 4 * 2
        val size = maxOf(AudioRecord.getMinBufferSize(rate, CHANNEL, ENCODING), rate * 2)

        // The service first: Android 14 only lets a microphone foreground
        // service start while the app is in front, which it is now.
        RecordingService.start(context)
        val r = try {
            val opened = AudioRecord(MediaRecorder.AudioSource.MIC, rate, CHANNEL, ENCODING, size)
            if (opened.state != AudioRecord.STATE_INITIALIZED) {
                opened.release()
                throw IllegalStateException("the microphone did not open")
            }
            try {
                opened.startRecording()
            } catch (e: Exception) {
                opened.release()
                throw e
            }
            opened
        } catch (e: Exception) {
            RecordingService.stop(context)
            throw e
        }
        record = r
        running = true
        thread = Thread({
            val buffer = ByteArray(block)
            while (running) {
                val n = r.read(buffer, 0, buffer.size)
                when {
                    n > 0 -> onPcm(buffer.copyOf(n), rate)
                    n < 0 -> {
                        if (running) onError("the microphone stopped (read $n)")
                        break
                    }
                }
            }
        }, "keeper-mic").apply {
            priority = Thread.MAX_PRIORITY
            start()
        }
        return rate
    }

    /** Stop the recorder and the service. Safe to call when nothing runs. */
    @Synchronized
    fun stop(context: Context) {
        running = false
        record?.let {
            try {
                it.stop()
            } catch (_: IllegalStateException) {
            }
        }
        thread?.join(2000)
        thread = null
        record?.release()
        record = null
        RecordingService.stop(context)
    }
}
