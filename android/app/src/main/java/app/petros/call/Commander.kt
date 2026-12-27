package app.petros.call

import android.Manifest
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.telecom.TelecomManager
import android.telephony.SmsManager
import androidx.core.content.ContextCompat

/** Runs outbound SMS and call commands queued by the paired web app on this phone's SIM. */
object Commander {
    fun pollAndRun(ctx: Context) {
        if (!Prefs.registered(ctx)) return
        val commands = Uploader.fetchCommands(ctx) ?: return
        for (command in commands) {
            when (command.kind) {
                "sms" -> sendSms(ctx, command)
                "call" -> dial(ctx, command)
                else -> Uploader.ackCommand(ctx, command.id, false, "unknown command")
            }
        }
    }

    private fun allowed(ctx: Context, permission: String): Boolean =
        ContextCompat.checkSelfPermission(ctx, permission) == PackageManager.PERMISSION_GRANTED

    private fun sendSms(ctx: Context, command: Command) {
        val phone = command.phone.trim()
        val text = command.text
        if (phone.isEmpty() || text.isEmpty()) {
            Uploader.ackCommand(ctx, command.id, false, "missing phone or text")
            return
        }
        if (!allowed(ctx, Manifest.permission.SEND_SMS)) {
            Prefs.setLastResult(ctx, "Outbound SMS blocked: grant Send SMS permission")
            Uploader.ackCommand(ctx, command.id, false, "SMS permission is not granted on the phone")
            return
        }
        try {
            val sms = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                ctx.getSystemService(SmsManager::class.java)
            } else {
                @Suppress("DEPRECATION")
                SmsManager.getDefault()
            }
            // The server hears the result from the radio (SmsStatusReceiver), not from this call.
            val requestCode = command.id.hashCode()
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
            val base = Intent(ctx, SmsStatusReceiver::class.java)
                .putExtra(SmsStatusReceiver.EXTRA_COMMAND_ID, command.id)
                .putExtra(SmsStatusReceiver.EXTRA_PHONE, phone)
            val sentIntent = PendingIntent.getBroadcast(
                ctx,
                requestCode,
                Intent(base).setAction(SmsStatusReceiver.ACTION_SMS_SENT),
                flags,
            )
            val deliveredIntent = PendingIntent.getBroadcast(
                ctx,
                requestCode + 1,
                Intent(base).setAction(SmsStatusReceiver.ACTION_SMS_DELIVERED),
                flags,
            )
            val parts = sms.divideMessage(text)
            if (parts.size > 1) {
                val sentList = ArrayList<PendingIntent>()
                val deliveredList = ArrayList<PendingIntent>()
                repeat(parts.size) {
                    sentList.add(sentIntent)
                    deliveredList.add(deliveredIntent)
                }
                sms.sendMultipartTextMessage(phone, null, parts, sentList, deliveredList)
            } else {
                sms.sendTextMessage(phone, null, text, sentIntent, deliveredIntent)
            }
            Prefs.setLastResult(ctx, "Sending SMS to $phone…")
        } catch (e: Exception) {
            Prefs.setLastResult(ctx, "SMS to $phone failed: ${e.message ?: "error"}")
            Uploader.ackCommand(ctx, command.id, false, e.message ?: "SMS failed")
        }
    }

    private fun dial(ctx: Context, command: Command) {
        val phone = command.phone.trim()
        if (phone.isEmpty()) {
            Uploader.ackCommand(ctx, command.id, false, "missing phone")
            return
        }
        if (!allowed(ctx, Manifest.permission.CALL_PHONE)) {
            Prefs.setLastResult(ctx, "Outbound call blocked: grant Phone permission")
            Uploader.ackCommand(ctx, command.id, false, "Phone permission is not granted on the phone")
            return
        }
        try {
            val callId = command.callId.ifEmpty { "call-${System.currentTimeMillis()}" }
            CallTracker.beginOutgoing(ctx, callId, phone)
            val uri = Uri.fromParts("tel", phone, null)
            var placed = false
            try {
                val telecom = ctx.getSystemService(TelecomManager::class.java)
                if (telecom != null) {
                    telecom.placeCall(uri, Bundle())
                    placed = true
                }
            } catch (_: Exception) {
                placed = false
            }
            if (!placed) {
                val intent = Intent(Intent.ACTION_CALL, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                ctx.startActivity(intent)
            }
            Prefs.setLastResult(ctx, "Calling $phone")
            Uploader.ackCommand(ctx, command.id, true)
        } catch (e: Exception) {
            Prefs.setLastResult(ctx, "Call to $phone failed: ${e.message ?: "error"}")
            Uploader.ackCommand(ctx, command.id, false, e.message ?: "Call failed")
        }
    }
}
