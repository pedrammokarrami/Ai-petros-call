package app.petros.call

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.os.Build
import org.json.JSONObject
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Plays a test tone through the phone's speaker and records it with the microphone,
 * so the user can see whether the call audio path of this phone works before relying
 * on it, and the result is reported to the paired web app for that phone model.
 */
object AudioSelfTest {
    private const val SAMPLE_RATE = 16000
    private const val TONE_HZ = 440.0
    private const val DURATION_MS = 1200

    data class Result(val verdict: String, val rms: Double, val frames: Int)

    fun run(ctx: Context): Result {
        val app = ctx.applicationContext
        val manager = app.getSystemService(AudioManager::class.java)
        val previousMode = manager?.mode
        runCatching { manager?.mode = AudioManager.MODE_IN_COMMUNICATION }
        runCatching { manager?.isSpeakerphoneOn = true }
        try {
            val frames = (SAMPLE_RATE * DURATION_MS) / 1000
            val tone = ShortArray(frames) { i ->
                (6000.0 * sin(2.0 * Math.PI * TONE_HZ * i / SAMPLE_RATE)).roundToInt().toShort()
            }
            val minRecord = AudioRecord.getMinBufferSize(
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
            )
            val record = runCatching {
                AudioRecord(
                    MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    maxOf(minRecord, frames * 2),
                )
            }.getOrNull()
            if (record == null || record.state != AudioRecord.STATE_INITIALIZED) {
                runCatching { record?.release() }
                return finish(app, Result("fail", 0.0, 0))
            }
            val minTrack = AudioTrack.getMinBufferSize(
                SAMPLE_RATE,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
            )
            val track = runCatching {
                AudioTrack.Builder()
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build(),
                    )
                    .setAudioFormat(
                        AudioFormat.Builder()
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(SAMPLE_RATE)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                            .build(),
                    )
                    .setBufferSizeInBytes(maxOf(minTrack, frames * 2))
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .build()
            }.getOrNull()
            var sumSquares = 0.0
            var captured = 0
            try {
                record.startRecording()
                track?.play()
                val writer = Thread { runCatching { track?.write(tone, 0, tone.size) } }
                writer.start()
                val buffer = ShortArray(1600)
                val deadline = System.currentTimeMillis() + DURATION_MS + 300
                while (captured < frames && System.currentTimeMillis() < deadline) {
                    val n = record.read(buffer, 0, minOf(buffer.size, frames - captured))
                    if (n <= 0) break
                    for (i in 0 until n) {
                        val value = buffer[i].toDouble()
                        sumSquares += value * value
                    }
                    captured += n
                }
                writer.join(500)
                val rms = if (captured > 0) sqrt(sumSquares / captured) else 0.0
                return finish(app, Result(AudioCheck.verdict(rms, captured), rms, captured))
            } finally {
                runCatching { record.stop() }
                runCatching { record.release() }
                runCatching { track?.stop() }
                runCatching { track?.release() }
            }
        } catch (_: Exception) {
            return finish(app, Result("fail", 0.0, 0))
        } finally {
            runCatching { manager?.isSpeakerphoneOn = false }
            if (previousMode != null) runCatching { manager?.mode = previousMode }
        }
    }

    private fun finish(app: Context, result: Result): Result {
        Prefs.setLastAudioResult(app, result.verdict, result.rms)
        val payload = JSONObject()
            .put("model", Build.MODEL.orEmpty().ifEmpty { "Android phone" })
            .put("android", Build.VERSION.RELEASE.orEmpty())
            .put("sdk", Build.VERSION.SDK_INT)
            .put("result", result.verdict)
            .put("rms", result.rms.roundToInt())
        runCatching { Uploader.sendEvent(app, "callaudio:report", payload) }
        return result
    }
}
