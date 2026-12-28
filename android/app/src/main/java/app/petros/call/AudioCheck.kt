package app.petros.call

/**
 * Decision of the call-audio self-test: the phone plays a short tone and records it
 * back with its own microphone, so the recorded level tells whether the speaker and
 * microphone path works. Kept free of Android imports so it runs as a JVM unit test.
 */
object AudioCheck {
    const val SILENT_BELOW = 120.0
    const val GOOD_FROM = 1200.0

    fun verdict(rms: Double, frames: Int): String {
        if (frames <= 0) return "fail"
        if (!rms.isFinite() || rms < SILENT_BELOW) return "fail"
        if (rms < GOOD_FROM) return "weak"
        return "pass"
    }

    fun label(result: String): String = when (result) {
        "pass" -> "Call audio works"
        "weak" -> "Call audio is quiet"
        else -> "Call audio failed"
    }
}
