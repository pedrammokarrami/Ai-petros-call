package app.petros.call

import android.app.Service
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.AudioRecord
import android.os.IBinder
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.math.sqrt

/**
 * Privileged call-audio helper. Shizuku starts this service inside a process that
 * runs as the shell user, which holds CAPTURE_AUDIO_OUTPUT. That lets it read the
 * real SIM call's downlink (and uplink for measurement) with VOICE_DOWNLINK /
 * VOICE_UPLINK and play the other phone's voice into the call. Phones where this
 * is not allowed keep using the in-app microphone and speaker bridge.
 */
class HelperService : Service() {
    private val binder = object : IHelperService.Stub() {
        override fun configure(cloudUrl: String?, localUrl: String?, deviceId: String?, secret: String?) {
            this@HelperService.cloudUrl = cloudUrl.orEmpty()
            this@HelperService.localUrl = localUrl.orEmpty()
            this@HelperService.deviceId = deviceId.orEmpty()
            this@HelperService.secret = secret.orEmpty()
        }

        override fun startBridge() {
            this@HelperService.startBridge()
        }

        override fun stopBridge() {
            this@HelperService.stopBridge()
        }

        override fun isBridgeRunning(): Boolean = running

        override fun measureCall(durationMs: Int): IntArray = this@HelperService.measureCall(durationMs)

        override fun info(): String =
            "helper uid=${android.os.Process.myUid()} running=$running sockets=${sockets.size}"
    }

    @Volatile private var cloudUrl = ""
    @Volatile private var localUrl = ""
    @Volatile private var deviceId = ""
    @Volatile private var secret = ""
    @Volatile private var running = false
    private var captureThread: Thread? = null
    private var keepAlive: Thread? = null
    private val sockets = CopyOnWriteArrayList<MiniWs>()
    private val playLock = Any()
    private var track: AudioTrack? = null

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onDestroy() {
        stopBridge()
        super.onDestroy()
    }

    @Synchronized
    private fun startBridge() {
        if (running) return
        running = true
        val urls = listOf(cloudUrl, localUrl).filter { it.isNotBlank() }
        for (url in urls) {
            val ws = MiniWs(
                url,
                onOpen = {},
                onBinary = { bytes -> play(bytes) },
                onClosed = {},
            )
            sockets.add(ws)
            ws.connect()
        }
        captureThread = Thread({ captureLoop() }, "petros-helper-capture").also { it.start() }
        keepAlive = Thread({
            while (running) {
                try {
                    Thread.sleep(15000)
                } catch (_: InterruptedException) {
                    break
                }
                for (ws in sockets) if (ws.isOpen()) runCatching { ws.ping() }
            }
        }, "petros-helper-keepalive").also { it.start() }
    }

    @Synchronized
    private fun stopBridge() {
        if (!running && sockets.isEmpty()) return
        running = false
        runCatching { captureThread?.interrupt() }
        captureThread = null
        runCatching { keepAlive?.interrupt() }
        keepAlive = null
        for (ws in sockets) runCatching { ws.close() }
        sockets.clear()
        synchronized(playLock) {
            runCatching { track?.stop() }
            runCatching { track?.release() }
            track = null
        }
    }

    private fun openRecorder(source: Int): AudioRecord? {
        val minBuffer = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        val recorder = runCatching {
            AudioRecord(
                source,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(minBuffer, FRAME_SAMPLES * 2 * 4),
            )
        }.getOrNull() ?: return null
        if (recorder.state != AudioRecord.STATE_INITIALIZED) {
            runCatching { recorder.release() }
            return null
        }
        return recorder
    }

