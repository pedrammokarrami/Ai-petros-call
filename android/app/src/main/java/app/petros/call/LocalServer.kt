package app.petros.call

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.Build
import android.provider.CallLog
import android.provider.ContactsContract
import android.provider.Telephony
import android.telecom.TelecomManager
import android.telephony.SmsManager
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Base64
import java.util.Collections
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Serves the bundled Relay web app on the phone's own network address
 * (http://<phone-ip>:8090), with a local API over the phone's real SMS, call log
 * and contacts, plus a local audio WebSocket. Works with no internet on the
 * same WiFi or over the phone's Bluetooth tethering network.
 */
object LocalServer {
    const val PORT = 8090
    private const val PREFS = "petros_local"

    @Volatile private var running = false
    private var serverSocket: ServerSocket? = null
    private var acceptThread: Thread? = null
    private val audioClients = CopyOnWriteArrayList<Socket>()
    private val helperClients = CopyOnWriteArrayList<Socket>()
    private val sseClients = CopyOnWriteArrayList<Socket>()

    fun localUrls(): List<String> {
        val out = mutableListOf<String>()
        collectUrls(null).forEach { out.add("http://${it.second}") }
        return out.distinct()
    }

    /** The phone's address on its Bluetooth tethering network (bnep0, 192.168.44.x). */
    fun bluetoothUrls(): List<String> = localUrls().filter { LocalProtocol.isBluetoothUrl(it) }

    private fun collectUrls(kind: String?): List<Pair<String, String>> {
        val out = mutableListOf<Pair<String, String>>()
        try {
            for (iface in NetworkInterface.getNetworkInterfaces() ?: return emptyList()) {
                if (!iface.isUp || iface.isLoopback) continue
                val ifaceKind = LocalProtocol.classifyInterface(iface.name)
                if (kind != null && ifaceKind != kind) continue
                for (address in iface.inetAddresses) {
                    if (address is Inet4Address && !address.isLoopbackAddress && address.isSiteLocalAddress) {
                        out.add(ifaceKind to "${address.hostAddress}:$PORT")
                    }
                }
            }
        } catch (_: Exception) {
            /* no interfaces */
        }
        return out
    }

    fun start(ctx: Context) {
        if (running) return
        running = true
        val app = ctx.applicationContext
        appContext = app
        AudioBridge.appContext = app
        AudioBridge.localSink = { frame -> broadcastCaptured(frame) }
        acceptThread = Thread({
            try {
                val socket = ServerSocket()
                socket.reuseAddress = true
                socket.bind(InetSocketAddress(PORT))
                serverSocket = socket
                while (running) {
                    val client = try {
                        socket.accept()
                    } catch (_: Exception) {
                        break
                    }
                    Thread({ handleClient(app, client) }, "petros-local-http").start()
                }
            } catch (_: Exception) {
                running = false
            }
        }, "petros-local-server").also { it.start() }
    }

    fun stop() {
        running = false
        runCatching { serverSocket?.close() }
        serverSocket = null
        for (client in audioClients + sseClients + helperClients) runCatching { client.close() }
        audioClients.clear()
        helperClients.clear()
        sseClients.clear()
    }

    // ---- HTTP -----------------------------------------------------------------

    private fun handleClient(ctx: Context, socket: Socket) {
        try {
            socket.soTimeout = 0
            val input = BufferedInputStream(socket.getInputStream())
            val output = socket.getOutputStream()
            val requestLine = readLine(input) ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) return
            val method = parts[0].uppercase(Locale.US)
            val rawPath = parts[1]
            val headers = mutableMapOf<String, String>()
            while (true) {
                val line = readLine(input) ?: break
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) headers[line.substring(0, colon).trim().lowercase(Locale.US)] = line.substring(colon + 1).trim()
            }
            val path = rawPath.substringBefore('?')
            when (LocalProtocol.routeFor(method, path)) {
                "helperAudio" -> if (headers["upgrade"]?.equals("websocket", true) == true) {
                    attachHelperAudioSocket(socket, input, output, headers["sec-websocket-key"] ?: "")
                    return
                }
                "audio" -> if (headers["upgrade"]?.equals("websocket", true) == true) {
                    attachAudioSocket(socket, input, output, headers["sec-websocket-key"] ?: "")
                    return
                }
                "events" -> {
                    streamEvents(ctx, socket, output)
                    return
                }
            }
            val contentLength = headers["content-length"]?.toIntOrNull() ?: 0
            val body = if (method == "POST" || method == "PUT") readBody(input, contentLength) else ""
            route(ctx, method, path, body, output, socket)
        } catch (_: Exception) {
            runCatching { socket.close() }
        }
    }

    private fun route(ctx: Context, method: String, path: String, body: String, output: OutputStream, socket: Socket) {
        when (LocalProtocol.routeFor(method, path)) {
            "health" -> respondJson(output, 200, JSONObject().put("status", "ok").put("service", "petros-call").put("local", true))
            "state" -> respondText(output, 200, "application/json; charset=utf-8", buildState(ctx))
            "send" -> {
                val json = runCatching { JSONObject(body) }.getOrNull()
                val threadId = json?.optString("threadId").orEmpty()
                val rawText = json?.optString("text").orEmpty()
                val text = if (E2eProtocol.isSealed(rawText)) E2e.openText(ctx, rawText).orEmpty() else rawText
                val sim = json?.optString("sim").orEmpty()
                val phone = threadId.removePrefix("local-")
                if (phone.isNotEmpty() && text.isNotEmpty()) sendSms(ctx, phone, text, sim)
                respondText(output, 200, "application/json; charset=utf-8", buildState(ctx))
            }
            "call" -> {
                val json = runCatching { JSONObject(body) }.getOrNull()
                val rawPhone = json?.optString("phone").orEmpty()
                val phone = if (E2eProtocol.isSealed(rawPhone)) E2e.openText(ctx, rawPhone).orEmpty() else rawPhone
                val sim = json?.optString("sim").orEmpty()
                dial(ctx, phone, sim.ifEmpty { threadSim(ctx, phone) })
                respondJson(output, 200, JSONObject().put("ok", true).put("queued", true))
            }
            "callAction" -> {
                val json = runCatching { JSONObject(body) }.getOrNull()
                val action = json?.optString("action").orEmpty()
                callAction(ctx, action)
                respondJson(output, 200, JSONObject().put("ok", true))
            }
            "adbPair" -> {
                val json = runCatching { JSONObject(body) }.getOrNull()
                val code = json?.optString("code").orEmpty().trim()
                val port = json?.optInt("port", 0) ?: 0
                val host = json?.optString("host").orEmpty().trim().ifEmpty { null }
                if (code.isNotEmpty() && !Regex("^\\d{6}$").matches(code)) {
                    respondJson(output, 400, JSONObject().put("ok", false).put("error", "Enter the 6-digit pairing code"))
                } else if (code.isEmpty() && port !in 1..65535) {
                    respondJson(output, 400, JSONObject().put("ok", false).put("error", "Enter the port shown at the top of Wireless debugging"))
                } else {
                    val app = ctx.applicationContext
                    val ok = runCatching {
                        if (code.isEmpty()) {
                            Helper.connectNow(app, host, port.toString())
                        } else {
                            Helper.pair(app, code, host, if (port in 1..65535) port.toString() else null, null)
                        }
                    }.getOrDefault(false)
                    val bound = Helper.isBound()
                    val command = JSONObject().put("id", "local")
                    if (ok && bound) {
                        command.put("status", "done")
                    } else {
                        val reason = if (ok) {
                            "Paired, but the helper did not connect — enter the \"IP address & Port\" shown at the top of Wireless debugging in the web app."
                        } else {
                            Helper.statusText(app).ifEmpty { "Pairing failed" }
                        }
                        Prefs.setHelperStatus(app, reason)
                        command.put("status", "failed").put("error", reason)
                    }
                    respondJson(output, 200, JSONObject().put("ok", true).put("queued", false).put("command", command))
                }
            }
            "thread" -> {
                val json = runCatching { JSONObject(body) }.getOrNull()
                val phone = json?.optString("phone").orEmpty()
                val name = json?.optString("name").orEmpty()
                if (phone.isNotEmpty() && name.isNotEmpty()) rememberThread(ctx, phone, name)
                respondText(output, 200, "application/json; charset=utf-8", buildState(ctx))
            }
            "threadId" -> {
                val id = Uri.decode(path.removePrefix("/api/threads/").substringBefore("/"))
                val phone = id.removePrefix("local-")
                if (method == "DELETE") {
                    forgetThread(ctx, phone)
                } else if (method == "POST" && path.endsWith("/sim")) {
                    val json = runCatching { JSONObject(body) }.getOrNull()
                    rememberThreadSim(ctx, phone, json?.optString("sim").orEmpty())
                }
                respondText(output, 200, "application/json; charset=utf-8", buildState(ctx))
            }
            "deleteCall" -> respondText(output, 200, "application/json; charset=utf-8", buildState(ctx))
            "e2eKey" -> {
                val json = runCatching { JSONObject(body) }.getOrNull()
                val publicKey = json?.optString("publicKey").orEmpty().trim()
                if (publicKey.length in 80..130 && publicKey.matches(Regex("^[A-Za-z0-9_-]+$"))) {
                    E2e.setPeer(ctx, publicKey)
                    respondJson(output, 200, JSONObject().put("ok", true).put("fingerprint", E2e.fingerprint(ctx)))
                } else {
                    respondJson(output, 400, JSONObject().put("ok", false).put("error", "invalid public key"))
                }
            }
            "audio" -> respondText(output, 400, "text/plain; charset=utf-8", "WebSocket upgrade required")
            "logout" -> respondJson(output, 200, JSONObject().put("ok", true))
            "unknownApi" -> respondJson(output, 404, JSONObject().put("ok", false).put("error", "unknown endpoint"))
            "asset" -> serveAsset(ctx, path, output, method == "HEAD")
            else -> respondText(output, 405, "text/plain; charset=utf-8", "Method not allowed")
        }
    }

    private fun serveAsset(ctx: Context, path: String, output: OutputStream, headOnly: Boolean) {
        var rel = path.trimStart('/')
        if (rel.isEmpty()) rel = "index.html"
        if (rel.contains("..")) rel = "index.html"
        val bytes = try {
            val stream = ctx.assets.open("web/$rel")
            stream.use { it.readBytes() }
        } catch (_: Exception) {
            if (rel.contains('.')) {
                respondText(output, 404, "text/plain; charset=utf-8", "Not found")
                return
            }
            try {
                ctx.assets.open("web/index.html").use { it.readBytes() }
            } catch (_: Exception) {
                respondText(output, 404, "text/plain; charset=utf-8", "Web app not bundled")
                return
            }
        }
        val mime = when (rel.substringAfterLast('.', "").lowercase(Locale.US)) {
            "html" -> "text/html; charset=utf-8"
            "js" -> "text/javascript; charset=utf-8"
            "css" -> "text/css; charset=utf-8"
            "json" -> "application/json; charset=utf-8"
            "webmanifest" -> "application/manifest+json; charset=utf-8"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "ico" -> "image/x-icon"
            "woff2" -> "font/woff2"
            else -> "application/octet-stream"
        }
        val header = "HTTP/1.1 200 OK\r\nContent-Type: $mime\r\nContent-Length: ${bytes.size}\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n"
        output.write(header.toByteArray(Charsets.UTF_8))
        if (!headOnly) output.write(bytes)
        output.flush()
    }

    private fun respondJson(output: OutputStream, status: Int, json: JSONObject) =
        respondText(output, status, "application/json; charset=utf-8", json.toString())

    private fun respondText(output: OutputStream, status: Int, mime: String, text: String) {
        val body = text.toByteArray(Charsets.UTF_8)
        val reason = if (status == 200) "OK" else "Error"
        val header = "HTTP/1.1 $status $reason\r\nContent-Type: $mime\r\nContent-Length: ${body.size}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        output.write(header.toByteArray(Charsets.UTF_8))
        output.write(body)
        output.flush()
    }

    private fun readLine(input: InputStream): String? {
        val builder = StringBuilder()
        while (true) {
            val b = input.read()
            if (b < 0) return if (builder.isEmpty()) null else builder.toString()
            if (b == '\n'.code) return builder.toString().trimEnd('\r')
            builder.append(b.toChar())
            if (builder.length > 8192) return builder.toString()
        }
    }

    private fun readBody(input: InputStream, length: Int): String {
        if (length <= 0) return ""
        val buffer = ByteArray(minOf(length, 2_000_000))
        var read = 0
        while (read < buffer.size) {
            val n = input.read(buffer, read, buffer.size - read)
            if (n < 0) break
            read += n
        }
        return String(buffer, 0, read, Charsets.UTF_8)
    }

    // ---- Events (SSE) ---------------------------------------------------------

    private fun streamEvents(ctx: Context, socket: Socket, output: OutputStream) {
        val header = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\n\r\n"
        output.write(header.toByteArray(Charsets.UTF_8))
        output.flush()
        sseClients.add(socket)
        try {
            writeEvent(output, buildState(ctx))
            while (running) {
                Thread.sleep(3000)
                writeEvent(output, buildState(ctx))
            }
        } catch (_: Exception) {
            /* client left */
        } finally {
            sseClients.remove(socket)
            runCatching { socket.close() }
        }
    }

    private fun writeEvent(output: OutputStream, state: String) {
        output.write("event: state\ndata: $state\n\n".toByteArray(Charsets.UTF_8))
        output.flush()
    }

    // ---- WebSocket audio ------------------------------------------------------

    private fun attachAudioSocket(socket: Socket, input: InputStream, output: OutputStream, key: String) {
        val accept = Base64.getEncoder().encodeToString(
            MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()),
        )
        output.write(
            ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: $accept\r\n\r\n").toByteArray(Charsets.UTF_8),
        )
        output.flush()
        audioClients.add(socket)
        runCatching { output.write(LocalProtocol.wsFrame(0x1, "{\"type\":\"ready\",\"role\":\"web\",\"peers\":[\"phone\"]}".toByteArray())) }
        try {
            while (running && !socket.isClosed) {
                val b0 = input.read()
                if (b0 < 0) break
                val b1 = input.read()
                if (b1 < 0) break
                val opcode = b0 and 0x0F
                val masked = (b1 and 0x80) != 0
                var length = (b1 and 0x7F).toLong()
                if (length == 126L) length = ((input.read() shl 8) or input.read()).toLong()
                else if (length == 127L) {
                    var value = 0L
                    for (i in 0 until 8) value = (value shl 8) or input.read().toLong()
                    length = value
                }
                val mask = if (masked) ByteArray(4).also { input.read(it) } else null
                val payload = ByteArray(length.toInt().coerceIn(0, 1_000_000))
                var read = 0
                while (read < payload.size) {
                    val n = input.read(payload, read, payload.size - read)
                    if (n < 0) break
                    read += n
                }
                if (mask != null) for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
                when (opcode) {
                    0x2 -> {
                        val helpers = helperClients.toList()
                        if (helpers.isEmpty()) {
                            AudioBridge.playLocal(payload)
                        } else {
                            val frame = LocalProtocol.wsFrame(0x2, payload)
                            for (helper in helpers) {
                                runCatching { helper.getOutputStream().write(frame) }
                            }
                        }
                    }
                    0x8 -> break
                    0x9 -> runCatching { output.write(LocalProtocol.wsFrame(0xA, payload)) }
                    else -> {}
                }
            }
        } catch (_: Exception) {
            /* closed */
        } finally {
            audioClients.remove(socket)
            runCatching { socket.close() }
        }
    }

    private fun wsFrame(opcode: Int, payload: ByteArray): ByteArray = LocalProtocol.wsFrame(opcode, payload)

    /** Captured call audio goes to local web pages and to the BLE central (iPhone). */
    private fun broadcastCaptured(frame: ByteArray) {
        val packet = LocalProtocol.wsFrame(0x2, frame)
        for (client in audioClients) runCatching { client.getOutputStream().write(packet) }
        runCatching { BleLink.sendAudio(frame) }
    }

    /** Audio frames arriving from the BLE central (iPhone) are played into the call. */
    fun deliverFromRemote(frame: ByteArray) {
        val helpers = helperClients.toList()
        if (helpers.isNotEmpty()) {
            val packet = LocalProtocol.wsFrame(0x2, frame)
            for (helper in helpers) runCatching { helper.getOutputStream().write(packet) }
        } else {
            AudioBridge.playLocal(frame)
        }
    }

    /**
     * The shell-user call-audio helper connects here: its captured SIM-call audio is
     * fanned out to the local web page, and the page's voice goes back to the helper
     * to be played into the call.
     */
    private fun attachHelperAudioSocket(socket: Socket, input: InputStream, output: OutputStream, key: String) {
        val accept = Base64.getEncoder().encodeToString(
            MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()),
        )
        output.write(
            ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: $accept\r\n\r\n").toByteArray(Charsets.UTF_8),
        )
        output.flush()
        helperClients.add(socket)
        try {
            while (running && !socket.isClosed) {
                val b0 = input.read()
                if (b0 < 0) break
                val b1 = input.read()
                if (b1 < 0) break
                val opcode = b0 and 0x0F
                val masked = (b1 and 0x80) != 0
                var length = (b1 and 0x7F).toLong()
                if (length == 126L) length = ((input.read() shl 8) or input.read()).toLong()
                else if (length == 127L) {
                    var value = 0L
                    for (i in 0 until 8) value = (value shl 8) or input.read().toLong()
                    length = value
                }
                val mask = if (masked) ByteArray(4).also { input.read(it) } else null
                val payload = ByteArray(length.toInt().coerceIn(0, 1_000_000))
                var read = 0
                while (read < payload.size) {
                    val n = input.read(payload, read, payload.size - read)
                    if (n < 0) break
                    read += n
                }
                if (mask != null) for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
                when (opcode) {
                    0x2 -> broadcastCaptured(payload)
                    0x8 -> break
                    0x9 -> runCatching { output.write(LocalProtocol.wsFrame(0xA, payload)) }
                    else -> {}
                }
            }
        } catch (_: Exception) {
            /* closed */
        } finally {
            helperClients.remove(socket)
            runCatching { socket.close() }
        }
    }

    // ---- Local actions --------------------------------------------------------

    private fun sendSms(ctx: Context, phone: String, text: String, sim: String = "") {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) return
        try {
            val baseSms = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) ctx.getSystemService(SmsManager::class.java) else SmsManager.getDefault()
            val subId = Sims.subId(sim)
            val sms = if (subId >= 0) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    baseSms?.createForSubscriptionId(subId) ?: baseSms
                } else {
                    SmsManager.getSmsManagerForSubscriptionId(subId)
                }
            } else {
                baseSms
            } ?: return
            val parts = sms.divideMessage(text)
            if (parts.size > 1) sms.sendMultipartTextMessage(phone, null, parts, null, null) else sms.sendTextMessage(phone, null, text, null, null)
            rememberSent(ctx, phone, text)
        } catch (_: Exception) {
            /* permission or radio error */
        }
    }

    private fun dial(ctx: Context, phone: String, sim: String = "") {
        if (phone.isBlank() || ContextCompat.checkSelfPermission(ctx, Manifest.permission.CALL_PHONE) != PackageManager.PERMISSION_GRANTED) return
        try {
            val uri = Uri.fromParts("tel", phone, null)
            val extras = Bundle()
            val subId = Sims.subId(sim)
            if (subId >= 0) {
                runCatching {
                    val telecom = ctx.getSystemService(TelecomManager::class.java)
                    val handle = telecom?.callCapablePhoneAccounts?.firstOrNull { it.id == subId.toString() }
                    if (handle != null) extras.putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, handle)
                }
            }
            val telecom = ctx.getSystemService(TelecomManager::class.java)
            if (telecom != null) telecom.placeCall(uri, extras) else return
            CallTracker.beginOutgoing(ctx, "call-local-${System.currentTimeMillis()}", phone)
        } catch (_: Exception) {
            /* dial failed */
        }
    }

    private fun callAction(ctx: Context, action: String) {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.ANSWER_PHONE_CALLS) != PackageManager.PERMISSION_GRANTED) return
        try {
            val telecom = ctx.getSystemService(TelecomManager::class.java) ?: return
            if (action == "answer") telecom.acceptRingingCall()
            else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) telecom.endCall()
        } catch (_: Exception) {
            /* ignore */
        }
    }

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun rememberSent(ctx: Context, phone: String, text: String) {
        val sp = prefs(ctx)
        val root = runCatching { JSONObject(sp.getString("sent", "{}") ?: "{}") }.getOrDefault(JSONObject())
        val array = root.optJSONArray(phone) ?: JSONArray()
        array.put(JSONObject().put("id", "local-${System.currentTimeMillis()}").put("text", text).put("at", System.currentTimeMillis()))
        root.put(phone, array)
        sp.edit().putString("sent", root.toString()).apply()
    }

    private fun rememberThread(ctx: Context, phone: String, name: String) {
        val sp = prefs(ctx)
        val root = runCatching { JSONObject(sp.getString("threads", "{}") ?: "{}") }.getOrDefault(JSONObject())
        root.put(phone, name)
        sp.edit().putString("threads", root.toString()).apply()
    }

    private fun forgetThread(ctx: Context, phone: String) {
        val sp = prefs(ctx)
        val root = runCatching { JSONObject(sp.getString("threads", "{}") ?: "{}") }.getOrDefault(JSONObject())
        root.remove(phone)
        val sent = runCatching { JSONObject(sp.getString("sent", "{}") ?: "{}") }.getOrDefault(JSONObject())
        sent.remove(phone)
        val sims = runCatching { JSONObject(sp.getString("thread_sims", "{}") ?: "{}") }.getOrDefault(JSONObject())
        sims.remove(phone)
        sp.edit()
            .putString("threads", root.toString())
            .putString("sent", sent.toString())
            .putString("thread_sims", sims.toString())
            .apply()
    }

    private fun rememberThreadSim(ctx: Context, phone: String, sim: String) {
        if (phone.isEmpty()) return
        val sp = prefs(ctx)
        val root = runCatching { JSONObject(sp.getString("thread_sims", "{}") ?: "{}") }.getOrDefault(JSONObject())
        if (sim.isNotEmpty()) root.put(phone, sim) else root.remove(phone)
        sp.edit().putString("thread_sims", root.toString()).apply()
    }

    private fun threadSim(ctx: Context, phone: String): String {
        val root = runCatching { JSONObject(prefs(ctx).getString("thread_sims", "{}") ?: "{}") }.getOrDefault(JSONObject())
        return root.optString(phone, "")
    }

    // ---- State ----------------------------------------------------------------

    private fun iso(ms: Long): String {
        val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        format.timeZone = TimeZone.getTimeZone("UTC")
        return format.format(Date(ms))
    }

    private fun clock(ms: Long): String {
        val format = SimpleDateFormat("h:mm a", Locale.US)
        return format.format(Date(ms))
    }

    private data class ContactEntry(val name: String, val phone: String)

    private fun loadContacts(ctx: Context): List<ContactEntry> {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) return emptyList()
        val out = mutableListOf<ContactEntry>()
        val projection = arrayOf(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME, ContactsContract.CommonDataKinds.Phone.NUMBER)
        ctx.contentResolver.query(ContactsContract.CommonDataKinds.Phone.CONTENT_URI, projection, null, null, null)?.use { cursor ->
            val nameIndex = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME)
            val numberIndex = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.NUMBER)
            while (cursor.moveToNext() && out.size < 3000) {
                val name = cursor.getString(nameIndex)?.trim().orEmpty()
                val number = cursor.getString(numberIndex)?.trim().orEmpty()
                if (name.isNotEmpty() && number.isNotEmpty()) out.add(ContactEntry(name, number))
            }
        }
        return out
    }

    private fun digitsOf(raw: String): String = raw.filter { it.isDigit() }

    private fun buildState(ctx: Context): String {
        val contacts = loadContacts(ctx)
        val namesByDigits = HashMap<String, String>()
        for (contact in contacts) {
            val digits = digitsOf(contact.phone)
            val key = if (digits.length > 10) digits.takeLast(10) else digits
            if (key.isNotEmpty()) namesByDigits.putIfAbsent(key, contact.name)
        }
        fun nameFor(phone: String): String {
            val digits = digitsOf(phone)
            val key = if (digits.length > 10) digits.takeLast(10) else digits
            return namesByDigits[key] ?: phone
        }

        val threadsByPhone = LinkedHashMap<String, JSONObject>()
        val messageIds = HashMap<String, HashSet<String>>()
        val lastAt = HashMap<String, Long>()

        fun threadFor(phone: String): JSONObject {
            return threadsByPhone.getOrPut(phone) {
                val thread = JSONObject()
                    .put("id", "local-$phone")
                    .put("name", nameFor(phone))
                    .put("phone", phone)
                    .put("pinned", false)
                    .put("unreadCount", 0)
                    .put("lastTimestamp", "")
                    .put("routeMode", "server-routed")
                    .put("messages", JSONArray())
                val savedSim = threadSim(ctx, phone)
                if (savedSim.isNotEmpty()) thread.put("sim", savedSim)
                thread
            }
        }

        fun addMessage(phone: String, id: String, sender: String, text: String, at: Long, status: String?) {
            val thread = threadFor(phone)
            val seen = messageIds.getOrPut(phone) { HashSet() }
            if (!seen.add(id)) return
            val message = JSONObject().put("id", id).put("sender", sender).put("text", text).put("timestamp", clock(at))
            if (status != null) message.put("status", status)
            thread.getJSONArray("messages").put(message)
            if ((lastAt[phone] ?: 0L) <= at) {
                lastAt[phone] = at
                thread.put("lastTimestamp", clock(at))
            }
        }

        // SMS from the phone provider (inbox + sent), capped to the most recent 1500.
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED) {
            val rows = mutableListOf<Triple<String, JSONObject, Long>>()
            val projection = arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE, Telephony.Sms.TYPE, Telephony.Sms._ID)
            ctx.contentResolver.query(Telephony.Sms.CONTENT_URI, projection, null, null, "${Telephony.Sms.DATE} ASC")?.use { cursor ->
                val addressIndex = cursor.getColumnIndexOrThrow(Telephony.Sms.ADDRESS)
                val bodyIndex = cursor.getColumnIndexOrThrow(Telephony.Sms.BODY)
                val dateIndex = cursor.getColumnIndexOrThrow(Telephony.Sms.DATE)
                val typeIndex = cursor.getColumnIndexOrThrow(Telephony.Sms.TYPE)
                val idIndex = cursor.getColumnIndexOrThrow(Telephony.Sms._ID)
                while (cursor.moveToNext()) {
                    val address = cursor.getString(addressIndex)?.trim().orEmpty()
                    val body = cursor.getString(bodyIndex).orEmpty()
                    if (address.isEmpty() || body.isEmpty()) continue
                    val type = cursor.getInt(typeIndex)
                    val sent = type == Telephony.Sms.MESSAGE_TYPE_SENT
                    if (!sent && type != Telephony.Sms.MESSAGE_TYPE_INBOX) continue
                    val date = cursor.getLong(dateIndex)
                    val rowId = cursor.getLong(idIndex)
                    rows.add(Triple(address, JSONObject().put("id", "sms-$rowId").put("sender", if (sent) "me" else "them").put("text", body).put("timestamp", clock(date)).also { if (sent) it.put("status", "Delivered") }, date))
                    if (rows.size > 1500) rows.removeAt(0)
                }
            }
            for ((address, message, date) in rows) {
                addMessage(address, message.getString("id"), message.getString("sender"), message.getString("text"), date, message.optString("status").takeIf { it.isNotEmpty() })
            }
        }

        // Messages sent from the local web page before the provider stores them.
        val sentRoot = runCatching { JSONObject(prefs(ctx).getString("sent", "{}") ?: "{}") }.getOrDefault(JSONObject())
        for (phone in sentRoot.keys()) {
            val array = sentRoot.optJSONArray(phone) ?: continue
            for (i in 0 until array.length()) {
                val item = array.getJSONObject(i)
                addMessage(phone, item.optString("id"), "me", item.optString("text"), item.optLong("at"), "Server-Routed")
            }
        }
        // Threads opened from the local web page that have no message yet.
        val threadRoot = runCatching { JSONObject(prefs(ctx).getString("threads", "{}") ?: "{}") }.getOrDefault(JSONObject())
        for (phone in threadRoot.keys()) {
            if (!threadsByPhone.containsKey(phone)) {
                val thread = threadFor(phone)
                thread.put("name", threadRoot.optString(phone, phone))
            }
        }

        val threads = JSONArray()
        val ordered = threadsByPhone.values.sortedByDescending { lastAt[it.getString("phone")] ?: 0L }
        for (thread in ordered) threads.put(thread)

        val calls = JSONArray()
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED) {
            val projection = arrayOf(CallLog.Calls._ID, CallLog.Calls.NUMBER, CallLog.Calls.TYPE, CallLog.Calls.DATE, CallLog.Calls.DURATION, CallLog.Calls.CACHED_NAME)
            ctx.contentResolver.query(CallLog.Calls.CONTENT_URI, projection, null, null, "${CallLog.Calls.DATE} DESC")?.use { cursor ->
                val idIndex = cursor.getColumnIndexOrThrow(CallLog.Calls._ID)
                val numberIndex = cursor.getColumnIndexOrThrow(CallLog.Calls.NUMBER)
                val typeIndex = cursor.getColumnIndexOrThrow(CallLog.Calls.TYPE)
                val dateIndex = cursor.getColumnIndexOrThrow(CallLog.Calls.DATE)
                val durationIndex = cursor.getColumnIndexOrThrow(CallLog.Calls.DURATION)
                val nameIndex = cursor.getColumnIndexOrThrow(CallLog.Calls.CACHED_NAME)
                var count = 0
                while (cursor.moveToNext() && count < 200) {
                    val number = cursor.getString(numberIndex)?.trim().orEmpty()
                    if (number.isEmpty()) continue
                    val direction = when (cursor.getInt(typeIndex)) {
                        CallLog.Calls.INCOMING_TYPE -> "incoming"
                        CallLog.Calls.OUTGOING_TYPE -> "outgoing"
                        CallLog.Calls.MISSED_TYPE -> "missed"
                        else -> continue
                    }
                    val date = cursor.getLong(dateIndex)
                    val duration = cursor.getLong(durationIndex)
                    val name = cursor.getString(nameIndex)?.takeIf { it.isNotBlank() } ?: nameFor(number)
                    calls.put(
                        JSONObject()
                            .put("id", "local-call-${cursor.getLong(idIndex)}")
                            .put("phone", number)
                            .put("name", name)
                            .put("startedAt", iso(date))
                            .put("endedAt", iso(date + duration * 1000))
                            .put("direction", direction)
                            .put("answered", direction != "missed")
                            .put("durationSec", duration),
                    )
                    count += 1
                }
            }
        }

        val contactsJson = JSONArray()
        contacts.forEachIndexed { index, contact ->
            contactsJson.put(JSONObject().put("id", "lc-$index").put("name", contact.name).put("phone", contact.phone))
        }

        val urls = JSONArray()
        for (url in localUrls()) urls.put(url)
        val btUrls = JSONArray()
        for (url in bluetoothUrls()) btUrls.put(url)

        val activeCallJson = activeCall()
        val now = System.currentTimeMillis()
        val state = JSONObject()
            .put("ok", true)
            .put("demo", false)
            .put("auth", JSONObject().put("required", false))
            .put("paired", false)
            .put(
                "device",
                JSONObject()
                    .put("id", "local-phone")
                    .put("name", Prefs.deviceName(ctx))
                    .put("platform", "android")
                    .put("model", Build.MODEL.orEmpty())
                    .put("e2eKey", E2e.publicKey(ctx))
                    .put("localUrls", urls)
                    .put("bluetoothUrls", btUrls)
                    .put("sims", Sims.json(ctx)),
            )
            .put("gateway", JSONObject().put("configured", true).put("mode", "local"))
            .put("ble", JSONObject().put("running", BleLink.isRunning()).put("status", BleLink.statusText()))
            .put("threads", threads)
            .put("calls", calls)
            .put("contacts", contactsJson)
            .put("time", clock(now))
            .put("serverTime", iso(now))
        if (activeCallJson != null) state.put("activeCall", activeCallJson)
        return state.toString()
    }

    /** The call in progress on the phone's SIM, so the web phone rings and closes its overlay. */
    private fun activeCall(): JSONObject? {
        val app = appContext ?: return null
        val callId = Prefs.activeCallId(app) ?: return null
        val direction = Prefs.activeCallDirection(app)
        val answered = Prefs.activeCallAnswered(app)
        val started = Prefs.activeCallStartedAt(app)
        val startedMs = runCatching {
            val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
            format.timeZone = TimeZone.getTimeZone("UTC")
            format.parse(started)?.time ?: 0L
        }.getOrDefault(0L)
        if (startedMs > 0L && System.currentTimeMillis() - startedMs > 5 * 60_000L) return null
        return JSONObject()
            .put("callId", callId)
            .put("phone", Prefs.activeCallNumber(app))
            .put("direction", direction)
            .put("answered", answered)
            .put("ringing", direction == "incoming" && !answered)
    }

    @Volatile private var appContext: Context? = null
}
