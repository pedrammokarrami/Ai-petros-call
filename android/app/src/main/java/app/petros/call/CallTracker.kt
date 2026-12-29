package app.petros.call

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.CallLog
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

/** Turns incoming phone-state changes into call events for the server. */
object CallTracker {
    private const val STATE_RINGING = "RINGING"
    private const val STATE_OFFHOOK = "OFFHOOK"
    private const val STATE_IDLE = "IDLE"
    private const val STALE_CALL_MS = 15 * 60_000L

    @Synchronized
    fun onState(ctx: Context, state: String?, number: String?) {
        when (state) {
            STATE_RINGING -> onRinging(ctx, number)
            STATE_OFFHOOK -> onOffhook(ctx, number)
            STATE_IDLE -> onIdle(ctx)
        }
    }

    /** Seals the phone number when the web client has shared its E2E public key. */
    private fun putNumber(ctx: Context, payload: JSONObject, phone: String) {
        val sealed = E2e.sealText(ctx, phone)
        if (sealed != null) {
            payload.put("number", sealed)
            payload.put("e2e", true)
        } else {
            payload.put("number", phone)
        }
    }

    private fun enqueue(ctx: Context, event: String, payload: JSONObject, label: String) {
        val envelope = JSONObject()
            .put("id", "evt_${UUID.randomUUID().toString().take(8)}")
            .put("event", event)
            .put("deviceId", Prefs.deviceId(ctx))
            .put("payload", payload)
        Prefs.addEvent(ctx, label, envelope.toString())
        ListenerService.kick(ctx)
    }

    private fun cleanNumber(raw: String?): String? {
        val value = raw?.trim().orEmpty()
        if (value.isEmpty() || value == "-1" || value.equals("null", true)) return null
        return value
    }

    /** A call left behind by a killed process or a missed IDLE must not swallow the next one. */
    private fun clearIfStale(ctx: Context) {
        val callId = Prefs.activeCallId(ctx) ?: return
        val started = parseIso(Prefs.activeCallStartedAt(ctx))
        if (started > 0L && System.currentTimeMillis() - started > STALE_CALL_MS) {
            Prefs.clearActiveCall(ctx)
            return
        }
        if (started <= 0L && callId.isNotEmpty()) {
            // No valid timestamp: remember when this record was first seen and expire it later.
            Prefs.beginActiveCall(
                ctx,
                callId,
                Prefs.activeCallNumber(ctx),
                TimeUtil.isoNow(),
                Prefs.activeCallDirection(ctx),
            )
        }
    }

    private fun parseIso(value: String): Long {
        if (value.isBlank()) return 0L
        return runCatching {
            val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
            format.timeZone = TimeZone.getTimeZone("UTC")
            format.parse(value)?.time ?: 0L
        }.getOrDefault(0L)
    }

