package app.petros.call

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat

/**
 * Receives the inline reply typed into the Quick connect notification while the user
 * is still on Android's Wireless debugging settings screen, and hands the code to
 * [QuickPairService].
 */
class PairReplyReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val results = RemoteInput.getResultsFromIntent(intent) ?: return
        val raw = results.getCharSequence(QuickPair.KEY_REPLY)?.toString()?.trim().orEmpty()
        val parsed = parseReply(raw)
        if (parsed == null) {
            QuickPair.showPrompt(
                context,
                "Type the 6-digit code from the pairing popup (and its port if it does not connect), e.g. 123456 37291.",
            )
            return
        }
        // Replace the inline-reply spinner with progress right away.
        QuickPair.showPrompt(context, "Pairing with Wireless debugging… you can pull the shade back up.")
        val service = Intent(context, QuickPairService::class.java)
            .putExtra(QuickPairService.EXTRA_CODE, parsed.first)
            .putExtra(QuickPairService.EXTRA_PORT, parsed.second)
        runCatching { ContextCompat.startForegroundService(context, service) }
            .onFailure {
                QuickPair.showPrompt(context, "Could not start pairing — open Petros Call and try again.")
            }
    }

    /** Accepts "123456", "123456 37291", "123456:37291" or the digits run together. */
    private fun parseReply(raw: String): Pair<String, Int>? {
        var code = ""
        var port = 0
        val tokens = raw.split(Regex("[\\s,;:/|]+")).filter { it.isNotEmpty() }
        for (token in tokens) {
            val digits = token.filter { it.isDigit() }
            if (digits.length == 6 && code.isEmpty()) {
                code = digits
            } else if (digits.length in 2..5 && port == 0) {
                port = digits.toIntOrNull() ?: 0
            }
        }
        if (code.isEmpty()) {
            val all = raw.filter { it.isDigit() }
            if (all.length == 6) {
                code = all
            } else if (all.length in 7..12) {
                code = all.take(6)
                port = all.drop(6).toIntOrNull() ?: 0
            }
        }
        if (!Regex("^\\d{6}$").matches(code)) return null
        val validPort = if (port in 1..65535) port else 0
        return code to validPort
    }
}
