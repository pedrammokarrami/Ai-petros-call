package app.petros.call

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** Foreground service that keeps the outbox flushing to the server. */
class ListenerService : Service() {
    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    private var callReceiver: BroadcastReceiver? = null
    @Volatile private var callStateCallback: Any? = null
    @Volatile private var telephonyManager: TelephonyManager? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        promote()
        Prefs.setListening(this, true)
        runCatching { LocalServer.start(applicationContext) }
        if (Prefs.bleEnabled(applicationContext)) {
            runCatching { BleLink.start(applicationContext) }
        }
        registerCallReceiver()
        registerCallStateCallback()
        scope.launch {
            var ticks = 0
            while (isActive) {
                if (!Prefs.registered(applicationContext) || !Prefs.hardwareSent(applicationContext)) {
                    val ok = runCatching { Uploader.register(applicationContext) }.getOrDefault(false)
                    if (ok) {
                        Prefs.setRegistered(applicationContext, true)
                        Prefs.setHardwareSent(applicationContext, true)
                    }
                }
                if (Prefs.registered(applicationContext) && HistorySync.needsSync(applicationContext)) {
                    runCatching { HistorySync.sync(applicationContext) }
                }
                runCatching { Uploader.flush(applicationContext) }
                runCatching { Commander.pollAndRun(applicationContext) }
                runCatching { Helper.ensure(applicationContext) }
                ticks++
                // Permissions (phone state, Bluetooth) may be granted after the service
                // started; retry these registrations until they succeed.
                if (callStateCallback == null) runCatching { registerCallStateCallback() }
                if (ticks % 5 == 0 && Prefs.bleEnabled(applicationContext) && !BleLink.isRunning()) {
                    runCatching { BleLink.start(applicationContext) }
                }
                delay(2000)
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        promote()
        return START_STICKY
    }

    // Declares the microphone type too once recording permission is granted, so
    // the live call audio keeps working while the dialer is in front.
    private fun promote() {
        val micGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        if (micGranted) {
            val withMic = runCatching {
                ServiceCompat.startForeground(
                    this,
                    NOTIFICATION_ID,
                    buildNotification(),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
                )
            }.isSuccess
            if (withMic) return
        }
        runCatching {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                buildNotification(),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        }
    }

    override fun onDestroy() {
        unregisterCallStateCallback()
        callReceiver?.let { receiver -> runCatching { unregisterReceiver(receiver) } }
        callReceiver = null
        Prefs.setListening(this, false)
        runCatching { BleLink.stop() }
        runCatching { LocalServer.stop() }
        scope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun registerCallReceiver() {
        if (callReceiver != null) return
        val receiver = CallReceiver()
        val filter = IntentFilter(TelephonyManager.ACTION_PHONE_STATE_CHANGED)
        ContextCompat.registerReceiver(this, receiver, filter, ContextCompat.RECEIVER_EXPORTED)
        callReceiver = receiver
    }

    /**
     * Android 12+ delivers call state changes directly through TelephonyCallback, which
     * some OEM builds (MIUI/HyperOS) do not mirror as a background PHONE_STATE broadcast.
     * Both paths feed the same CallTracker state machine, which ignores duplicates.
     */
    private fun registerCallStateCallback() {
        if (Build.VERSION.SDK_INT < 31 || callStateCallback != null) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_PHONE_STATE) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val manager = getSystemService(TelephonyManager::class.java) ?: return
        val callback = object : TelephonyCallback(), TelephonyCallback.CallStateListener {
            override fun onCallStateChanged(state: Int) {
                val app = applicationContext
                when (state) {
                    TelephonyManager.CALL_STATE_RINGING -> CallTracker.onState(app, "RINGING", null)
                    TelephonyManager.CALL_STATE_OFFHOOK -> CallTracker.onState(app, "OFFHOOK", null)
                    TelephonyManager.CALL_STATE_IDLE -> CallTracker.onState(app, "IDLE", null)
                }
            }
        }
        runCatching { manager.registerTelephonyCallback(ContextCompat.getMainExecutor(this), callback) }
            .onSuccess {
                callStateCallback = callback
                telephonyManager = manager
            }
    }

    private fun unregisterCallStateCallback() {
        val callback = callStateCallback ?: return
        val manager = telephonyManager
        runCatching { manager?.unregisterTelephonyCallback(callback as TelephonyCallback) }
        callStateCallback = null
        telephonyManager = null
    }

    private fun createChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.channel_name),
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = getString(R.string.channel_description)
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification {
        val open = Intent(this, MainActivity::class.java)
        val pending = PendingIntent.getActivity(
            this,
            0,
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(getString(R.string.app_name))
            .setContentText("Listening for incoming SMS and calls")
            .setSmallIcon(R.drawable.ic_launcher)
            .setOngoing(true)
            .setContentIntent(pending)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "petros_call"
        private const val NOTIFICATION_ID = 4100

        fun start(ctx: Context) {
            ContextCompat.startForegroundService(ctx, Intent(ctx, ListenerService::class.java))
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, ListenerService::class.java))
        }

        /** Asks the service to send now; when it is off, uploads once on a worker thread. */
        fun kick(ctx: Context) {
            val app = ctx.applicationContext
            if (Prefs.enabled(app)) {
                start(app)
                return
            }
            Thread { runCatching { Uploader.flush(app) } }.start()
        }
    }
}
