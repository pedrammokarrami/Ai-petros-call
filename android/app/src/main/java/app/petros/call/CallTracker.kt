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

    private fun onRinging(ctx: Context, number: String?) {
        if (Prefs.activeCallId(ctx) != null) return
        val callId = "call-${UUID.randomUUID().toString().take(8)}"
        val phone = number?.trim().takeUnless { it.isNullOrEmpty() } ?: "Private"
        val startedAt = TimeUtil.isoNow()
        Prefs.beginActiveCall(ctx, callId, phone, startedAt)
        val payload = JSONObject()
            .put("callId", callId)
            .put("number", phone)
            .put("startedAt", startedAt)
        val envelope = JSONObject()
            .put("id", "evt_${UUID.randomUUID().toString().take(8)}")
            .put("event", "call:incoming")
            .put("deviceId", Prefs.deviceId(ctx))
            .put("payload", payload)
        Prefs.addEvent(ctx, "Incoming call · $phone", envelope.toString())
        ListenerService.kick(ctx)
    }

    private fun onOffhook(ctx: Context) {
        if (Prefs.activeCallId(ctx) == null) return
        if (!Prefs.activeCallAnswered(ctx)) {
            Prefs.markActiveCallAnswered(ctx, System.currentTimeMillis())
        }
    }

    private fun onIdle(ctx: Context) {
        val callId = Prefs.activeCallId(ctx) ?: return
        val phone = Prefs.activeCallNumber(ctx)
        val startedAt = Prefs.activeCallStartedAt(ctx)
        val answered = Prefs.activeCallAnswered(ctx)
        val offhookAt = Prefs.activeCallOffhookAt(ctx)
        val now = System.currentTimeMillis()
        val durationSec = if (answered && offhookAt > 0L) ((now - offhookAt) / 1000L).toInt() else 0
        val endedAt = TimeUtil.iso(now)

        val payload = JSONObject()
            .put("callId", callId)
            .put("number", phone)
            .put("startedAt", startedAt)
            .put("endedAt", endedAt)
            .put("answered", answered)
            .put("durationSec", durationSec)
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
