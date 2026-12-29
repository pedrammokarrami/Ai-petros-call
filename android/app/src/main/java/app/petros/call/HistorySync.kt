package app.petros.call

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.CallLog
import android.provider.ContactsContract
import android.provider.Telephony
import androidx.core.content.ContextCompat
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
    private const val MAX_CONTACTS = 4000
    private const val SMS_BATCH = 300
    private const val CALL_BATCH = 200

    fun needsSync(ctx: Context): Boolean {
        val last = Prefs.lastHistorySync(ctx)
        return last == 0L || System.currentTimeMillis() - last > 10 * 60 * 1000L
    }

    fun sync(ctx: Context): Boolean {
        val callsOk = runCatching { syncCalls(ctx) }.getOrDefault(false)
        val contactsOk = if (
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CONTACTS) ==
            PackageManager.PERMISSION_GRANTED
        ) {
            runCatching { syncContacts(ctx) }.getOrDefault(false)
        } else {
            true
        }
        val baseOk = callsOk && contactsOk
        // SMS bodies are only uploaded once the web client's E2E key is known, so the
        // relay never stores readable message bodies for a paired device.
        val keyReady = E2e.hasPeer(ctx)
        val smsOk = if (keyReady) runCatching { syncSms(ctx) }.getOrDefault(false) else false
        if (baseOk && (smsOk || !keyReady)) {
            Prefs.setLastHistorySync(ctx, System.currentTimeMillis())
            Prefs.setLastResult(
                ctx,
                if (keyReady) "History synced" else "History synced (SMS waits for the web app key)",
            )
            return true
        }
        Prefs.setLastResult(ctx, "History sync will retry")
        return false
    }

    /** Uploads the phone's address book so the web app shows real contacts. */
    private fun syncContacts(ctx: Context): Boolean {
        val projection = arrayOf(
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
            ContactsContract.CommonDataKinds.Phone.NUMBER,
        )
        val rows = JSONArray()
        ctx.contentResolver.query(
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
            projection,
            null,
            null,
            "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} ASC",
        )?.use { cursor ->
            val nameIndex = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME)
            val numberIndex = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.NUMBER)
            while (cursor.moveToNext() && rows.length() < MAX_CONTACTS) {
                val name = cursor.getString(nameIndex)?.trim().orEmpty()
                val number = cursor.getString(numberIndex)?.trim().orEmpty()
                if (name.isEmpty() || number.isEmpty()) continue
                rows.put(JSONObject().put("name", name.take(120)).put("phone", number.take(60)))
            }
        }
        if (rows.length() == 0) return true
        val body = envelope(ctx, "contacts:import", JSONObject().put("contacts", rows))
        val code = Uploader.sendSigned(ctx, body)
        return code in 200..299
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
                val sealed = E2e.sealText(ctx, body)
                val entry = JSONObject()
                    .put("id", messageId)
                    .put("sender", address)
                    .put("message", sealed ?: body)
                    .put("at", date)
                    .put("direction", direction)
                if (sealed != null) entry.put("e2e", true)
                rows.add(entry)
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
                    .put("direction", direction)
                    .put("at", cursor.getLong(dateIndex))
                    .put("durationSec", cursor.getLong(durationIndex))
                // Call numbers stay sealed when a web client key is shared, like messages.
                val sealed = E2e.sealText(ctx, number)
                if (sealed != null) {
                    entry.put("number", sealed)
                    entry.put("e2e", true)
                } else {
                    entry.put("number", number)
                    cursor.getString(nameIndex)?.takeIf { it.isNotBlank() }?.let { entry.put("name", it) }
                }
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
