package app.petros.call

import android.content.Context
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** One outbound action queued by the paired web app. */
data class Command(
    val id: String,
    val kind: String,
    val phone: String,
    val text: String,
    val callId: String,
    val sim: String = "",
    val e2e: Boolean = false,
    val code: String = "",
    val port: Int = 0,
    val host: String = "",
)

/** Posts queued events to the Petros Call server with the official webhook signature. */
object Uploader {
    private fun base(raw: String): String = raw.trim().trimEnd('/')

    fun inboxUrl(raw: String): String {
        val root = base(raw)
        return if (root.isEmpty()) "" else "$root/api/inbox"
    }

    fun healthUrl(raw: String): String {
        val root = base(raw)
        return if (root.isEmpty()) "" else "$root/api/health"
    }

    /**
     * Hex HMAC-SHA256 over rawBody + timestamp, keyed with the 6-digit pair code
     * (the server checks the same scheme as smsgateway.VerifyWebhookSignature).
     */
    fun sign(secret: String, body: String, timestamp: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        mac.update(body.toByteArray(Charsets.UTF_8))
        mac.update(timestamp.toByteArray(Charsets.UTF_8))
        return mac.doFinal().joinToString("") { byte ->
            (byte.toInt() and 0xFF).toString(16).padStart(2, '0')
        }
    }

