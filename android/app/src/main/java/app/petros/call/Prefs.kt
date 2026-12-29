package app.petros.call

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

data class EventRecord(
    val id: String,
    val label: String,
    val status: String,
    val attempts: Int,
    val at: Long,
    val body: String,
)

/** Small persistent store: settings, the outbox and the last call state. */
object Prefs {
    private const val NAME = "petros_call"
    private const val KEY_EVENTS = "events"
    private const val MAX_EVENTS = 120

    private fun sp(ctx: Context): SharedPreferences = ctx.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    fun serverUrl(ctx: Context): String =
        sp(ctx).getString("server_url", "https://aipetros.xyz/petros-call/") ?: ""

    fun setServerUrl(ctx: Context, value: String) {
        sp(ctx).edit().putString("server_url", value.trim()).apply()
    }

    fun signingKey(ctx: Context): String = sp(ctx).getString("signing_key", "") ?: ""

    fun setSigningKey(ctx: Context, value: String) {
        sp(ctx).edit().putString("signing_key", value.trim()).apply()
    }

    fun deviceId(ctx: Context): String {
        val existing = sp(ctx).getString("device_id", null)
        if (!existing.isNullOrEmpty()) return existing
        val created = "android-${UUID.randomUUID().toString().take(8)}"
        sp(ctx).edit().putString("device_id", created).apply()
        return created
    }

    /** Secret generated on this phone: it keys the webhook signature and the rotating code. */
    fun deviceSecret(ctx: Context): String {
        val existing = sp(ctx).getString("device_secret", null)
        if (!existing.isNullOrEmpty()) return existing
        val bytes = ByteArray(16)
        java.security.SecureRandom().nextBytes(bytes)
        val created = bytes.joinToString("") { byte ->
            (byte.toInt() and 0xFF).toString(16).padStart(2, '0')
        }
        sp(ctx).edit().putString("device_secret", created).apply()
        return created
    }

    /** Stable across reinstalls (same signing key): lets the server keep this phone's pairing. */
    fun hardwareId(ctx: Context): String {
        val existing = sp(ctx).getString("hardware_id", null)
        if (!existing.isNullOrEmpty()) return existing
        val androidId = try {
            android.provider.Settings.Secure.getString(
                ctx.contentResolver,
                android.provider.Settings.Secure.ANDROID_ID,
            )
        } catch (_: Exception) {
            null
        }
        val created = if (!androidId.isNullOrEmpty()) "hw-$androidId"
        else "hw-${UUID.randomUUID().toString().take(16)}"
        sp(ctx).edit().putString("hardware_id", created).apply()
        return created
    }

    fun hardwareSent(ctx: Context): Boolean = sp(ctx).getBoolean("hardware_sent", false)

    fun setHardwareSent(ctx: Context, value: Boolean) {
        sp(ctx).edit().putBoolean("hardware_sent", value).apply()
    }

    fun deviceName(ctx: Context): String =
        sp(ctx).getString("device_name", null) ?: "Android phone (${android.os.Build.MODEL ?: "device"})"

    fun registered(ctx: Context): Boolean = sp(ctx).getBoolean("registered", false)

    fun setRegistered(ctx: Context, value: Boolean) {
        sp(ctx).edit().putBoolean("registered", value).apply()
    }

    fun lastHistorySync(ctx: Context): Long = sp(ctx).getLong("history_sync_at", 0L)

    fun setLastHistorySync(ctx: Context, value: Long) {
        sp(ctx).edit().putLong("history_sync_at", value).apply()
    }

    fun enabled(ctx: Context): Boolean = sp(ctx).getBoolean("enabled", false)

    fun setEnabled(ctx: Context, value: Boolean) {
        sp(ctx).edit().putBoolean("enabled", value).apply()
    }

    fun isListening(ctx: Context): Boolean = sp(ctx).getBoolean("listening", false)

    fun setListening(ctx: Context, value: Boolean) {
        sp(ctx).edit().putBoolean("listening", value).apply()
    }

    fun lastResult(ctx: Context): String = sp(ctx).getString("last_result", "") ?: ""

    fun setLastResult(ctx: Context, value: String) {
        sp(ctx).edit().putString("last_result", value).apply()
    }

    // ---- call audio self-test ------------------------------------------------

    fun lastAudioResult(ctx: Context): String = sp(ctx).getString("audio_check_result", "") ?: ""

    fun lastAudioRms(ctx: Context): Int = sp(ctx).getInt("audio_check_rms", 0)

    fun lastAudioCheckedAt(ctx: Context): Long = sp(ctx).getLong("audio_check_at", 0L)

    fun setLastAudioResult(ctx: Context, result: String, rms: Double) {
        sp(ctx).edit()
            .putString("audio_check_result", result)
            .putInt("audio_check_rms", Math.round(rms).toInt())
            .putLong("audio_check_at", System.currentTimeMillis())
            .apply()
    }

    // ---- end-to-end encryption ------------------------------------------------

    fun e2ePrivate(ctx: Context): String = sp(ctx).getString("e2e_private", "") ?: ""

    fun e2ePublic(ctx: Context): String = sp(ctx).getString("e2e_public", "") ?: ""

    fun setE2eIdentity(ctx: Context, privateKey: String, publicKey: String) {
        sp(ctx).edit().putString("e2e_private", privateKey).putString("e2e_public", publicKey).apply()
    }

    fun e2ePeer(ctx: Context): String = sp(ctx).getString("e2e_peer", "") ?: ""

    fun setE2ePeer(ctx: Context, peerKey: String) {
        sp(ctx).edit().putString("e2e_peer", peerKey).apply()
    }

