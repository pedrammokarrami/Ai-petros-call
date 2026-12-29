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

    /** RMS a real call's downlink/uplink must reach to count as heard on the other side. */
    const val VOICE_RMS = 250.0

    /** Verdict of a real test call: pass when both directions travelled, one-way when only one did. */
    fun callVerdict(downlinkRms: Double, uplinkRms: Double): String {
        val down = downlinkRms.isFinite() && downlinkRms >= VOICE_RMS
        val up = uplinkRms.isFinite() && uplinkRms >= VOICE_RMS
        return when {
            down && up -> "pass"
            down || up -> "one-way"
            else -> "fail"
        }
    }

    fun label(result: String): String = when (result) {
        "pass" -> "Call audio works"
        "one-way" -> "Call audio is one-way"
        "weak" -> "Call audio is quiet"
        else -> "Call audio failed"
    }
}
