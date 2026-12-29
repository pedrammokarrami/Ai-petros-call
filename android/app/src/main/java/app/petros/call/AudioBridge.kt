package app.petros.call

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.net.Uri
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.os.Build

/**
 * Streams live call audio to the paired web app over the server and plays the web
 * app's voice into the call. The call is routed to a connected Bluetooth headset
 * when there is one; otherwise the phone switches to speaker so its microphone and
 * speaker bridge the GSM call (the audio path falls back automatically).
 */
object AudioBridge {
    private const val SAMPLE_RATE = 16000
    private const val FRAME_SAMPLES = 320 // 20 ms at 16 kHz mono PCM16

    @Volatile private var running = false
    private var socket: MiniWs? = null
    private var record: AudioRecord? = null
    private var track: AudioTrack? = null
    private var audioManager: AudioManager? = null
    private var captureThread: Thread? = null
    private var keepAlive: Thread? = null
    private val playLock = Any()
    @Volatile private var usingBluetooth = false

    /** Frames captured from the call microphone also go to a web page on the local network. */
    @Volatile var localSink: ((ByteArray) -> Unit)? = null

    /** Application context used to seal and open audio frames with the shared E2E key. */
    @Volatile var appContext: Context? = null

    fun playLocal(data: ByteArray) = play(data)

    @Synchronized
    fun start(ctx: Context, callId: String) {
        if (running) return
        val app = ctx.applicationContext
        appContext = app
        userAgentUrl = audioUrl(app)
        running = true
        routeAudio(app)
        // Make sure the foreground service carries the microphone type before capture.
        runCatching { ListenerService.start(app) }
        connectSocket(app)
        captureThread = Thread({ captureLoop(app) }, "petros-audio-capture").also { it.start() }
        keepAlive = Thread({
            while (running) {
                try {
                    Thread.sleep(15000)
                } catch (_: InterruptedException) {
                    break
                }
                val ws = socket
                if (ws != null && ws.isOpen()) ws.ping()
            }
        }, "petros-audio-keepalive").also { it.start() }
        Prefs.setLastResult(app, "Call audio starting for ${callId.take(20)}")
    }

    @Volatile private var userAgentUrl: String = ""

    private fun connectSocket(app: Context) {
        val url = userAgentUrl
        if (url.isEmpty() || !running) return
        val ws = MiniWs(
            url,
            onOpen = { Prefs.setLastResult(app, "Live call audio connected") },
            onBinary = { bytes -> play(bytes) },
            onClosed = {
                Prefs.setLastResult(app, "Live call audio reconnecting…")
                if (running && socket === wsRef) {
                    Thread {
                        try {
                            Thread.sleep(1500)
                        } catch (_: InterruptedException) {
                            return@Thread
                        }
                        if (running) connectSocket(app)
                    }.start()
                }
            },
        )
        socket = ws
        wsRef = ws
        ws.connect()
    }

    private var wsRef: MiniWs? = null

    @Synchronized
    fun stop(ctx: Context) {
        if (!running) return
        running = false
        runCatching { record?.stop() }
        runCatching { record?.release() }
        record = null
        synchronized(playLock) {
            runCatching { track?.stop() }
            runCatching { track?.release() }
            track = null
        }
        socket?.close()
        socket = null
        wsRef = null
        runCatching { captureThread?.interrupt() }
        captureThread = null
        runCatching { keepAlive?.interrupt() }
        keepAlive = null
        restoreAudio(ctx.applicationContext)
    }

    fun isRunning(): Boolean = running

    /**
     * Routes the call to the speaker for the shell-user helper bridge too, so the web
     * voice it plays out of the speaker is picked up by the phone's microphone and sent
     * to the other side of the SIM call.
     */
    @Synchronized
    fun prepareCallAudioRoute(ctx: Context) {
        val app = ctx.applicationContext
        appContext = app
        if (running) return
        routeAudio(app)
    }

    @Synchronized
    fun restoreCallAudioRoute() {
        if (running) return
        val app = appContext ?: return
        restoreAudio(app)
    }

    fun cloudAudioUrl(ctx: Context): String = audioUrl(ctx)

    private fun audioUrl(ctx: Context): String {
        val base = Prefs.serverUrl(ctx).trim().trimEnd('/')
        if (base.isEmpty()) return ""
        val wsBase = when {
            base.startsWith("https://") -> "wss://" + base.removePrefix("https://")
            base.startsWith("http://") -> "ws://" + base.removePrefix("http://")
            base.startsWith("wss://") || base.startsWith("ws://") -> base
            else -> return ""
        }
        val query = "deviceId=" + Uri.encode(Prefs.deviceId(ctx)) +
            "&secret=" + Uri.encode(Prefs.deviceSecret(ctx)) +
            "&role=phone"
        return "$wsBase/api/audio?$query"
    }

    private fun routeAudio(app: Context) {
        val manager = app.getSystemService(AudioManager::class.java) ?: return
        audioManager = manager
        runCatching { manager.mode = AudioManager.MODE_IN_COMMUNICATION }
        var bluetooth = false
        try {
            val adapter = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                app.getSystemService(BluetoothManager::class.java)?.adapter
            } else null
            bluetooth = adapter?.isEnabled == true &&
                adapter.getProfileConnectionState(BluetoothProfile.HEADSET) == BluetoothAdapter.STATE_CONNECTED
        } catch (_: Exception) {
            bluetooth = false
        }
        if (bluetooth) {
            try {
                manager.startBluetoothSco()
                manager.isBluetoothScoOn = true
                usingBluetooth = true
                Prefs.setLastResult(app, "Call audio via Bluetooth headset")
                return
            } catch (_: Exception) {
                usingBluetooth = false
            }
        }
        runCatching { manager.isSpeakerphoneOn = true }
        Prefs.setLastResult(app, "Call audio via speaker (no Bluetooth headset)")
    }

    private fun restoreAudio(app: Context) {
        val manager = audioManager ?: return
        runCatching { if (usingBluetooth) manager.stopBluetoothSco() }
        runCatching { manager.isBluetoothScoOn = false }
        runCatching { manager.isSpeakerphoneOn = false }
        runCatching { manager.mode = AudioManager.MODE_NORMAL }
        usingBluetooth = false
    }

    private fun captureLoop(app: Context) {
        val minBuffer = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        val recorder = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(minBuffer, FRAME_SAMPLES * 2 * 4),
            )
        } catch (_: Exception) {
            null
        }
        if (recorder == null || recorder.state != AudioRecord.STATE_INITIALIZED) {
            runCatching { recorder?.release() }
            Prefs.setLastResult(app, "Call microphone could not start")
            return
        }
        record = recorder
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
                val frame = E2e.sealFrame(app, bytes.copyOf(index))
                socket?.sendBinary(frame, frame.size)
                localSink?.invoke(frame)
            }
        } catch (_: Exception) {
            // call ended
        } finally {
            runCatching { recorder.stop() }
            runCatching { recorder.release() }
            if (record === recorder) record = null
        }
    }

    private fun play(data: ByteArray) {
        if (!running || data.isEmpty()) return
        val ctx = appContext
        val pcm = if (ctx != null) (E2e.openFrame(ctx, data) ?: return) else data
        if (pcm.isEmpty()) return
        synchronized(playLock) {
            var player = track
            if (player == null) {
                val minBuffer = AudioTrack.getMinBufferSize(
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_OUT_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                )
                player = try {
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
                } catch (_: Exception) {
                    null
                }
                track = player
                runCatching { player?.play() }
            }
            runCatching { player?.write(pcm, 0, pcm.size) }
        }
    }
}
