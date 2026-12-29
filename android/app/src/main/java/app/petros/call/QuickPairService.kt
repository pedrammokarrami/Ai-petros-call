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
 * Runs the Quick connect pairing from the notification reply: pairs with adbd using
 * the code and port typed there (or connects with the debug port when already paired),
 * starts the built-in helper and reports the outcome in the notification and the app.
 */
class QuickPairService : Service() {
    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (busy) return START_NOT_STICKY
        busy = true
        val code = intent?.getStringExtra(EXTRA_CODE).orEmpty().trim()
        val port = intent?.getIntExtra(EXTRA_PORT, 0) ?: 0
        val hostExtra = intent?.getStringExtra(EXTRA_HOST)?.trim()?.ifEmpty { null }
        val app = applicationContext
        val host = hostExtra ?: AdbClient.localWifiHost()
        if (code.isEmpty()) {
            startForegroundCompat("Connecting to Wireless debugging…")
        } else {
            startForegroundCompat("Pairing with Wireless debugging…")
        }
        scope.launch {
            try {
                QuickPair.ensureChannel(app)
                if (code.isEmpty()) {
                    connectWithPort(app, host, port)
                } else {
                    pairWithCode(app, code, host, port)
                }
            } finally {
                busy = false
                stopForegroundCompat()
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    private fun connectWithPort(app: android.content.Context, host: String?, port: Int) {
        val ok = runCatching {
            Helper.connectNow(app, host, if (port > 0) port.toString() else null)
        }.getOrDefault(false)
        if (ok && Helper.isBound()) {
            QuickPair.showSuccess(
                app,
                "Connected ✓ The call-audio helper is running as the shell user. Return to Petros Call.",
            )
        } else {
            val reason = Helper.statusText(app).ifEmpty { "Could not connect" }
            QuickPair.showPrompt(
                app,
                "Connect failed: $reason\nReply here with the port shown at the top of the Wireless debugging screen (e.g. 37291).",
                replyLabel = "Debug port",
            )
        }
    }

    private fun pairWithCode(app: android.content.Context, code: String, host: String?, port: Int) {
        val ok = runCatching {
            Helper.pair(app, code, host, if (port > 0) port.toString() else null, null)
        }.getOrDefault(false)
        val paired = Prefs.adbPaired(app)
        val bound = Helper.isBound()
        when {
            ok && bound -> QuickPair.showSuccess(
                app,
                "Paired ✓ The call-audio helper is running as the shell user. Return to Petros Call, it stays connected.",
            )
            ok || paired -> {
                Prefs.setHelperStatus(app, "Paired — waiting for the debug port from the notification")
                QuickPair.showPrompt(
                    app,
                    "Paired ✓ If it has not connected yet, reply here with the port shown at the top of the Wireless debugging screen (e.g. 37291).",
                    replyLabel = "Debug port",
                )
            }
            else -> {
                val reason = Helper.statusText(app).ifEmpty { "Could not pair" }
                QuickPair.showPrompt(
                    app,
                    "Pairing failed: $reason\nKeep the \"Pair device with pairing code\" popup open and reply with its 6-digit code and port (e.g. 123456 37291).",
                )
            }
        }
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
        const val EXTRA_HOST = "pairing_host"
        @Volatile private var busy = false
    }
}
