package app.petros.call

import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.IBinder
import rikka.shizuku.Shizuku

/**
 * Client side of the privileged call-audio helper. Shizuku is the on-device ADB
 * client: the user enables Wireless debugging, pairs with the 6-digit code inside
 * Shizuku (no computer), and Shizuku runs [HelperService] as the shell user, which
 * may capture and inject real SIM call audio.
 */
object Helper {
    private const val REQUEST_CODE = 7401
    private const val SHIZUKU_PACKAGE = "moe.shizuku.privileged.api"

    @Volatile private var service: IHelperService? = null
    @Volatile private var bound = false
    @Volatile private var args: Shizuku.UserServiceArgs? = null
    @Volatile private var appContext: Context? = null

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            val svc = runCatching { IHelperService.Stub.asInterface(binder) }.getOrNull()
            service = svc
            bound = svc != null
            val ctx = appContext ?: return
            if (svc != null) {
                syncConfig(ctx)
                Prefs.setHelperStatus(ctx, "Helper running with shell privileges")
                if (Prefs.activeCallId(ctx) != null && Prefs.activeCallAnswered(ctx)) {
                    runCatching { svc.startBridge() }
                }
            } else {
                Prefs.setHelperStatus(ctx, "Helper could not start")
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            service = null
            bound = false
            appContext?.let { Prefs.setHelperStatus(it, "Helper disconnected — restart Shizuku") }
        }
    }

    private val permissionListener = object : Shizuku.OnRequestPermissionResultListener {
        override fun onRequestPermissionResult(requestCode: Int, grantResult: Int) {
            if (requestCode != REQUEST_CODE) return
            val ctx = appContext ?: return
            if (grantResult == PackageManager.PERMISSION_GRANTED) {
                Prefs.setHelperEnabled(ctx, true)
                bind(ctx)
            } else {
                Prefs.setHelperStatus(ctx, "Shizuku permission was denied")
            }
        }
    }

    init {
        runCatching { Shizuku.addRequestPermissionResultListener(permissionListener) }
    }

    fun available(): Boolean = runCatching { Shizuku.pingBinder() }.getOrDefault(false)

    fun hasPermission(): Boolean {
        if (!available()) return false
        return runCatching {
            if (Shizuku.isPreV11()) true
            else Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
        }.getOrDefault(false)
    }

    fun isBound(): Boolean = bound && service != null

    fun statusText(ctx: Context): String =
        Prefs.helperStatus(ctx).ifEmpty { if (bound) "Helper running" else "Helper off" }

    fun requestPermission(ctx: Context) {
        val app = ctx.applicationContext
        appContext = app
        if (!available()) {
            Prefs.setHelperStatus(app, "Shizuku is not installed or not running")
            return
        }
        runCatching { Shizuku.requestPermission(REQUEST_CODE) }
            .onFailure { Prefs.setHelperStatus(app, "Could not ask Shizuku for permission") }
    }

    fun bind(ctx: Context): Boolean {
        val app = ctx.applicationContext
        appContext = app
        if (!available()) {
            Prefs.setHelperStatus(app, "Shizuku is not installed or not running")
            return false
        }
        if (!hasPermission()) {
            Prefs.setHelperStatus(app, "Waiting for Shizuku permission…")
            return false
        }
        if (bound) {
            syncConfig(app)
            return true
        }
        return try {
            val serviceArgs = Shizuku.UserServiceArgs(
                ComponentName(app.packageName, HelperService::class.java.name),
            )
                .daemon(false)
                .processNameSuffix("petros_helper")
                .debuggable(false)
                .version(1)
            args = serviceArgs
            Shizuku.bindUserService(serviceArgs, connection)
            Prefs.setHelperStatus(app, "Starting helper…")
            true
        } catch (e: Throwable) {
            Prefs.setHelperStatus(app, "Helper failed: ${e.message ?: "error"}")
            false
        }
    }

    /** Keeps the helper bound, configured and running only while a call is answered. */
    fun ensure(ctx: Context) {
        val app = ctx.applicationContext
        appContext = app
        if (!Prefs.helperEnabled(app)) return
        if (!available()) {
            Prefs.setHelperStatus(app, "Shizuku is not installed or not running")
            return
        }
        if (!hasPermission()) {
            Prefs.setHelperStatus(app, "Waiting for Shizuku permission…")
            return
        }
        if (!bound) {
            bind(app)
            return
        }
        val svc = service ?: return
        syncConfig(app)
        val inCall = Prefs.activeCallId(app) != null && Prefs.activeCallAnswered(app)
        runCatching {
            if (inCall) {
                if (!svc.isBridgeRunning()) svc.startBridge()
            } else if (svc.isBridgeRunning()) {
                svc.stopBridge()
            }
        }
    }

    private fun syncConfig(ctx: Context) {
        val svc = service ?: return
        val cloud = AudioBridge.cloudAudioUrl(ctx)
        val local = "ws://127.0.0.1:${LocalServer.PORT}/api/audio/helper"
        runCatching { svc.configure(cloud, local, Prefs.deviceId(ctx), Prefs.deviceSecret(ctx)) }
    }

    fun stopBridge() {
        runCatching { service?.stopBridge() }
    }

    /** Records the real call's downlink and uplink for a moment: [downlinkRms, uplinkRms]. */
    fun measureCall(durationMs: Int): IntArray? {
        val svc = service ?: return null
        // The helper's own bridge and this measurement both want the call audio
        // capture: pause the bridge while measuring, then bring it back.
        val wasRunning = runCatching { svc.isBridgeRunning() }.getOrDefault(false)
        if (wasRunning) runCatching { svc.stopBridge() }
        Thread.sleep(300)
        val result = runCatching { svc.measureCall(durationMs) }.getOrNull()
        if (wasRunning) runCatching { svc.startBridge() }
        return result
    }

    fun openShizuku(ctx: Context): Boolean {
        val intent = ctx.packageManager.getLaunchIntentForPackage(SHIZUKU_PACKAGE) ?: return false
        intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        return runCatching { ctx.startActivity(intent); true }.getOrDefault(false)
    }
}
