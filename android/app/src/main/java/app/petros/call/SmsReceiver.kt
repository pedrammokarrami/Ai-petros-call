package app.petros.call

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import org.json.JSONObject
import java.util.UUID

/** Receives incoming SMS and queues them for the server. */
class SmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        if (messages.isEmpty()) return

        val grouped = messages.filterNotNull().groupBy { it.displayOriginatingAddress ?: it.originatingAddress ?: "unknown" }
        for ((sender, parts) in grouped) {
            val body = parts.joinToString("") { it.messageBody ?: "" }
            val timestamp = parts.firstOrNull()?.timestampMillis ?: System.currentTimeMillis()
            val messageId = "$timestamp-$sender-${body.hashCode()}"
            val sealed = E2e.sealText(context, body)
            val payload = JSONObject()
                .put("messageId", messageId)
                .put("sender", sender)
                .put("message", sealed ?: body)
                .put("receivedAt", TimeUtil.iso(timestamp))
            if (sealed != null) payload.put("e2e", true)
            val envelope = JSONObject()
                .put("id", "evt_${UUID.randomUUID().toString().take(8)}")
                .put("event", "sms:received")
                .put("deviceId", Prefs.deviceId(context))
                .put("payload", payload)
            Prefs.addEvent(context, "SMS · $sender", envelope.toString())
        }
        ListenerService.kick(context)
    }
}