    /** Latest call-log number when the broadcast did not carry one (outgoing dials, some ROMs). */
    private fun recentCallNumber(ctx: Context, maxAgeMs: Long = 120_000L): String? {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CALL_LOG) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return null
        }
        return runCatching {
            val projection = arrayOf(CallLog.Calls.NUMBER, CallLog.Calls.DATE)
            ctx.contentResolver.query(
                CallLog.Calls.CONTENT_URI,
                projection,
                null,
                null,
                "${CallLog.Calls.DATE} DESC",
            )?.use { cursor ->
                val numberIndex = cursor.getColumnIndexOrThrow(CallLog.Calls.NUMBER)
                val dateIndex = cursor.getColumnIndexOrThrow(CallLog.Calls.DATE)
                var checked = 0
                while (cursor.moveToNext() && checked < 5) {
                    checked += 1
                    val date = cursor.getLong(dateIndex)
                    if (System.currentTimeMillis() - date > maxAgeMs) break
                    val number = cleanNumber(cursor.getString(numberIndex))
                    if (number != null) return@use number
                }
                null
            }
        }.getOrNull()
    }

    private fun onRinging(ctx: Context, number: String?) {
        clearIfStale(ctx)
        val rawNumber = cleanNumber(number)
        val existingId = Prefs.activeCallId(ctx)
        if (existingId != null) {
            // A TelephonyCallback fires without the number; the broadcast may carry it a moment later.
            if (
                rawNumber != null &&
                Prefs.activeCallNumber(ctx) == "Private" &&
                Prefs.activeCallDirection(ctx) == "incoming" &&
                !Prefs.activeCallAnswered(ctx)
            ) {
                val startedAt = Prefs.activeCallStartedAt(ctx).ifEmpty { TimeUtil.isoNow() }
                Prefs.beginActiveCall(ctx, existingId, rawNumber, startedAt, "incoming")
                val payload = JSONObject()
                    .put("callId", existingId)
                    .put("startedAt", startedAt)
                    .put("direction", "incoming")
                putNumber(ctx, payload, rawNumber)
                enqueue(ctx, "call:incoming", payload, "Incoming call · $rawNumber")
            }
            return
        }
        val callId = "call-${UUID.randomUUID().toString().take(8)}"
        val phone = rawNumber ?: "Private"
        val startedAt = TimeUtil.isoNow()
        Prefs.beginActiveCall(ctx, callId, phone, startedAt, "incoming")
        val payload = JSONObject()
            .put("callId", callId)
            .put("startedAt", startedAt)
            .put("direction", "incoming")
        putNumber(ctx, payload, phone)
        enqueue(ctx, "call:incoming", payload, "Incoming call · $phone")
    }

    /** Marks a call this phone is about to place from a web command, so it is stored as outgoing. */
    @Synchronized
    fun beginOutgoing(ctx: Context, callId: String, number: String) {
        clearIfStale(ctx)
        if (Prefs.activeCallId(ctx) != null) return
        val phone = number.trim().ifEmpty { "Unknown" }
        val startedAt = TimeUtil.isoNow()
        Prefs.beginActiveCall(ctx, callId, phone, startedAt, "outgoing")
        val payload = JSONObject()
            .put("callId", callId)
            .put("startedAt", startedAt)
            .put("direction", "outgoing")
        putNumber(ctx, payload, phone)
        enqueue(ctx, "call:outgoing", payload, "Outgoing call · $phone")
    }

    private fun onOffhook(ctx: Context, number: String?) {
        clearIfStale(ctx)
        var callId = Prefs.activeCallId(ctx)
        if (callId == null) {
            // Outgoing call placed from the phone's own dialer: the phone goes OFFHOOK without
            // a preceding RINGING. Record it so the paired web app sees the call too.
            val rawNumber = cleanNumber(number) ?: recentCallNumber(ctx) ?: "Unknown"
            val now = TimeUtil.isoNow()
            callId = "call-${UUID.randomUUID().toString().take(8)}"
            Prefs.beginActiveCall(ctx, callId, rawNumber, now, "outgoing")
            val payload = JSONObject()
                .put("callId", callId)
                .put("startedAt", now)
                .put("direction", "outgoing")
            putNumber(ctx, payload, rawNumber)
            enqueue(ctx, "call:outgoing", payload, "Outgoing call · $rawNumber")
        }
        if (!Prefs.activeCallAnswered(ctx)) {
            Prefs.markActiveCallAnswered(ctx, System.currentTimeMillis())
            val phone = Prefs.activeCallNumber(ctx)
            val payload = JSONObject()
                .put("callId", callId)
                .put("startedAt", Prefs.activeCallStartedAt(ctx))
                .put("direction", Prefs.activeCallDirection(ctx))
                .put("answered", true)
            putNumber(ctx, payload, phone)
            enqueue(ctx, "call:answered", payload, "Call connected · $phone")
        }
        // The call is connected: bridge its audio to the paired web app. The built-in
        // shell helper captures the real SIM call audio when it is bound; until then
        // (or on phones without it) the app uses its microphone and speaker bridge.
        if (Prefs.helperEnabled(ctx) && Helper.hasPermission(ctx)) {
            Helper.ensure(ctx)
            AudioBridge.prepareCallAudioRoute(ctx)
            if (!Helper.isBound()) AudioBridge.start(ctx, callId)
        } else {
            AudioBridge.start(ctx, callId)
        }
    }

    private fun onIdle(ctx: Context) {
        val callId = Prefs.activeCallId(ctx) ?: return
        AudioBridge.stop(ctx)
        AudioBridge.restoreCallAudioRoute()
        Helper.stopBridge()
        val storedPhone = Prefs.activeCallNumber(ctx)
        val phone = if (storedPhone == "Unknown" || storedPhone == "Private") {
            recentCallNumber(ctx, 10 * 60_000L) ?: storedPhone
        } else {
            storedPhone
        }
        val startedAt = Prefs.activeCallStartedAt(ctx)
        val answered = Prefs.activeCallAnswered(ctx)
        val offhookAt = Prefs.activeCallOffhookAt(ctx)
        val now = System.currentTimeMillis()
        val durationSec = if (answered && offhookAt > 0L) ((now - offhookAt) / 1000L).toInt() else 0
        val endedAt = TimeUtil.iso(now)

        val payload = JSONObject()
            .put("callId", callId)
            .put("startedAt", startedAt)
            .put("endedAt", endedAt)
            .put("answered", answered)
            .put("durationSec", durationSec)
            .put("direction", Prefs.activeCallDirection(ctx))
        putNumber(ctx, payload, phone)
        val label = if (answered) "Call ended · $phone (${durationSec}s)" else "Missed call · $phone"
        enqueue(ctx, "call:ended", payload, label)
        Prefs.clearActiveCall(ctx)
    }
}
