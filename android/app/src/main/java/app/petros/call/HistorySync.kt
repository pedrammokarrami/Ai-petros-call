package app.petros.call

import android.content.Context
import android.provider.CallLog
import android.provider.Telephony
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/**
 * Uploads the phone's existing SMS conversations and call log to the server once it is
 * paired, so the web app shows the whole history and not only new events.
 * Safe to run repeatedly: the server drops messages and calls it already has.
 */
object HistorySync {
    private const val MAX_SMS = 2000
    private const val MAX_CALLS = 1000
    private const val SMS_BATCH = 300
    private const val CALL_BATCH = 200

    fun needsSync(ctx: Context): Boolean {
        val last = Prefs.lastHistorySync(ctx)
        return last == 0L || System.currentTimeMillis() - last > 10 * 60 * 1000L
    }

    fun sync(ctx: Context): Boolean {
        val smsOk = runCatching { syncSms(ctx) }.getOrDefault(false)
        val callsOk = runCatching { syncCalls(ctx) }.getOrDefault(false)
        if (smsOk && callsOk) {
            Prefs.setLastHistorySync(ctx, System.currentTimeMillis())
            Prefs.setLastResult(ctx, "History synced")
            return true
        }
        Prefs.setLastResult(ctx, "History sync will retry")
        return false
    }

    private fun envelope(ctx: Context, event: String, payload: JSONObject): String =
        JSONObject()
            .put("id", "evt_${UUID.randomUUID().toString().take(8)}")
            .put("event", event)
            .put("deviceId", Prefs.deviceId(ctx))
            .put("payload", payload)
            .toString()

    private fun syncSms(ctx: Context): Boolean {
        val projection = arrayOf(
            Telephony.Sms._ID,
            Telephony.Sms.ADDRESS,
            Telephony.Sms.BODY,
            Telephony.Sms.DATE,
            Telephony.Sms.TYPE,
        )
        val rows = mutableListOf<JSONObject>()
        ctx.contentResolver.query(
            Telephony.Sms.CONTENT_URI,
            projection,
            null,
            null,
            "${Telephony.Sms.DATE} ASC",
        )?.use { cursor ->
            val addressIndex = cursor.getColumnIndexOrThrow(Telephony.Sms.ADDRESS)
            val bodyIndex = cursor.getColumnIndexOrThrow(Telephony.Sms.BODY)
            val dateIndex = cursor.getColumnIndexOrThrow(Telephony.Sms.DATE)
            val typeIndex = cursor.getColumnIndexOrThrow(Telephony.Sms.TYPE)
            while (cursor.moveToNext()) {
                val address = cursor.getString(addressIndex)?.trim().orEmpty()
                val body = cursor.getString(bodyIndex).orEmpty()
                if (address.isEmpty() || body.isEmpty()) continue
                val direction = when (cursor.getInt(typeIndex)) {
                    Telephony.Sms.MESSAGE_TYPE_INBOX -> "in"
                    Telephony.Sms.MESSAGE_TYPE_SENT -> "out"
                    else -> continue
                }
                val date = cursor.getLong(dateIndex)
                // Same id the live receiver builds, so a message delivered live is not stored twice.
                val messageId = "$date-$address-${body.hashCode()}"
                rows.add(
                    JSONObject()
                        .put("id", messageId)
                        .put("sender", address)
                        .put("message", body)
                        .put("at", date)
                        .put("direction", direction)
                )
                if (rows.size > MAX_SMS) rows.removeAt(0)
            }
        }
        if (rows.isEmpty()) return true
        var index = 0
        while (index < rows.size) {
            val chunk = rows.subList(index, minOf(index + SMS_BATCH, rows.size))
            val body = envelope(ctx, "sms:import", JSONObject().put("messages", JSONArray(chunk)))
            val code = Uploader.sendSigned(ctx, body)
            if (code !in 200..299) return false
            index += SMS_BATCH
        }
        return true
    }

    private fun syncCalls(ctx: Context): Boolean {
        val projection = arrayOf(
            CallLog.Calls._ID,
            CallLog.Calls.NUMBER,
            CallLog.Calls.TYPE,
            CallLog.Calls.DATE,
            CallLog.Calls.DURATION,
            CallLog.Calls.CACHED_NAME,
        )
        val rows = mutableListOf<JSONObject>()
        ctx.contentResolver.query(
            CallLog.Calls.CONTENT_URI,
            projection,
            null,
            null,
            "${CallLog.Calls.DATE} ASC",
        )?.use { cursor ->
            val idIndex = cursor.getColumnIndexOrThrow(CallLog.Calls._ID)
            val numberIndex = cursor.getColumnIndexOrThrow(CallLog.Calls.NUMBER)
            val typeIndex = cursor.getColumnIndexOrThrow(CallLog.Calls.TYPE)
            val dateIndex = cursor.getColumnIndexOrThrow(CallLog.Calls.DATE)
            val durationIndex = cursor.getColumnIndexOrThrow(CallLog.Calls.DURATION)
            val nameIndex = cursor.getColumnIndexOrThrow(CallLog.Calls.CACHED_NAME)
            while (cursor.moveToNext()) {
                val number = cursor.getString(numberIndex)?.trim().orEmpty()
                if (number.isEmpty()) continue
                val direction = when (cursor.getInt(typeIndex)) {
                    CallLog.Calls.INCOMING_TYPE -> "incoming"
                    CallLog.Calls.OUTGOING_TYPE -> "outgoing"
                    CallLog.Calls.MISSED_TYPE -> "missed"
                    else -> continue
                }
                val entry = JSONObject()
                    .put("id", cursor.getLong(idIndex))
                    .put("number", number)
                    .put("direction", direction)
                    .put("at", cursor.getLong(dateIndex))
                    .put("durationSec", cursor.getLong(durationIndex))
                cursor.getString(nameIndex)?.takeIf { it.isNotBlank() }?.let { entry.put("name", it) }
                rows.add(entry)
                if (rows.size > MAX_CALLS) rows.removeAt(0)
            }
        }
        if (rows.isEmpty()) return true
        var index = 0
        while (index < rows.size) {
            val chunk = rows.subList(index, minOf(index + CALL_BATCH, rows.size))
            val body = envelope(ctx, "call:import", JSONObject().put("calls", JSONArray(chunk)))
            val code = Uploader.sendSigned(ctx, body)
            if (code !in 200..299) return false
            index += CALL_BATCH
        }
        return true
    }
}
