package app.petros.call

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat

/**
 * Receives the inline reply typed into the Quick connect notification while the user
 * is still on Android's Wireless debugging settings screen, and hands the code, port
 * and address to [QuickPairService].
 */
class PairReplyReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val results = RemoteInput.getResultsFromIntent(intent) ?: return
        val raw = results.getCharSequence(QuickPair.KEY_REPLY)?.toString()?.trim().orEmpty()
        val parsed = parseReply(raw)
        val app = context.applicationContext
        if (parsed == null) {
            QuickPair.showPrompt(
                context,
                "Type the 6-digit code and the port from the pairing popup, e.g. 123456 37291.",
            )
            return
        }
        if (parsed.code == null && (!Prefs.adbPaired(app) || parsed.port == 0)) {
            QuickPair.showPrompt(
                context,
                "Type the 6-digit code and the port from the pairing popup, e.g. 123456 37291.",
            )
            return
        }
        // Replace the inline-reply spinner with progress right away.
        val progress = if (parsed.code == null) {
            "Connecting to Wireless debugging… you can pull the shade back up."
        } else {
            "Pairing with Wireless debugging… you can pull the shade back up."
        }
        QuickPair.showPrompt(context, progress)
        val service = Intent(context, QuickPairService::class.java)
            .putExtra(QuickPairService.EXTRA_CODE, parsed.code.orEmpty())
            .putExtra(QuickPairService.EXTRA_PORT, parsed.port)
            .putExtra(QuickPairService.EXTRA_HOST, parsed.host.orEmpty())
        runCatching { ContextCompat.startForegroundService(context, service) }
            .onFailure {
                QuickPair.showPrompt(context, "Could not start pairing — open Petros Call and try again.")
            }
    }

    /** A reply with a 6-digit code pairs; a port alone (when already paired) connects. */
    data class ParsedReply(val code: String?, val port: Int, val host: String?)

    /**
     * Accepts "123456", "123456 37291", "123456:37291", the digits run together,
     * or the popup's full "IP address & Port" line such as "192.168.1.5:37291".
     */
    private fun parseReply(raw: String): ParsedReply? {
        var code = ""
        var port = 0
        var host: String? = null
        val hostPort = Regex("(\\d{1,3}(?:\\.\\d{1,3}){3})\\s*:\\s*(\\d{2,5})").find(raw)
        if (hostPort != null) {
            host = hostPort.groupValues[1]
            port = hostPort.groupValues[2].toIntOrNull() ?: 0
        }
        val tokens = raw.split(Regex("[\\s,;:/|]+")).filter { it.isNotEmpty() }
        for (token in tokens) {
            val digits = token.filter { it.isDigit() }
            if (digits.length == 6 && code.isEmpty()) {
                code = digits
            } else if (digits.length in 2..5 && port == 0) {
                port = digits.toIntOrNull() ?: 0
            }
        }
        if (code.isEmpty() && hostPort == null) {
            val all = raw.filter { it.isDigit() }
            if (all.length == 6) {
                code = all
            } else if (all.length in 7..12) {
                code = all.take(6)
                if (port == 0) port = all.drop(6).toIntOrNull() ?: 0
            }
        }
        if (code.isNotEmpty() && !Regex("^\\d{6}$").matches(code)) code = ""
        val validPort = if (port in 1..65535) port else 0
        if (code.isEmpty() && validPort == 0) return null
        return ParsedReply(code.ifEmpty { null }, validPort, host)
    }
}
