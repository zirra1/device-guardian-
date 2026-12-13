package com.deviceguardian.agent

import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/** All the notifications the agent shows. */
object Notifications {
    private const val CHANNEL_LOST = "lost"
    private const val CHANNEL_ALARM = "alarm"
    private const val CHANNEL_STATUS = "status"

    private const val ID_LOST = 1
    private const val ID_LOCK = 2
    private const val ID_ALARM = 3
    private const val ID_REMOVED = 4
    const val ID_CHECKING_IN = 5

    fun createChannels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannels(
            listOf(
                NotificationChannel(CHANNEL_LOST, "Lost mode and lock messages", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "The message for whoever finds this phone. Shown on the lock screen."
                    lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                },
                NotificationChannel(CHANNEL_ALARM, "Alarm", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "Shown while the alarm sounds, with a Stop button."
                    setSound(null, null) // the alarm plays its own sound
                },
                NotificationChannel(CHANNEL_STATUS, "Status", NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = "Changes to this phone's enrollment."
                },
            ),
        )
    }

    fun enabled(context: Context) = NotificationManagerCompat.from(context).areNotificationsEnabled()

    /** The lost-mode message. VISIBILITY_PUBLIC: readable without unlocking. */
    fun showLost(context: Context, settings: LostSettings) {
        val text = listOfNotNull(
            settings.message,
            settings.contactPhone?.let { "Please call $it" },
        ).joinToString("\n").ifEmpty { "Please contact the owner." }
        notify(
            context,
            ID_LOST,
            NotificationCompat.Builder(context, CHANNEL_LOST)
                .setSmallIcon(R.drawable.ic_shield)
                .setContentTitle("This phone is lost")
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setOngoing(true)
                .setContentIntent(openApp(context)),
        )
    }

    fun cancelLost(context: Context) = NotificationManagerCompat.from(context).cancel(ID_LOST)

    /** The message sent with LOCK, shown on the lock screen. */
    fun showLockMessage(context: Context, message: String?, contactPhone: String?) {
        val text = listOfNotNull(message, contactPhone?.let { "Please call $it" }).joinToString("\n")
        notify(
            context,
            ID_LOCK,
            NotificationCompat.Builder(context, CHANNEL_LOST)
                .setSmallIcon(R.drawable.ic_shield)
                .setContentTitle("Message from the owner")
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setPriority(NotificationCompat.PRIORITY_HIGH),
        )
    }

    fun showAlarm(context: Context) {
        val stop = PendingIntent.getBroadcast(
            context,
            0,
            Intent(context, StopAlarmReceiver::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        notify(
            context,
            ID_ALARM,
            NotificationCompat.Builder(context, CHANNEL_ALARM)
                .setSmallIcon(R.drawable.ic_shield)
                .setContentTitle("Device Guardian alarm")
                .setContentText("Your phone is ringing because its owner asked it to.")
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setOngoing(true)
                .addAction(0, "Stop", stop),
        )
    }

    fun cancelAlarm(context: Context) = NotificationManagerCompat.from(context).cancel(ID_ALARM)

    fun showRemoved(context: Context) {
        notify(
            context,
            ID_REMOVED,
            NotificationCompat.Builder(context, CHANNEL_STATUS)
                .setSmallIcon(R.drawable.ic_shield)
                .setContentTitle("Device Guardian stopped")
                .setContentText("This phone was removed from your account in the dashboard.")
                .setContentIntent(openApp(context))
                .setAutoCancel(true),
        )
    }

    /** Shown only while an urgent check-in runs on Android 11 and older (see AgentWorker). */
    fun checkingIn(context: Context) = NotificationCompat.Builder(context, CHANNEL_STATUS)
        .setSmallIcon(R.drawable.ic_shield)
        .setContentTitle("Checking in with Device Guardian")
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setSilent(true)
        .build()

    fun cancelAll(context: Context) = NotificationManagerCompat.from(context).cancelAll()

    private fun openApp(context: Context) = PendingIntent.getActivity(
        context,
        0,
        Intent(context, MainActivity::class.java),
        PendingIntent.FLAG_IMMUTABLE,
    )

    // Without the notification permission (Android 13+) Android drops the
    // notification; the app shows the missing permission on its main screen.
    @SuppressLint("MissingPermission")
    private fun notify(context: Context, id: Int, builder: NotificationCompat.Builder) {
        if (enabled(context)) NotificationManagerCompat.from(context).notify(id, builder.build())
    }
}
