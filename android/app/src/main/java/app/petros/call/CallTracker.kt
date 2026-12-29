package app.petros.call

import android.content.Context
import org.json.JSONObject
import java.util.UUID

/** Turns incoming phone-state changes into call events for the server. */
object CallTracker {
    private const val STATE_RINGING = "RINGING"
    private const val STATE_OFFHOOK = "OFFHOOK"
    private const val STATE_IDLE = "IDLE"

    @Synchronized
    fun onState(ctx: Context, state: String?, number: String?) {
        when (state) {
            STATE_RINGING -> onRinging(ctx, number)
            STATE_OFFHOOK -> onOffhook(ctx)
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

    private fun onRinging(ctx: Context, number: String?) {
        if (Prefs.activeCallId(ctx) != null) return
        val callId = "call-${UUID.randomUUID().toString().take(8)}"
        val phone = number?.trim().takeUnless { it.isNullOrEmpty() } ?: "Private"
        val startedAt = TimeUtil.isoNow()
        Prefs.beginActiveCall(ctx, callId, phone, startedAt, "incoming")
        val payload = JSONObject()
            .put("callId", callId)
            .put("startedAt", startedAt)
            .put("direction", "incoming")
        putNumber(ctx, payload, phone)
        val envelope = JSONObject()
            .put("id", "evt_${UUID.randomUUID().toString().take(8)}")
            .put("event", "call:incoming")
            .put("deviceId", Prefs.deviceId(ctx))
            .put("payload", payload)
        Prefs.addEvent(ctx, "Incoming call · $phone", envelope.toString())
        ListenerService.kick(ctx)
    }

    /** Marks a call this phone is about to place from a web command, so it is stored as outgoing. */
    @Synchronized
    fun beginOutgoing(ctx: Context, callId: String, number: String) {
        if (Prefs.activeCallId(ctx) != null) return
        val phone = number.trim().ifEmpty { "Unknown" }
        val startedAt = TimeUtil.isoNow()
        Prefs.beginActiveCall(ctx, callId, phone, startedAt, "outgoing")
        val payload = JSONObject()
            .put("callId", callId)
            .put("startedAt", startedAt)
            .put("direction", "outgoing")
        putNumber(ctx, payload, phone)
        val envelope = JSONObject()
            .put("id", "evt_${UUID.randomUUID().toString().take(8)}")
            .put("event", "call:outgoing")
            .put("deviceId", Prefs.deviceId(ctx))
            .put("payload", payload)
        Prefs.addEvent(ctx, "Outgoing call · $phone", envelope.toString())
        ListenerService.kick(ctx)
    }

    private fun onOffhook(ctx: Context) {
        val callId = Prefs.activeCallId(ctx) ?: return
        if (!Prefs.activeCallAnswered(ctx)) {
            Prefs.markActiveCallAnswered(ctx, System.currentTimeMillis())
        }
        // The call is connected: bridge its audio to the paired web app. The built-in
        // shell helper captures the real SIM call audio when it is enabled; otherwise
        // the app uses its own microphone and speaker bridge.
        if (Prefs.helperEnabled(ctx) && Helper.hasPermission(ctx)) {
            Helper.ensure(ctx)
        } else {
            AudioBridge.start(ctx, callId)
        }
    }

    private fun onIdle(ctx: Context) {
        val callId = Prefs.activeCallId(ctx) ?: return
        AudioBridge.stop(ctx)
        Helper.stopBridge()
        val phone = Prefs.activeCallNumber(ctx)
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
        val envelope = JSONObject()
            .put("id", "evt_${UUID.randomUUID().toString().take(8)}")
            .put("event", "call:ended")
            .put("deviceId", Prefs.deviceId(ctx))
            .put("payload", payload)
        val label = if (answered) "Call ended · $phone (${durationSec}s)" else "Missed call · $phone"
        Prefs.addEvent(ctx, label, envelope.toString())
        Prefs.clearActiveCall(ctx)
        ListenerService.kick(ctx)
    }
}
