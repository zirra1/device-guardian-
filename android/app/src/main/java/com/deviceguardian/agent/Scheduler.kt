package com.deviceguardian.agent

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.workDataOf
import java.util.concurrent.TimeUnit

/** Schedules the background check-ins (see AgentWorker). */
object Scheduler {
    const val PERIODIC = "check-in"
    const val CHECK_NOW = "check-now"
    const val LOST_TICK = "lost-tick"

    private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    /** The regular 15-minute check-in. KEEP: calling it again doesn't reset the timer. */
    fun start(context: Context) {
        val request = PeriodicWorkRequestBuilder<AgentWorker>(15, TimeUnit.MINUTES)
            .setConstraints(online)
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, request)
    }

    /**
     * A check-in as soon as possible. `urgent` (a wake-up push) asks Android to
     * run it right away even if the app is in the background: an "expedited"
     * job, which high-priority pushes are allowed to start. If the app's quota
     * for those is used up, it runs as normal work instead.
     */
    fun checkNow(context: Context, urgent: Boolean = false) {
        val request = OneTimeWorkRequestBuilder<AgentWorker>()
            .setConstraints(online)
            .apply { if (urgent) setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST) }
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(CHECK_NOW, ExistingWorkPolicy.REPLACE, request)
    }

    /** Keeps the lost-mode chain going, or stops it, after a successful check-in. */
    fun afterCheckIn(context: Context, state: AgentState, lostTick: Boolean) {
        val work = WorkManager.getInstance(context)
        if (state.lostMode) {
            val next = OneTimeWorkRequestBuilder<AgentWorker>()
                .setInitialDelay(state.locationDelaySeconds.toLong(), TimeUnit.SECONDS) // adaptive, see Cadence
                .setInputData(workDataOf(AgentWorker.KEY_LOST_TICK to true))
                .setConstraints(online)
                .setBackoffCriteria(BackoffPolicy.LINEAR, 60, TimeUnit.SECONDS)
                .build()
            // From inside a tick, append the next one (replacing the running work
            // would cancel it). From anywhere else, start a chain only if none exists.
            val policy = if (lostTick) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.KEEP
            work.enqueueUniqueWork(LOST_TICK, policy, next)
        } else if (!lostTick) {
            work.cancelUniqueWork(LOST_TICK)
        }
        // When a tick finds lost mode off, it just doesn't schedule another one.
    }

    fun stopAll(context: Context) {
        val work = WorkManager.getInstance(context)
        listOf(PERIODIC, CHECK_NOW, LOST_TICK).forEach(work::cancelUniqueWork)
    }
}
