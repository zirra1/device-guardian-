package com.deviceguardian.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Sounds the phone's alarm tone at full alarm volume, even in silent mode
 * (alarms use their own volume), until the time is up or Stop is tapped.
 */
object AlarmPlayer {
    @Volatile
    private var stopSignal: CompletableDeferred<Unit>? = null

    /** The sound to play: the alarm tone, or the ringtone/notification sound as a fallback. */
    fun soundUri(context: Context): Uri? = listOf(
        RingtoneManager.TYPE_ALARM,
        RingtoneManager.TYPE_RINGTONE,
        RingtoneManager.TYPE_NOTIFICATION,
    ).firstNotNullOfOrNull { RingtoneManager.getActualDefaultRingtoneUri(context, it) }
        ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)

    suspend fun play(context: Context, seconds: Int) {
        val audio = context.getSystemService(AudioManager::class.java)
        val stream = AudioManager.STREAM_ALARM
        val previousVolume = audio.getStreamVolume(stream)
        val player = MediaPlayer()
        val stop = CompletableDeferred<Unit>()
        stopSignal = stop
        try {
            try {
                audio.setStreamVolume(stream, audio.getStreamMaxVolume(stream), 0)
            } catch (e: SecurityException) {
                // Some Do Not Disturb setups refuse volume changes; play at the current volume.
            }
            player.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build(),
            )
            player.setDataSource(context, soundUri(context) ?: return)
            player.isLooping = true
            player.prepare()
            player.start()
            Notifications.showAlarm(context)
            withTimeoutOrNull(seconds * 1000L) { stop.await() }
        } finally {
            player.release()
            try {
                audio.setStreamVolume(stream, previousVolume, 0)
            } catch (e: SecurityException) {
                // ignore, as above
            }
            Notifications.cancelAlarm(context)
            stopSignal = null
        }
    }

    fun stop() {
        stopSignal?.complete(Unit)
    }
}

/** The alarm notification's Stop button. */
class StopAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = AlarmPlayer.stop()
}
