package app.petros.call

import org.junit.Assert.assertEquals
import org.junit.Test

class AudioCheckTest {
    @Test
    fun classifiesTheRecordedToneLevel() {
        assertEquals("fail", AudioCheck.verdict(0.0, 16000))
        assertEquals("fail", AudioCheck.verdict(80.0, 16000))
        assertEquals("fail", AudioCheck.verdict(4000.0, 0))
        assertEquals("weak", AudioCheck.verdict(300.0, 16000))
        assertEquals("weak", AudioCheck.verdict(1100.0, 16000))
        assertEquals("pass", AudioCheck.verdict(2500.0, 16000))
        assertEquals("pass", AudioCheck.verdict(9000.0, 16000))
    }

    @Test
    fun labelsEachVerdictForThePhoneAndTheWebApp() {
        assertEquals("Call audio works", AudioCheck.label("pass"))
        assertEquals("Call audio is one-way", AudioCheck.label("one-way"))
        assertEquals("Call audio is quiet", AudioCheck.label("weak"))
        assertEquals("Call audio failed", AudioCheck.label("fail"))
    }

    @Test
    fun classifiesTheTwoDirectionsOfATestCall() {
        assertEquals("pass", AudioCheck.callVerdict(900.0, 800.0))
        assertEquals("one-way", AudioCheck.callVerdict(900.0, 40.0))
        assertEquals("one-way", AudioCheck.callVerdict(10.0, 600.0))
        assertEquals("fail", AudioCheck.callVerdict(20.0, 30.0))
        assertEquals("one-way", AudioCheck.callVerdict(Double.NaN, 900.0))
    }
}
