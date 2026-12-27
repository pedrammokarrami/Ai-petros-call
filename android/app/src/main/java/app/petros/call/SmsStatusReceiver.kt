package app.petros.call

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.telephony.SmsManager

/** Reports the radio result of an SMS the web app asked this phone to send. */
class SmsStatusReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val commandId = intent.getStringExtra(EXTRA_COMMAND_ID) ?: return
        val phone = intent.getStringExtra(EXTRA_PHONE).orEmpty()
        val app = ctx.applicationContext
        when (intent.action) {
            ACTION_SMS_SENT -> {
                val ok = resultCode == Activity.RESULT_OK
                if (ok) Prefs.setLastResult(app, "SMS handed to the network for $phone")
                else Prefs.setLastResult(app, "SMS to $phone failed: ${reasonOf(resultCode)}")
                finishAsync {
                    Uploader.ackCommand(
                        app,
                        commandId,
                        ok,
                        if (ok) null else "SMS did not leave the phone (${reasonOf(resultCode)})",
                    )
                }
            }
            ACTION_SMS_DELIVERED -> finishAsync { Uploader.ackDelivered(app, commandId) }
        }
    }

    private fun finishAsync(block: () -> Unit) {
        val pending = goAsync()
        Thread {
            runCatching { block() }
            pending.finish()
        }.start()
    }

    private fun reasonOf(code: Int): String = when (code) {
        SmsManager.RESULT_ERROR_GENERIC_FAILURE -> "network error"
        SmsManager.RESULT_ERROR_NO_SERVICE -> "no service"
        SmsManager.RESULT_ERROR_RADIO_OFF -> "radio off"
        SmsManager.RESULT_ERROR_NULL_PDU -> "invalid message"
        SmsManager.RESULT_ERROR_LIMIT_EXCEEDED -> "limit exceeded"
        else -> "result code $code"
    }

    companion object {
        const val ACTION_SMS_SENT = "app.petros.call.SMS_SENT"
        const val ACTION_SMS_DELIVERED = "app.petros.call.SMS_DELIVERED"
        const val EXTRA_COMMAND_ID = "commandId"
        const val EXTRA_PHONE = "phone"
    }
}
