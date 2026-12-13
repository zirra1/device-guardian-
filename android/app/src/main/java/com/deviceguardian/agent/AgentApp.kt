package com.deviceguardian.agent

import android.app.Application

class AgentApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Notifications.createChannels(this)
        if (AgentState(this).isEnrolled) {
            Scheduler.start(this) // no-op if already scheduled
            Push.start(this)
        }
    }
}
