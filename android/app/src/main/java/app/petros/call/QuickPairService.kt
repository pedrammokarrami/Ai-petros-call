package app.petros.call

import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import androidx.core.app.ServiceCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Runs the Quick connect pairing from the notification reply: finds the pairing port
 * (or uses the one typed with the code), pairs with adbd, starts the built-in helper
 * and reports the outcome in the notification shade.
 */
class QuickPairService : Service() {
    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (busy) return START_NOT_STICKY
        busy = true
        val code = intent?.getStringExtra(EXTRA_CODE).orEmpty()
        val port = intent?.getIntExtra(EXTRA_PORT, 0) ?: 0
        val app = applicationContext
        startForegroundCompat("Pairing with Wireless debugging…")
        scope.launch {
            try {
                QuickPair.ensureChannel(app)
                val host = AdbClient.localWifiHost()
                val ok = runCatching {
                    Helper.pair(app, code, host, if (port > 0) port.toString() else null, null)
                }.getOrDefault(false)
                val paired = Prefs.adbPaired(app)
                val bound = Helper.isBound()
                if (ok || (paired && bound)) {
                    QuickPair.showSuccess(
                        app,
                        "Paired ✓ The call-audio helper is running as the shell user. Return to Petros Call, it stays connected.",
                    )
                } else if (ok || paired) {
                    QuickPair.showSuccess(
                        app,
                        "Paired ✓. If the helper asks for the debug port, open Petros Call and enter the \"IP address & Port\" from the top of the Wireless debugging screen.",
                    )
                } else {
                    val reason = Helper.statusText(app).ifEmpty { "Could not pair" }
                    QuickPair.showPrompt(
                        app,
                        "Pairing failed: $reason\nKeep the \"Pair device with pairing code\" popup open and reply with the 6-digit code (or code and port, e.g. 123456 37291).",
                    )
                }
            } finally {
                busy = false
                stopForegroundCompat()
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    private fun startForegroundCompat(message: String) {
        val notification = QuickPair.progressNotification(this, message)
        runCatching {
            ServiceCompat.startForeground(
                this,
                QuickPair.PROGRESS_NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        }
    }

    private fun stopForegroundCompat() {
        runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        const val EXTRA_CODE = "pairing_code"
        const val EXTRA_PORT = "pairing_port"
        @Volatile private var busy = false
    }
}
