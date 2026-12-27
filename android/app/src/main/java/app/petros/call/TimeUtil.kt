package app.petros.call

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

object TimeUtil {
    private fun formatter(): SimpleDateFormat {
        val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        format.timeZone = TimeZone.getTimeZone("UTC")
        return format
    }

    fun iso(millis: Long): String = formatter().format(Date(millis))

    fun isoNow(): String = iso(System.currentTimeMillis())

    fun clock(millis: Long): String {
        if (millis <= 0L) return ""
        val format = SimpleDateFormat("HH:mm:ss", Locale.US)
        return format.format(Date(millis))
    }
}
