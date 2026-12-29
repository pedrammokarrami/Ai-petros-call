package app.petros.call

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat

/**
 * Quick connect: while Android's "Pair device with pairing code" popup is open in
 * Settings, a Petros Call notification with an inline reply lets the user type the
 * code and port shown there without leaving Settings. [PairReplyReceiver] hands the
 * reply to [QuickPairService], which pairs with adbd, starts the built-in call-audio
 * helper and reports the outcome both in the notification and inside the app.
 */
object QuickPair {
    const val CHANNEL_ID = "petros_quick_pair_v2"
    const val PROMPT_NOTIFICATION_ID = 4310
    const val PROGRESS_NOTIFICATION_ID = 4311
    const val RESULT_NOTIFICATION_ID = 4312
    const val KEY_REPLY = "pair_code_reply"
    const val ACTION_REPLY = "app.petros.call.PAIR_REPLY"

    const val DEFAULT_PROMPT =
        "Tap \"Pair device with pairing code\", then reply here with the 6-digit code and the port shown in that popup (e.g. 123456 37291)."

    fun ensureChannel(ctx: Context) {
        val manager = ctx.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Quick connect",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "Enter the Wireless debugging pairing code right from the notification"
            setShowBadge(false)
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 250, 150, 250)
            setSound(
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build(),
            )
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        manager.createNotificationChannel(channel)
    }

    /** True when this app cannot show notifications (permission, app switch or channel off). */
    fun notificationsBlocked(ctx: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return true
        }
        val compat = NotificationManagerCompat.from(ctx)
        if (!compat.areNotificationsEnabled()) return true
        val channel = ctx.getSystemService(NotificationManager::class.java)
            ?.getNotificationChannel(CHANNEL_ID)
        return channel != null && channel.importance == NotificationManager.IMPORTANCE_NONE
    }

    /** Opens this app's notification settings so the user can allow the quick-connect prompt. */
    fun openNotificationSettings(ctx: Context): Boolean {
        val app = ctx.applicationContext
        val candidates = listOf(
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, app.packageName),
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${app.packageName}")),
            Intent(Settings.ACTION_SETTINGS),
        )
        for (intent in candidates) {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val resolved = runCatching { app.packageManager.resolveActivity(intent, 0) }.getOrNull()
            if (resolved == null) continue
            if (runCatching { app.startActivity(intent) }.isSuccess) return true
        }
        return false
    }

    private fun openAppIntent(ctx: Context): PendingIntent {
        val open = Intent(ctx, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        return PendingIntent.getActivity(
            ctx,
            21,
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun replyAction(ctx: Context, label: String): NotificationCompat.Action {
        val replyIntent = Intent(ctx, PairReplyReceiver::class.java).setAction(ACTION_REPLY)
        // Inline reply needs a mutable PendingIntent so the system can fill in the text.
        val pending = PendingIntent.getBroadcast(
            ctx,
            22,
            replyIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
        )
        val remoteInput = RemoteInput.Builder(KEY_REPLY)
            .setLabel(label)
            .build()
        return NotificationCompat.Action.Builder(R.drawable.ic_launcher, "Enter code", pending)
            .addRemoteInput(remoteInput)
            .setAllowGeneratedReplies(false)
            .build()
    }

    /**
     * Shows the reply notification, e.g. right before opening Wireless debugging settings.
     * Returns false when notifications are blocked, so the caller can take the user to
     * the app's notification settings instead of silently failing.
     */
    fun showPrompt(
        ctx: Context,
        message: String = DEFAULT_PROMPT,
        replyLabel: String = "Code + port",
    ): Boolean {
        if (notificationsBlocked(ctx)) return false
        ensureChannel(ctx)
        val notification = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle("Petros Call · Quick connect")
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openAppIntent(ctx))
            .addAction(replyAction(ctx, replyLabel))
            .build()
        return notify(ctx, PROMPT_NOTIFICATION_ID, notification)
    }

    /** Foreground-service notification while pairing is in progress. */
    fun progressNotification(ctx: Context, message: String): Notification {
        ensureChannel(ctx)
        return NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle("Petros Call · Quick connect")
            .setContentText(message)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(true)
            .setContentIntent(openAppIntent(ctx))
            .build()
    }

    fun showSuccess(ctx: Context, message: String) {
        ensureChannel(ctx)
        val notification = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle("Petros Call · Paired")
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            .setContentIntent(openAppIntent(ctx))
            .build()
        dismiss(ctx, PROMPT_NOTIFICATION_ID)
        notify(ctx, RESULT_NOTIFICATION_ID, notification)
    }

    fun isPromptVisible(ctx: Context): Boolean {
        val manager = ctx.getSystemService(NotificationManager::class.java) ?: return false
        val active = runCatching { manager.activeNotifications }.getOrNull() ?: return false
        return active.any { it.id == PROMPT_NOTIFICATION_ID }
    }

    fun dismiss(ctx: Context, id: Int) {
        runCatching { NotificationManagerCompat.from(ctx).cancel(id) }
    }

    private fun notify(ctx: Context, id: Int, notification: Notification): Boolean {
        return try {
            NotificationManagerCompat.from(ctx).notify(id, notification)
            true
        } catch (_: SecurityException) {
            false
        } catch (_: Throwable) {
            false
        }
    }
}
