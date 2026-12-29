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
                "call-answer" -> callAction(ctx, command, true)
                "call-end" -> callAction(ctx, command, false)
                "adb-pair" -> adbPair(ctx, command)
                else -> Uploader.ackCommand(ctx, command.id, false, "unknown command")
            }
        }
    }

    /**
     * Pairs the phone's own Wireless debugging (or connects its debug port) from the
     * code and port typed on the second phone's web app, while the pairing popup
     * stays open on this phone.
     */
    private fun adbPair(ctx: Context, command: Command) {
        val app = ctx.applicationContext
        val code = command.code.trim()
        val port = command.port
        val host = command.host.trim().ifEmpty { null }
        if (code.isNotEmpty() && !Regex("^\\d{6}$").matches(code)) {
            Uploader.ackCommand(ctx, command.id, false, "Enter the 6-digit pairing code")
            return
        }
        if (code.isEmpty() && port !in 1..65535) {
            Uploader.ackCommand(ctx, command.id, false, "Enter the port shown at the top of Wireless debugging")
            return
        }
        Prefs.setHelperStatus(app, if (code.isEmpty()) "Connecting to Wireless debugging…" else "Pairing with Wireless debugging…")
        Thread({
            val ok = runCatching {
                if (code.isEmpty()) {
                    Helper.connectNow(app, host, port.toString())
                } else {
                    Helper.pair(app, code, host, if (port in 1..65535) port.toString() else null, null)
                }
            }.getOrDefault(false)
            val bound = Helper.isBound()
            if (ok && bound) {
                Uploader.ackCommand(app, command.id, true)
            } else {
                val reason = if (ok) {
                    "Paired, but the helper did not connect — enter the \"IP address & Port\" shown at the top of Wireless debugging in the web app."
                } else {
                    Helper.statusText(app).ifEmpty { "Pairing failed" }
                }
                Prefs.setHelperStatus(app, reason)
                Uploader.ackCommand(app, command.id, false, reason)
            }
        }, "petros-adb-pair").start()
    }

    private fun allowed(ctx: Context, permission: String): Boolean =
        ContextCompat.checkSelfPermission(ctx, permission) == PackageManager.PERMISSION_GRANTED

    /** Answers a ringing call or ends the current call on the phone's SIM. */
    private fun callAction(ctx: Context, command: Command, answer: Boolean) {
        if (!allowed(ctx, Manifest.permission.ANSWER_PHONE_CALLS)) {
            Prefs.setLastResult(ctx, "Call control blocked: grant Answer phone calls permission")
            Uploader.ackCommand(ctx, command.id, false, "ANSWER_PHONE_CALLS permission is not granted on the phone")
            return
        }
        try {
            val telecom = ctx.getSystemService(TelecomManager::class.java)
            if (telecom == null) {
                Uploader.ackCommand(ctx, command.id, false, "no telecom service")
                return
            }
            if (answer) {
                telecom.acceptRingingCall()
                Prefs.setLastResult(ctx, "Call answered from the web app")
            } else {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    telecom.endCall()
                } else {
                    Uploader.ackCommand(ctx, command.id, false, "ending calls needs Android 9+")
                    return
                }
                Prefs.setLastResult(ctx, "Call ended from the web app")
            }
            Uploader.ackCommand(ctx, command.id, true)
        } catch (e: Exception) {
            Uploader.ackCommand(ctx, command.id, false, e.message ?: "call action failed")
        }
    }

    private fun sendSms(ctx: Context, command: Command) {
        val phone = command.phone.trim()
        val sealedOrPlain = command.text
        val text = if (command.e2e) E2e.openText(ctx, sealedOrPlain) else sealedOrPlain
        if (text == null) {
            Prefs.setLastResult(ctx, "SMS blocked: encryption key mismatch")
            Uploader.ackCommand(ctx, command.id, false, "the message could not be decrypted (encryption key mismatch)")
            return
        }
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
            val baseSms = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                ctx.getSystemService(SmsManager::class.java)
            } else {
                @Suppress("DEPRECATION")
                SmsManager.getDefault()
            }
            // Use the SIM picked for this conversation when the phone has more than one.
            val subId = Sims.subId(command.sim)
            val sms = if (subId >= 0) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    baseSms?.createForSubscriptionId(subId) ?: baseSms
                } else {
                    SmsManager.getSmsManagerForSubscriptionId(subId)
                }
            } else {
                baseSms
            }
            if (sms == null) {
                Uploader.ackCommand(ctx, command.id, false, "no SMS service on this phone")
                return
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

    /** Places a call chosen in the phone's own setup screen (the call-audio test call). */
    fun placeTestCall(ctx: Context, rawPhone: String): Boolean {
        val phone = rawPhone.trim()
        if (phone.isEmpty() || !allowed(ctx, Manifest.permission.CALL_PHONE)) return false
        return try {
            val callId = "call-test-${System.currentTimeMillis()}"
            CallTracker.beginOutgoing(ctx, callId, phone)
            val uri = Uri.fromParts("tel", phone, null)
            val telecom = ctx.getSystemService(TelecomManager::class.java)
            if (telecom != null) {
                telecom.placeCall(uri, Bundle())
            } else {
                ctx.startActivity(Intent(Intent.ACTION_CALL, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    fun endTestCall(ctx: Context) {
        if (!allowed(ctx, Manifest.permission.ANSWER_PHONE_CALLS)) return
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                ctx.getSystemService(TelecomManager::class.java)?.endCall()
            }
        }
    }

    private fun dial(ctx: Context, command: Command) {
        val rawPhone = command.phone.trim()
        val decrypted = if (command.e2e) E2e.openText(ctx, rawPhone) else rawPhone
        if (decrypted == null) {
            Prefs.setLastResult(ctx, "Call blocked: encryption key mismatch")
            Uploader.ackCommand(ctx, command.id, false, "the number could not be decrypted (encryption key mismatch)")
            return
        }
        val phone = decrypted.trim()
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
            val extras = Bundle()
            val subId = Sims.subId(command.sim)
            if (subId >= 0) {
                runCatching {
                    val telecom = ctx.getSystemService(TelecomManager::class.java)
                    val handle = telecom?.callCapablePhoneAccounts?.firstOrNull { it.id == subId.toString() }
                    if (handle != null) extras.putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, handle)
                }
            }
            var placed = false
            try {
                val telecom = ctx.getSystemService(TelecomManager::class.java)
                if (telecom != null) {
                    telecom.placeCall(uri, extras)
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
