package app.petros.call

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput

/**
 * Quick connect: while Android's "Pair device with pairing code" popup is open in
 * Settings, a Petros Call notification with an inline reply lets the user type the
 * 6-digit code (and optionally the port) without leaving Settings. [PairReplyReceiver]
 * hands the reply to [QuickPairService], which discovers the pairing port, pairs and
 * starts the built-in call-audio helper.
 */
object QuickPair {
    const val CHANNEL_ID = "petros_quick_pair"
    const val PROMPT_NOTIFICATION_ID = 4310
    const val PROGRESS_NOTIFICATION_ID = 4311
    const val RESULT_NOTIFICATION_ID = 4312
    const val KEY_REPLY = "pair_code_reply"
    const val ACTION_REPLY = "app.petros.call.PAIR_REPLY"

    private const val DEFAULT_PROMPT =
        "Tap \"Pair device with pairing code\" in Wireless debugging, then reply here with its 6-digit code. If it does not connect, include the port too (e.g. 123456 37291)."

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
        }
        manager.createNotificationChannel(channel)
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

    private fun replyAction(ctx: Context): NotificationCompat.Action {
        val replyIntent = Intent(ctx, PairReplyReceiver::class.java).setAction(ACTION_REPLY)
        // Inline reply needs a mutable PendingIntent so the system can fill in the text.
        val pending = PendingIntent.getBroadcast(
            ctx,
            22,
            replyIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
        )
        val remoteInput = RemoteInput.Builder(KEY_REPLY)
            .setLabel("6-digit code")
            .build()
        return NotificationCompat.Action.Builder(R.drawable.ic_launcher, "Enter code", pending)
            .addRemoteInput(remoteInput)
            .setAllowGeneratedReplies(false)
            .build()
    }

    /** Shows the reply notification, e.g. right before opening Wireless debugging settings. */
    fun showPrompt(ctx: Context, message: String = DEFAULT_PROMPT) {
        ensureChannel(ctx)
        val notification = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle("Petros Call · Quick connect")
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openAppIntent(ctx))
            .addAction(replyAction(ctx))
            .build()
        notify(ctx, PROMPT_NOTIFICATION_ID, notification)
    }

    /** Foreground-service notification while pairing is in progress. */
    fun progressNotification(ctx: Context, message: String): android.app.Notification {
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

    private fun notify(ctx: Context, id: Int, notification: android.app.Notification) {
        try {
            NotificationManagerCompat.from(ctx).notify(id, notification)
        } catch (_: SecurityException) {
            /* notifications are not allowed; the app still works with the manual fields */
        }
    }
}
