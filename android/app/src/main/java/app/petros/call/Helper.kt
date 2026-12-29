package app.petros.call

import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings
import org.json.JSONObject
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.Base64

/**
 * App side of the built-in call-audio helper. It pairs with this phone's own
 * Wireless debugging (ADB) using the 6-digit code Android shows, starts
 * [HelperMain] as the shell user through its own ADB shell stream and controls it
 * over a loopback socket. No separate helper app (Shizuku, a computer, ...) is
 * needed. The shell user holds CAPTURE_AUDIO_OUTPUT, so the helper captures and
 * plays real SIM call audio; phones that do not allow it keep the in-app
 * microphone/speaker bridge.
 */
object Helper {
    @Volatile private var appContext: Context? = null
    @Volatile private var connected = false
    @Volatile private var bridgeRunning = false
    @Volatile private var lastUid = 0
    @Volatile private var lastBindAt = 0L
    @Volatile private var binding = false
    @Volatile private var helperSocket: Socket? = null
    @Volatile private var helperWriter: BufferedWriter? = null
    @Volatile private var shellStream: io.github.muntashirakon.adb.AdbStream? = null
    @Volatile private var serverSocket: ServerSocket? = null
    @Volatile private var helperToken: String = ""
    @Volatile private var lastConfig = ""
    private val measureLock = Object()
    @Volatile private var measureDown = -1
    @Volatile private var measureUp = -1

    fun available(): Boolean = AdbClient.supported()

    fun hasPermission(ctx: Context): Boolean = AdbClient.supported() && Prefs.adbPaired(ctx)

    fun isBound(): Boolean = connected

    fun statusText(ctx: Context): String {
        val stored = Prefs.helperStatus(ctx)
        if (stored.isNotEmpty()) return stored
        return if (connected) "Helper running as shell (uid $lastUid)" else "Helper off"
    }

    /** Ports found over mDNS; fields are null when nothing was discovered. */
    data class FoundPorts(val host: String?, val pairingPort: Int?, val connectPort: Int?)

    fun findPorts(ctx: Context, timeoutMs: Long = 6000): FoundPorts {
        val host = AdbClient.localWifiHost()
        val pairing = runCatching {
            AdbClient.discover(ctx.applicationContext, AdbClient.discoveryServicePairing(), timeoutMs)?.second
        }.getOrNull()
        val connect = runCatching {
            AdbClient.discover(ctx.applicationContext, AdbClient.discoveryServiceConnect(), timeoutMs)?.second
        }.getOrNull()
        return FoundPorts(host, pairing, connect)
    }

    /**
     * Pairs with the Wireless debugging dialog using its 6-digit code and the port
     * shown in that dialog. An empty port falls back to mDNS discovery.
     */
    fun pair(
        ctx: Context,
        pairingCode: String,
        hostInput: String?,
        pairingPortInput: String?,
        debugPortInput: String?,
    ): Boolean {
        val app = ctx.applicationContext
        appContext = app
        return try {
            val code = pairingCode.trim()
            if (!Regex("^\\d{6}$").matches(code)) {
                Prefs.setHelperStatus(app, "Enter all 6 digits of the pairing code")
                return false
            }
            val host = hostInput?.trim()?.ifEmpty { null }
                ?: AdbClient.localWifiHost()
                ?: throw IllegalStateException("Connect this phone to WiFi and try again")
            var port = pairingPortInput?.trim()?.toIntOrNull()
            if (port == null || port !in 1..65535) {
                Prefs.setHelperStatus(app, "Looking for the pairing service…")
                port = AdbClient.discover(app, AdbClient.discoveryServicePairing(), 6000)?.second
            }
            if (port == null || port !in 1..65535) {
                Prefs.setHelperStatus(
                    app,
                    "Pairing port missing — reply with the code and the port shown in the pairing popup",
                )
                return false
            }
            Prefs.setHelperStatus(app, "Pairing with $host:$port…")
            var usedHost = host
            try {
                AdbClient.pair(app, host, port, code)
            } catch (first: Exception) {
                // Some builds only answer on loopback: try 127.0.0.1 before giving up.
                if (host != "127.0.0.1") {
                    val retry = runCatching { AdbClient.pair(app, "127.0.0.1", port, code) }
                    if (retry.isSuccess) {
                        usedHost = "127.0.0.1"
                    } else {
                        throw first
                    }
                } else {
                    throw first
                }
            }
            Prefs.setAdbPaired(app, true)
            Prefs.setAdbHost(app, usedHost)
            val debugPort = debugPortInput?.trim()?.toIntOrNull()
            Prefs.setAdbPort(app, if (debugPort != null && debugPort in 1..65535) debugPort else 0)
            Prefs.setHelperEnabled(app, true)
            Prefs.setHelperStatus(app, "Paired — connecting to Wireless debugging…")
            bind(app)
        } catch (e: Exception) {
            Prefs.setHelperStatus(app, "Pairing failed: ${e.message ?: e.javaClass.simpleName}")
            false
        }
    }

