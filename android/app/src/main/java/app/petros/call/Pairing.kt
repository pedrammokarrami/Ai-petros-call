package app.petros.call

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * The 6-digit pairing code shown on the phone. It changes every minute and is derived from
 * the device secret, exactly like server/pairing.mjs computes it on the server.
 */
object Pairing {
    const val STEP_MS = 60_000L

    fun counter(atMs: Long = System.currentTimeMillis()): Long = atMs / STEP_MS

    fun codeFor(secret: String, atMs: Long = System.currentTimeMillis()): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        val digest = mac.doFinal("petros-pair:${counter(atMs)}".toByteArray(Charsets.UTF_8))
        val b0 = (digest[0].toLong() and 0xFF) shl 24
        val b1 = (digest[1].toLong() and 0xFF) shl 16
        val b2 = (digest[2].toLong() and 0xFF) shl 8
        val b3 = digest[3].toLong() and 0xFF
        val value = (b0 or b1 or b2 or b3) % 1_000_000L
        return value.toString().padStart(6, '0')
    }

    fun secondsLeft(atMs: Long = System.currentTimeMillis()): Int {
        val remaining = STEP_MS - (atMs % STEP_MS)
        return ((remaining + 999) / 1000).toInt()
    }
}
