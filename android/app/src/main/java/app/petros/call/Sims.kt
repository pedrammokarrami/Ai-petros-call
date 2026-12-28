package app.petros.call

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.telephony.SubscriptionManager
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

/** The SIM cards installed on this phone, so the web app can pick the line per conversation. */
object Sims {
    data class SimInfo(val id: String, val slot: Int, val name: String, val number: String)

    fun list(ctx: Context): List<SimInfo> {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) {
            return emptyList()
        }
        val manager = ctx.getSystemService(SubscriptionManager::class.java) ?: return emptyList()
        val out = mutableListOf<SimInfo>()
        try {
            val infos = manager.activeSubscriptionInfoList ?: return emptyList()
            for (info in infos) {
                try {
                    val slot = if (info.simSlotIndex >= 0) info.simSlotIndex else 0
                    val name = (info.displayName ?: info.carrierName ?: "").toString().trim()
                    val number = runCatching { info.number ?: "" }.getOrDefault("").trim()
                    out.add(SimInfo(id = info.subscriptionId.toString(), slot = slot, name = name, number = number))
                } catch (_: Exception) {
                    /* skip a SIM the system will not describe */
                }
            }
        } catch (_: Exception) {
            return emptyList()
        }
        return out.sortedWith(compareBy({ it.slot }, { it.id }))
    }

    fun json(ctx: Context): JSONArray {
        val array = JSONArray()
        for (sim in list(ctx)) {
            array.put(
                JSONObject()
                    .put("id", sim.id)
                    .put("slot", sim.slot)
                    .put("name", sim.name)
                    .put("number", sim.number),
            )
        }
        return array
    }

    fun subId(id: String): Int = id.trim().toIntOrNull() ?: -1
}