    /** Opens Wireless debugging (or Developer options on phones without a direct screen). */
    fun openWirelessDebugging(ctx: Context): Boolean {
        val candidates = listOf(
            Intent("android.settings.WIRELESS_DEBUGGING_SETTINGS"),
            Intent("com.android.settings.WIRELESS_DEBUGGING_SETTINGS"),
            Intent().setComponent(
                android.content.ComponentName(
                    "com.android.settings",
                    "com.android.settings.Settings\$WirelessDebuggingActivity",
                ),
            ),
            Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS),
            Intent(Settings.ACTION_SETTINGS),
        )
        for (intent in candidates) {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val resolved = runCatching { ctx.packageManager.resolveActivity(intent, 0) }.getOrNull()
            if (resolved == null) continue
            if (runCatching { ctx.startActivity(intent) }.isSuccess) return true
        }
        return false
    }

    /** Keeps the helper connected and running only while a call is answered. */
    fun ensure(ctx: Context) {
        val app = ctx.applicationContext
        appContext = app
        if (!Prefs.helperEnabled(app)) return
        if (!AdbClient.supported()) {
            Prefs.setHelperStatus(app, "The helper needs Android 11+ Wireless debugging")
            return
        }
        if (!Prefs.adbPaired(app)) {
            Prefs.setHelperStatus(app, "Not paired yet — tap Connect audio helper")
            return
        }
        if (connected) {
            syncConfig(app)
            val inCall = Prefs.activeCallId(app) != null && Prefs.activeCallAnswered(app)
            if (inCall && !bridgeRunning) {
                sendCommand(JSONObject().put("cmd", "start"))
            } else if (!inCall && bridgeRunning) {
                sendCommand(JSONObject().put("cmd", "stop"))
            }
            return
        }
        val now = System.currentTimeMillis()
        if (binding || now - lastBindAt < 15000) return
        lastBindAt = now
        binding = true
        Thread({
            try {
                bind(app)
            } finally {
                binding = false
            }
        }, "petros-helper-bind").start()
    }

    @Synchronized
    fun bind(ctx: Context): Boolean {
        val app = ctx.applicationContext
        appContext = app
        if (connected) {
            syncConfig(app)
            return true
        }
        return try {
            if (!AdbClient.supported()) {
                Prefs.setHelperStatus(app, "The helper needs Android 11+ Wireless debugging")
                return false
            }
            if (!Prefs.adbPaired(app)) {
                Prefs.setHelperStatus(app, "Not paired yet — tap Connect audio helper")
                return false
            }
            Prefs.setHelperStatus(app, "Connecting to Wireless debugging…")
            if (!connectAdb(app)) {
                Prefs.setHelperStatus(
                    app,
                    "Wireless debugging not reachable — turn it on and try again",
                )
                return false
            }
            Prefs.setHelperStatus(app, "Starting helper as shell user…")
            val port = startServer()
            if (port <= 0) {
                Prefs.setHelperStatus(app, "Helper socket could not open")
                return false
            }
            // The shell runs our own class as the shell user from the installed APK:
            // the shell user holds CAPTURE_AUDIO_OUTPUT for real call audio.
            val command =
                """CLASSPATH=$(pm path ${app.packageName} | cut -d: -f2) app_process /system/bin app.petros.call.HelperMain $port $helperToken"""
            val stream = AdbClient.openShell(app, command)
            shellStream = stream
            Thread({ readShell(stream, app) }, "petros-adb-shell").start()
            var waited = 0
            while (!connected && waited < 10000) {
                runCatching { Thread.sleep(100) }
                waited += 100
            }
            if (!connected) {
                Prefs.setHelperStatus(app, "Helper did not start — check Wireless debugging")
                runCatching { stream.close() }
                shellStream = null
                return false
            }
            Prefs.setHelperStatus(app, "Helper running as shell (uid $lastUid)")
            true
        } catch (e: Exception) {
            Prefs.setHelperStatus(app, "Helper failed: ${e.message ?: "error"}")
            false
        }
    }

    private fun connectAdb(app: Context): Boolean {
        if (AdbClient.isConnected(app)) return true
        val localHost = AdbClient.localWifiHost() ?: "127.0.0.1"
        val preferredHost = Prefs.adbHost(app).ifEmpty { localHost }
        // Try the remembered address/port first (fast when it is still the same).
        val savedPort = Prefs.adbPort(app)
        if (savedPort in 1..65535) {
            for (host in listOf(preferredHost, localHost, "127.0.0.1").distinct()) {
                if (runCatching { AdbClient.connect(app, host, savedPort) }.getOrDefault(false)) {
                    Prefs.setAdbHost(app, host)
                    return true
                }
            }
        }
        Prefs.setHelperStatus(app, "Looking for Wireless debugging…")
        val found = AdbClient.discover(app, AdbClient.discoveryServiceConnect(), 6000)
        val port = found?.second
        if (port != null && port in 1..65535) {
            val hosts = listOfNotNull(
                found.first,
                preferredHost,
                localHost,
                "127.0.0.1",
            ).distinct()
            for (host in hosts) {
                if (runCatching { AdbClient.connect(app, host, port) }.getOrDefault(false)) {
                    Prefs.setAdbHost(app, host)
                    Prefs.setAdbPort(app, port)
                    return true
                }
            }
        }
        return false
    }

    /** Stores the port shown at the top of Wireless debugging and connects immediately. */
    fun connectNow(ctx: Context, hostInput: String?, debugPortInput: String?): Boolean {
        val app = ctx.applicationContext
        appContext = app
        val host = hostInput?.trim()?.ifEmpty { null } ?: AdbClient.localWifiHost() ?: Prefs.adbHost(app)
        if (host.isNotBlank()) Prefs.setAdbHost(app, host)
        val port = debugPortInput?.trim()?.toIntOrNull()
        if (port != null && port in 1..65535) Prefs.setAdbPort(app, port)
        Prefs.setHelperEnabled(app, true)
        return bind(app)
    }

    private fun startServer(): Int {
        val existing = serverSocket
        if (existing != null && !existing.isClosed) return existing.localPort
        return try {
            val ss = ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"))
            serverSocket = ss
            val tokenBytes = ByteArray(16).also { SecureRandom().nextBytes(it) }
            helperToken = tokenBytes.joinToString("") { (it.toInt() and 0xFF).toString(16).padStart(2, '0') }
            Thread({
                while (!ss.isClosed) {
                    val socket = runCatching { ss.accept() }.getOrNull() ?: break
                    Thread({ acceptHelper(socket) }, "petros-helper-client").start()
                }
            }, "petros-helper-server").start()
            ss.localPort
        } catch (_: Exception) {
            -1
        }
    }

    private fun acceptHelper(socket: Socket) {
        val app = appContext ?: return
        try {
            val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
            val writer = BufferedWriter(OutputStreamWriter(socket.getOutputStream(), Charsets.UTF_8))
            val helloLine = reader.readLine() ?: return
            val hello = JSONObject(helloLine)
            if (hello.optString("type") != "hello" || hello.optString("token") != helperToken) {
                runCatching { socket.close() }
                return
            }
            helperSocket = socket
            helperWriter = writer
            lastUid = hello.optInt("uid", 0)
            connected = true
            lastConfig = ""
            Prefs.setHelperStatus(app, "Helper running as shell (uid $lastUid)")
            syncConfig(app)
            if (Prefs.activeCallId(app) != null && Prefs.activeCallAnswered(app)) {
                // The shell helper takes over the call audio; stop the microphone/speaker fallback.
                runCatching { AudioBridge.stop(app) }
                AudioBridge.prepareCallAudioRoute(app)
                sendCommand(JSONObject().put("cmd", "start"))
            }
            while (true) {
                val line = reader.readLine() ?: break
                val msg = runCatching { JSONObject(line) }.getOrNull() ?: continue
                when (msg.optString("type")) {
                    "status" -> bridgeRunning = msg.optBoolean("bridge", false)
                    "measure" -> {
                        measureDown = msg.optInt("down", 0)
                        measureUp = msg.optInt("up", 0)
                        synchronized(measureLock) { measureLock.notifyAll() }
                    }
                }
            }
        } catch (_: Exception) {
            /* closed */
        } finally {
            connected = false
            bridgeRunning = false
            helperSocket = null
            helperWriter = null
            Prefs.setHelperStatus(app, "Helper stopped — reconnecting…")
        }
    }

    private fun readShell(stream: io.github.muntashirakon.adb.AdbStream, app: Context) {
        try {
            val input = stream.openInputStream()
            val buffer = ByteArray(1024)
            while (true) {
                val read = runCatching { input.read(buffer) }.getOrDefault(-1)
                if (read <= 0) break
            }
        } catch (_: Exception) {
            /* stream closed */
        } finally {
            Prefs.setHelperStatus(app, "Helper stopped — reconnecting…")
        }
    }

    private fun sendCommand(command: JSONObject) {
        val writer = helperWriter ?: return
        synchronized(writer) {
            runCatching {
                writer.write(command.toString())
                writer.write("\n")
                writer.flush()
            }
        }
    }

    private fun syncConfig(app: Context) {
        if (!connected) return
        val cloud = AudioBridge.cloudAudioUrl(app)
        val local = "ws://127.0.0.1:${LocalServer.PORT}/api/audio/helper"
        val key = E2e.sharedKeyBytes(app)?.let { Base64.getEncoder().encodeToString(it) } ?: ""
        val signature = "$cloud|$local|$key"
        if (signature == lastConfig) return
        lastConfig = signature
        sendCommand(
            JSONObject()
                .put("cmd", "config")
                .put("cloudUrl", cloud)
                .put("localUrl", local)
                .put("e2eKey", key),
        )
    }

    fun stopBridge() {
        if (bridgeRunning) sendCommand(JSONObject().put("cmd", "stop"))
    }

    /** Records the real call's downlink and uplink for a moment: [downlinkRms, uplinkRms]. */
    fun measureCall(durationMs: Int): IntArray? {
        if (!connected) return null
        val wasRunning = bridgeRunning
        if (wasRunning) {
            sendCommand(JSONObject().put("cmd", "stop"))
            // Give the helper a moment to release the call recorders.
            runCatching { Thread.sleep(300) }
        }
        measureDown = -1
        measureUp = -1
        sendCommand(JSONObject().put("cmd", "measure").put("ms", durationMs))
        val deadline = System.currentTimeMillis() + durationMs + 4000
        synchronized(measureLock) {
            while (measureDown < 0 && System.currentTimeMillis() < deadline) {
                runCatching { measureLock.wait(250) }
            }
        }
        val result = if (measureDown >= 0) intArrayOf(measureDown, measureUp.coerceAtLeast(0)) else null
        if (wasRunning) sendCommand(JSONObject().put("cmd", "start"))
        return result
    }

    /** Stops the helper and the ADB connection (used when the feature is switched off). */
    @Synchronized
    fun shutdown(ctx: Context) {
        val app = ctx.applicationContext
        sendCommand(JSONObject().put("cmd", "exit"))
        connected = false
        bridgeRunning = false
        runCatching { helperSocket?.close() }
        helperSocket = null
        helperWriter = null
        runCatching { shellStream?.close() }
        shellStream = null
        runCatching { serverSocket?.close() }
        serverSocket = null
        AdbClient.disconnect(app)
        Prefs.setHelperStatus(app, "Helper off")
    }
}