    private fun captureLoop() {
        // Prefer the downlink (what the other side says); VOICE_CALL mixes both voices
        // on phones that do not expose separate sources.
        val recorder = openRecorder(SOURCE_VOICE_DOWNLINK) ?: openRecorder(SOURCE_VOICE_CALL) ?: return
        val shorts = ShortArray(FRAME_SAMPLES)
        val bytes = ByteArray(FRAME_SAMPLES * 2)
        try {
            recorder.startRecording()
            while (running) {
                val n = recorder.read(shorts, 0, FRAME_SAMPLES)
                if (n < 0) break
                if (n == 0) continue
                var index = 0
                for (i in 0 until n) {
                    val value = shorts[i].toInt()
                    bytes[index++] = (value and 0xFF).toByte()
                    bytes[index++] = ((value shr 8) and 0xFF).toByte()
                }
                for (ws in sockets) if (ws.isOpen()) runCatching { ws.sendBinary(bytes, index) }
            }
        } catch (_: Exception) {
            /* call ended or permission revoked */
        } finally {
            runCatching { recorder.stop() }
            runCatching { recorder.release() }
        }
    }

    private fun measureCall(durationMs: Int): IntArray {
        val duration = durationMs.coerceIn(500, 10000)
        val down = openRecorder(SOURCE_VOICE_DOWNLINK) ?: openRecorder(SOURCE_VOICE_CALL)
        val up = openRecorder(SOURCE_VOICE_UPLINK) ?: openRecorder(SOURCE_VOICE_CALL)
        return try {
            down?.startRecording()
            if (up !== down) up?.startRecording()
            val downRms = rmsOf(down, duration)
            val upRms = if (up === down) downRms else rmsOf(up, duration)
            intArrayOf(downRms, upRms)
        } catch (_: Exception) {
            intArrayOf(0, 0)
        } finally {
            runCatching { down?.stop() }
            runCatching { down?.release() }
            if (up !== down) {
                runCatching { up?.stop() }
                runCatching { up?.release() }
            }
        }
    }

    private fun rmsOf(recorder: AudioRecord?, durationMs: Int): Int {
        if (recorder == null) return 0
        val buffer = ShortArray(1600)
        var sum = 0.0
        var count = 0
        val deadline = System.currentTimeMillis() + durationMs
        while (System.currentTimeMillis() < deadline) {
            val n = runCatching { recorder.read(buffer, 0, buffer.size) }.getOrDefault(-1)
            if (n <= 0) break
            for (i in 0 until n) {
                val v = buffer[i].toDouble()
                sum += v * v
            }
            count += n
        }
        if (count == 0) return 0
        return Math.round(sqrt(sum / count)).toInt()
    }

    private fun play(data: ByteArray) {
        if (data.isEmpty()) return
        synchronized(playLock) {
            var player = track
            if (player == null) {
                val minBuffer = AudioTrack.getMinBufferSize(
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_OUT_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                )
                player = runCatching {
                    AudioTrack.Builder()
                        .setAudioAttributes(
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build(),
                        )
                        .setAudioFormat(
                            AudioFormat.Builder()
                                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                                .setSampleRate(SAMPLE_RATE)
                                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                                .build(),
                        )
                        .setBufferSizeInBytes(maxOf(minBuffer, FRAME_SAMPLES * 2 * 8))
                        .setTransferMode(AudioTrack.MODE_STREAM)
                        .build()
                }.getOrNull()
                track = player
                runCatching { player?.play() }
            }
            runCatching { player?.write(data, 0, data.size) }
        }
    }

    companion object {
        private const val SAMPLE_RATE = 16000
        private const val FRAME_SAMPLES = 320
        // Hidden AudioRecord sources: VOICE_UPLINK (2), VOICE_DOWNLINK (3), VOICE_CALL (4).
        private const val SOURCE_VOICE_UPLINK = 2
        private const val SOURCE_VOICE_DOWNLINK = 3
        private const val SOURCE_VOICE_CALL = 4
        private const val CHANNEL_IN_MONO = 16
        private const val CHANNEL_OUT_MONO = 4
        private const val ENCODING_PCM_16BIT = 2
    }
}