    /** Posts a signed JSON body; returns the HTTP status code (-1 when unreachable) and the response body. */
    private fun signedPost(ctx: Context, path: String, body: String): Pair<Int, String> {
        val root = base(Prefs.serverUrl(ctx))
        if (root.isEmpty()) return Pair(-1, "")
        val timestamp = (System.currentTimeMillis() / 1000).toString()
        val secret = Prefs.deviceSecret(ctx)
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL("$root$path").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 8000
                readTimeout = 15000
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("X-Timestamp", timestamp)
                setRequestProperty("X-Signature", sign(secret, body, timestamp))
                setRequestProperty("x-petros-secret", secret)
            }
            connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() } ?: ""
            Pair(code, text)
        } catch (_: Exception) {
            Pair(-1, "")
        } finally {
            connection?.disconnect()
        }
    }

    /** Returns the HTTP status code, or -1 when the request could not be made. */
    fun sendSigned(ctx: Context, body: String): Int = signedPost(ctx, "/api/inbox", body).first

    /** Fetches the SMS/call commands the web app queued for this phone. */
    fun fetchCommands(ctx: Context): List<Command>? {
        val payload = JSONObject().put("deviceId", Prefs.deviceId(ctx)).toString()
        val (code, response) = signedPost(ctx, "/api/commands/poll", payload)
        if (code !in 200..299) return null
        return try {
            val json = JSONObject(response)
            // The server hands over the paired web client's E2E public key; once it
            // changes the history is uploaded again so SMS bodies are sealed too.
            val peerKey = json.optString("peerKey")
            if (peerKey.isNotEmpty() && peerKey != Prefs.e2ePeer(ctx)) {
                E2e.setPeer(ctx, peerKey)
                Prefs.setLastHistorySync(ctx, 0L)
            }
            val commands = json.optJSONArray("commands") ?: return emptyList()
            (0 until commands.length()).map { index ->
                val item = commands.getJSONObject(index)
                Command(
                    id = item.optString("id"),
                    kind = item.optString("kind"),
                    phone = item.optString("phone"),
                    text = item.optString("text"),
                    callId = item.optString("callId"),
                    sim = item.optString("sim"),
                    e2e = item.optBoolean("e2e", false),
                    code = item.optString("code"),
                    port = item.optInt("port", 0),
                    host = item.optString("host"),
                )
            }
        } catch (_: Exception) {
            null
        }
    }

    /** Reports the outcome of a command so the web app can mark the message sent or failed. */
    fun ackCommand(ctx: Context, id: String, ok: Boolean, error: String? = null) {
        val payload = JSONObject()
            .put("deviceId", Prefs.deviceId(ctx))
            .put("id", id)
            .put("ok", ok)
        if (!ok && !error.isNullOrBlank()) payload.put("error", error.take(180))
        val (code, _) = signedPost(ctx, "/api/commands/ack", payload.toString())
        if (code !in 200..299) {
            Prefs.setLastResult(ctx, "Command $id was not acknowledged (HTTP $code)")
        }
    }

    /** Reports that the carrier confirmed delivery of an SMS the phone sent. */
    fun ackDelivered(ctx: Context, id: String) {
        val payload = JSONObject()
            .put("deviceId", Prefs.deviceId(ctx))
            .put("id", id)
            .put("ok", true)
            .put("delivered", true)
        signedPost(ctx, "/api/commands/ack", payload.toString())
    }

    /** Builds and signs one inbox event and sends it right away. */
    fun sendEvent(ctx: Context, event: String, payload: JSONObject): Int {
        val body = JSONObject()
            .put("id", "evt_" + java.util.UUID.randomUUID().toString().take(8))
            .put("event", event)
            .put("deviceId", Prefs.deviceId(ctx))
            .put("payload", payload)
            .toString()
        return sendSigned(ctx, body)
    }

    /**
     * Tells the server about this phone (id + secret) so that the rotating 6-digit code
     * can be checked when the user types it in the web app.
     */
    fun register(ctx: Context): Boolean {
        val root = base(Prefs.serverUrl(ctx))
        if (root.isEmpty()) return false
        val payload = JSONObject()
            .put("deviceId", Prefs.deviceId(ctx))
            .put("secret", Prefs.deviceSecret(ctx))
            .put("name", Prefs.deviceName(ctx))
            .put("hardwareId", Prefs.hardwareId(ctx))
            .put("platform", "android")
            .put("model", android.os.Build.MODEL.orEmpty())
            .put("e2eKey", E2e.publicKey(ctx))
        val sims = Sims.json(ctx)
        if (sims.length() > 0) payload.put("sims", sims)
        val urls = LocalServer.localUrls()
        if (urls.isNotEmpty()) {
            val array = org.json.JSONArray()
            for (url in urls) array.put(url)
            payload.put("localUrls", array)
        }
        val btUrls = LocalServer.bluetoothUrls()
        if (btUrls.isNotEmpty()) {
            val array = org.json.JSONArray()
            for (url in btUrls) array.put(url)
            payload.put("bluetoothUrls", array)
        }
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL("$root/api/pair/register").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 8000
                readTimeout = 10000
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
            connection.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            val code = connection.responseCode
            val text = if (code in 200..299) {
                connection.inputStream.bufferedReader().use { it.readText() }
            } else ""
            if (code in 200..299) {
                runCatching {
                    val peerKey = JSONObject(text).optString("peerKey")
                    if (peerKey.isNotEmpty() && peerKey != Prefs.e2ePeer(ctx)) {
                        E2e.setPeer(ctx, peerKey)
                        Prefs.setLastHistorySync(ctx, 0L)
                    }
                }
            }
            code in 200..299
        } catch (_: Exception) {
            false
        } finally {
            connection?.disconnect()
        }
    }

    /** Uploads every pending event; successful ones stay in the list as history. */
    fun flush(ctx: Context) {
        val pending = Prefs.pending(ctx)
        if (pending.isEmpty()) return
        for (event in pending) {
            val code = sendSigned(ctx, event.body)
            if (code in 200..299) {
                Prefs.updateEvent(ctx, event.id, "sent", event.attempts + 1)
                Prefs.setLastResult(ctx, "Sent ${event.label}")
            } else {
                val attempts = event.attempts + 1
                val status = if (code == 400 || code == 401) "failed" else "pending"
                Prefs.updateEvent(ctx, event.id, status, attempts)
                Prefs.setLastResult(
                    ctx,
                    if (code == -1) "Server unreachable (attempt $attempts)"
                    else "Server answered HTTP $code (attempt $attempts)"
                )
                if (code == -1) break // network is down; retry the rest next round
            }
        }
    }

    /** GET /api/health, used by the Test button. */
    fun checkHealth(rawUrl: String): String {
        val target = healthUrl(rawUrl)
        if (target.isEmpty()) return "Enter a server address first"
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(target).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8000
                readTimeout = 10000
            }
            val code = connection.responseCode
            if (code in 200..299) {
                val body = connection.inputStream.bufferedReader().use { it.readText() }
                "OK · $body"
            } else {
                "HTTP $code"
            }
        } catch (e: Exception) {
            "Unreachable: ${e.message ?: "network error"}"
        } finally {
            connection?.disconnect()
        }
    }
}
