package app.petros.call

import android.content.Context
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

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

    /** Returns the HTTP status code, or -1 when the request could not be made. */
    fun sendSigned(ctx: Context, body: String): Int {
        val target = inboxUrl(Prefs.serverUrl(ctx))
        if (target.isEmpty()) return -1
        val timestamp = (System.currentTimeMillis() / 1000).toString()
        val secret = Prefs.deviceSecret(ctx)
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(target).openConnection() as HttpURLConnection).apply {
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
            connection.responseCode
        } catch (_: Exception) {
            -1
        } finally {
            connection?.disconnect()
        }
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
            .put("platform", "android")
            .toString()
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL("$root/api/pair/register").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 8000
                readTimeout = 10000
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
            connection.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
            connection.responseCode in 200..299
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
