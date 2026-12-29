package app.petros.call

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import org.json.JSONObject
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import javax.crypto.spec.SecretKeySpec
import kotlin.math.sqrt

/**
 * Runs inside the shell-user process that the app starts through the phone's own
 * ADB shell (Wireless debugging): the shell user holds CAPTURE_AUDIO_OUTPUT, so
 * this helper can record the real SIM call's downlink and uplink and play the other
 * phone's voice into the call. It connects back to the app over a loopback socket
 * for commands, and joins the call-audio relays itself.
 *
 * Started with: app_process /system/bin app.petros.call.HelperMain <port> <token>
 */
object HelperMain {
    private const val SAMPLE_RATE = 16000
    private const val FRAME_SAMPLES = 320
    // Audio sources for the two directions of a call (hidden constants kept numeric).
    private const val SOURCE_VOICE_UPLINK = 2
    private const val SOURCE_VOICE_DOWNLINK = 3
    private const val SOURCE_VOICE_CALL = 4

    @JvmStatic
    fun main(args: Array<String>) {
        val port = args.getOrNull(0)?.toIntOrNull() ?: return
        val token = args.getOrNull(1) ?: return
        var socket: Socket? = null
        var lastError: String? = null
        for (attempt in 0 until 20) {
            try {
                socket = Socket("127.0.0.1", port)
                break
            } catch (e: Exception) {
                lastError = e.message
                runCatching { Thread.sleep(150) }
            }
        }
        val sock = socket ?: run {
            System.err.println("petros-helper: connect failed: $lastError")
            return
        }
        val reader = BufferedReader(InputStreamReader(sock.getInputStream(), Charsets.UTF_8))
        val writer = BufferedWriter(OutputStreamWriter(sock.getOutputStream(), Charsets.UTF_8))
        val state = State()
        fun send(obj: JSONObject) {
            synchronized(writer) {
                runCatching {
                    writer.write(obj.toString())
                    writer.write("\n")
                    writer.flush()
                }
            }
        }
        send(
            JSONObject()
                .put("type", "hello")
                .put("token", token)
                .put("uid", android.os.Process.myUid()),
        )
        while (true) {
            val line = runCatching { reader.readLine() }.getOrNull() ?: break
            val cmd = runCatching { JSONObject(line) }.getOrNull() ?: continue
            when (cmd.optString("cmd")) {
                "config" -> state.configure(
                    cmd.optString("cloudUrl"),
                    cmd.optString("localUrl"),
                    cmd.optString("e2eKey"),
                )
                "start" -> {
                    state.start()
                    send(JSONObject().put("type", "status").put("bridge", state.running))
                }
                "stop" -> {
                    state.stop()
                    send(JSONObject().put("type", "status").put("bridge", state.running))
                }
                "measure" -> {
                    val rms = state.measure(cmd.optInt("ms", 3500))
                    send(JSONObject().put("type", "measure").put("down", rms[0]).put("up", rms[1]))
                }
                "ping" -> send(JSONObject().put("type", "pong"))
                "exit" -> {
                    state.stop()
                    return
                }
            }
        }
        state.stop()
    }

    private class State {
        @Volatile private var cloudUrl = ""
        @Volatile private var localUrl = ""
        @Volatile private var e2eKey: SecretKeySpec? = null
        @Volatile var running = false
            private set
        private var captureThread: Thread? = null
        private var keepAlive: Thread? = null
        private var reconnectThread: Thread? = null
        @Volatile private var activeUrls: List<String> = emptyList()
        private val sockets = CopyOnWriteArrayList<MiniWs>()
        private val playLock = Any()
        private var track: AudioTrack? = null

        fun configure(cloud: String, local: String, keyBase64: String) {
            cloudUrl = cloud
            localUrl = local
            e2eKey = if (keyBase64.isNotEmpty()) {
                runCatching {
                    SecretKeySpec(java.util.Base64.getDecoder().decode(keyBase64), "AES")
                }.getOrNull()
            } else {
                null
            }
        }

        private fun openSocket(url: String): MiniWs = MiniWs(
            url,
            onOpen = {},
            onBinary = { bytes -> play(bytes) },
            onClosed = {},
        )

        @Synchronized
        fun start() {
            if (running) return
            running = true
            val urls = listOf(cloudUrl, localUrl).filter { it.isNotBlank() }
            activeUrls = urls
            for (url in urls) {
                val ws = openSocket(url)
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
            // A dropped relay socket must be reopened while the call is still going.
            reconnectThread = Thread({
                while (running) {
                    try {
                        Thread.sleep(3000)
                    } catch (_: InterruptedException) {
                        break
                    }
                    if (!running) break
                    val urlsNow = activeUrls
                    for (index in urlsNow.indices) {
                        val current = sockets.getOrNull(index) ?: continue
                        if (!current.isOpen() && !current.isRunning()) {
                            runCatching { current.close() }
                            val fresh = openSocket(urlsNow[index])
                            runCatching { sockets.set(index, fresh) }
                            fresh.connect()
                        }
                    }
                }
            }, "petros-helper-reconnect").also { it.start() }
        }

        @Synchronized
        fun stop() {
            if (!running && sockets.isEmpty()) return
            running = false
            runCatching { captureThread?.interrupt() }
            captureThread = null
            runCatching { keepAlive?.interrupt() }
            keepAlive = null
            runCatching { reconnectThread?.interrupt() }
            reconnectThread = null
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
            // Prefer the downlink (what the other side says); VOICE_CALL mixes both
            // voices on phones that do not expose separate sources.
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
                    val pcm = bytes.copyOf(index)
                    val key = e2eKey
                    val frame = if (key != null) {
                        runCatching { E2eProtocol.sealFrame(key, pcm) }.getOrNull() ?: pcm
                    } else {
                        pcm
                    }
                    for (ws in sockets) if (ws.isOpen()) runCatching { ws.sendBinary(frame, frame.size) }
                }
            } catch (_: Exception) {
                /* call ended or permission revoked */
            } finally {
                runCatching { recorder.stop() }
                runCatching { recorder.release() }
            }
        }

        fun measure(durationMs: Int): IntArray {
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
            val key = e2eKey
            val pcm = if (key != null && data[0] == 0xE1.toByte()) {
                E2eProtocol.openFrame(key, data) ?: return
            } else {
                data
            }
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
                runCatching { player?.write(pcm, 0, pcm.size) }
            }
        }
    }
}
