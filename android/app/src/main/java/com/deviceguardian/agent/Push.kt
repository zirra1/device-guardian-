package com.deviceguardian.agent

import android.content.Context
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.util.concurrent.TimeUnit

/**
 * Optional instant commands through Firebase Cloud Messaging (FCM).
 *
 * Without push the phone checks in every 15 minutes, so a command can take
 * that long to arrive. With push, the server sends a high-priority message
 * the moment you queue a command, and the phone checks in at once.
 *
 * The push only says "check in now". The phone then fetches its commands
 * from your server over HTTPS with its device token, as always. So Google
 * never learns what you asked the phone to do, and a forged push could do
 * nothing more than make the phone ask your server.
 *
 * Firebase is set up here at runtime from the settings the server sends,
 * not from a google-services.json built into the app, so the same APK
 * works with any server, with or without push.
 */
object Push {

    /** Called when the app process starts, so an incoming push finds Firebase ready. */
    fun start(context: Context) {
        AgentState(context).pushConfig?.let { firebase(context, it) }
    }

    /**
     * After each full check: applies the server's push settings and makes sure
     * the server has this phone's current token. Push problems never fail the
     * check-in; the phone just keeps polling and tries again next time.
     */
    fun sync(context: Context, state: AgentState, api: AgentApi, config: PushConfig?) {
        if (config != state.pushConfig) state.setPushConfig(config) // also forgets the sent token
        if (config == null) return
        if (firebase(context, config) == null) return
        val token = try {
            Tasks.await(FirebaseMessaging.getInstance().token, 30, TimeUnit.SECONDS)
        } catch (e: Exception) {
            return // no Google Play services, or offline: polling still works
        }
        if (token != state.sentPushToken) {
            api.setPushToken(token)
            state.recordPushTokenSent(token)
        }
    }

    /** True when push is set up on this phone and the server has its token. */
    fun active(state: AgentState) = state.pushConfig != null && state.sentPushToken != null

    /**
     * The default FirebaseApp, created from `config` if needed. Null if it was
     * already created with other settings (the server's Firebase project
     * changed): the new settings apply when the app process next starts.
     */
    private fun firebase(context: Context, config: PushConfig): FirebaseApp? {
        FirebaseApp.getApps(context).firstOrNull { it.name == FirebaseApp.DEFAULT_APP_NAME }?.let { app ->
            val same = app.options.applicationId == config.applicationId && app.options.projectId == config.projectId
            return app.takeIf { same }
        }
        val options = FirebaseOptions.Builder()
            .setProjectId(config.projectId)
            .setApplicationId(config.applicationId)
            .setApiKey(config.apiKey)
            .setGcmSenderId(config.gcmSenderId)
            .build()
        return FirebaseApp.initializeApp(context.applicationContext, options)
    }
}

/** Receives the server's wake-up pushes and Firebase's token changes. */
class PushService : FirebaseMessagingService() {

    override fun onMessageReceived(message: RemoteMessage) {
        if (message.data["action"] == "check_in" && AgentState(this).isEnrolled) {
            Scheduler.checkNow(this, urgent = true)
        }
    }

    // Firebase replaced the token (rare: e.g. after restoring the phone). The
    // next full check sends it to the server, so start one now.
    override fun onNewToken(token: String) {
        if (AgentState(this).isEnrolled) Scheduler.checkNow(this)
    }
}
