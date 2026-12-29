package app.petros.call

import android.content.Context
import android.os.Build
import org.json.JSONObject

/**
 * The real call-audio check: places a test call to another phone, waits until it is
 * answered, then lets the privileged helper measure the SIM call's downlink (the
 * other side's voice) and uplink (this phone's voice). A direction that never
 * reaches the threshold is reported as one-way or failed, stored per phone model
 * and uploaded so the web app can warn before a call on a known-bad model.
 */
object AudioCallCheck {
    data class Result(val verdict: String, val downlinkRms: Double, val uplinkRms: Double)

    fun run(ctx: Context, number: String): Result? {
        if (!Commander.placeTestCall(ctx, number)) return null
        var waited = 0
        while (waited < 30000 && Prefs.activeCallId(ctx) != null) {
            if (Prefs.activeCallAnswered(ctx)) break
            runCatching { Thread.sleep(500) }
            waited += 500
        }
        if (!Prefs.activeCallAnswered(ctx)) {
            Commander.endTestCall(ctx)
            return null
        }
        runCatching { Thread.sleep(1500) }
        val rms = Helper.measureCall(3500) ?: intArrayOf(0, 0)
        Commander.endTestCall(ctx)
        val downlink = rms[0].toDouble()
        val uplink = rms[1].toDouble()
        val verdict = AudioCheck.callVerdict(downlink, uplink)
        val peak = maxOf(downlink, uplink)
        Prefs.setLastAudioResult(ctx, verdict, peak)
        val payload = JSONObject()
            .put("model", Build.MODEL.orEmpty().ifEmpty { "Android phone" })
            .put("android", Build.VERSION.RELEASE.orEmpty())
            .put("sdk", Build.VERSION.SDK_INT)
            .put("result", verdict)
            .put("rms", Math.round(peak))
            .put("downlink", Math.round(downlink))
            .put("uplink", Math.round(uplink))
            .put("method", "test-call")
        runCatching { Uploader.sendEvent(ctx.applicationContext, "callaudio:report", payload) }
        return Result(verdict, downlink, uplink)
    }
}