    // ---- privileged call-audio helper (built-in ADB, no separate app) ---------

    fun adbPaired(ctx: Context): Boolean = sp(ctx).getBoolean("adb_paired", false)

    fun setAdbPaired(ctx: Context, value: Boolean) {
        sp(ctx).edit().putBoolean("adb_paired", value).apply()
    }

    fun adbHost(ctx: Context): String = sp(ctx).getString("adb_host", "") ?: ""

    fun setAdbHost(ctx: Context, value: String) {
        sp(ctx).edit().putString("adb_host", value.trim()).apply()
    }

    fun adbPort(ctx: Context): Int = sp(ctx).getInt("adb_port", 0)

    fun setAdbPort(ctx: Context, value: Int) {
        sp(ctx).edit().putInt("adb_port", value).apply()
    }

    fun helperEnabled(ctx: Context): Boolean = sp(ctx).getBoolean("helper_enabled", false)

    fun setHelperEnabled(ctx: Context, value: Boolean) {
        sp(ctx).edit().putBoolean("helper_enabled", value).apply()
    }

    fun helperStatus(ctx: Context): String = sp(ctx).getString("helper_status", "") ?: ""

    fun setHelperStatus(ctx: Context, value: String) {
        sp(ctx).edit().putString("helper_status", value).apply()
    }

    fun quickPairPending(ctx: Context): Boolean = sp(ctx).getBoolean("quick_pair_pending", false)

    fun setQuickPairPending(ctx: Context, value: Boolean) {
        sp(ctx).edit().putBoolean("quick_pair_pending", value).apply()
    }

    // ---- Bluetooth LE direct link ---------------------------------------------

    fun bleEnabled(ctx: Context): Boolean = sp(ctx).getBoolean("ble_enabled", false)

    fun setBleEnabled(ctx: Context, value: Boolean) {
        sp(ctx).edit().putBoolean("ble_enabled", value).apply()
    }

    // ---- outbox -------------------------------------------------------------

    fun events(ctx: Context): List<EventRecord> {
        val raw = sp(ctx).getString(KEY_EVENTS, "[]") ?: "[]"
        val out = mutableListOf<EventRecord>()
        try {
            val array = JSONArray(raw)
            for (i in 0 until array.length()) {
                val item = array.getJSONObject(i)
                out.add(
                    EventRecord(
                        id = item.optString("id"),
                        label = item.optString("label"),
                        status = item.optString("status", "pending"),
                        attempts = item.optInt("attempts", 0),
                        at = item.optLong("at", 0L),
                        body = item.optString("body", ""),
                    )
                )
            }
        } catch (_: Exception) {
            // Corrupt store: start clean rather than crash the listener.
        }
        return out.sortedByDescending { it.at }
    }

    private fun saveEvents(ctx: Context, events: List<EventRecord>) {
        val array = JSONArray()
        for (event in events.take(MAX_EVENTS)) {
            array.put(
                JSONObject()
                    .put("id", event.id)
                    .put("label", event.label)
                    .put("status", event.status)
                    .put("attempts", event.attempts)
                    .put("at", event.at)
                    .put("body", event.body)
            )
        }
        sp(ctx).edit().putString(KEY_EVENTS, array.toString()).apply()
    }

    fun addEvent(ctx: Context, label: String, body: String) {
        val event = EventRecord(
            id = UUID.randomUUID().toString(),
            label = label,
            status = "pending",
            attempts = 0,
            at = System.currentTimeMillis(),
            body = body,
        )
        saveEvents(ctx, listOf(event) + events(ctx))
    }

    fun updateEvent(ctx: Context, id: String, status: String, attempts: Int) {
        val updated = events(ctx).map { event ->
            if (event.id == id) event.copy(status = status, attempts = attempts) else event
        }
        saveEvents(ctx, updated)
    }

    fun pending(ctx: Context): List<EventRecord> = events(ctx).filter { it.status == "pending" }.reversed()

    // ---- active incoming call ----------------------------------------------

    fun activeCallId(ctx: Context): String? = sp(ctx).getString("active_call_id", null)

    fun activeCallNumber(ctx: Context): String = sp(ctx).getString("active_call_number", "") ?: ""

    fun activeCallStartedAt(ctx: Context): String = sp(ctx).getString("active_call_started", "") ?: ""

    fun activeCallOffhookAt(ctx: Context): Long = sp(ctx).getLong("active_call_offhook", 0L)

    fun activeCallAnswered(ctx: Context): Boolean = sp(ctx).getBoolean("active_call_answered", false)

    fun activeCallDirection(ctx: Context): String =
        sp(ctx).getString("active_call_direction", "incoming") ?: "incoming"

    fun beginActiveCall(
        ctx: Context,
        callId: String,
        number: String,
        startedAt: String,
        direction: String = "incoming",
    ) {
        sp(ctx).edit()
            .putString("active_call_id", callId)
            .putString("active_call_number", number)
            .putString("active_call_started", startedAt)
            .putString("active_call_direction", direction)
            .putLong("active_call_offhook", 0L)
            .putBoolean("active_call_answered", false)
            .apply()
    }

    fun markActiveCallAnswered(ctx: Context, offhookAt: Long) {
        sp(ctx).edit()
            .putBoolean("active_call_answered", true)
            .putLong("active_call_offhook", offhookAt)
            .apply()
    }

    fun clearActiveCall(ctx: Context) {
        sp(ctx).edit()
            .remove("active_call_id")
            .remove("active_call_direction")
            .putString("active_call_number", "")
            .putString("active_call_started", "")
            .putLong("active_call_offhook", 0L)
            .putBoolean("active_call_answered", false)
            .apply()
    }
}
