package com.deviceguardian.agent

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.ForegroundInfo
import androidx.work.WorkerParameters
import java.io.IOException

/**
 * Runs a check-in in the background. WorkManager starts it every 15 minutes
 * (the shortest interval Android allows for periodic work), when you tap
 * "Check now", and at the lost-mode interval while lost mode is on. It keeps
 * the schedule across reboots and app updates by itself.
 */
class AgentWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val context = applicationContext
        val state = AgentState(context)
        if (!state.isEnrolled) return Result.success()
        val lostTick = inputData.getBoolean(KEY_LOST_TICK, false)

        val afterReports = try {
            AgentRunner.run(context, fullCheck = !lostTick)
        } catch (e: ApiException) {
            if (e.status == 401) {
                // The token was revoked in the dashboard: stop for good.
                state.markRevoked()
                Scheduler.stopAll(context)
                Notifications.cancelAll(context)
                Notifications.showRemoved(context)
                return Result.success()
            }
            state.recordError(e.message)
            return retryIfLostTick(lostTick)
        } catch (e: IOException) {
            state.recordError("Can't reach the server: ${e.message ?: e.javaClass.simpleName}")
            return retryIfLostTick(lostTick)
        } catch (e: Exception) {
            state.recordError(e.toString())
            return retryIfLostTick(lostTick)
        }

        Scheduler.afterCheckIn(context, state, lostTick)
        afterReports.forEach { it() }
        return Result.success()
    }

    // Before Android 12, an expedited check-in (from a push) runs as a short
    // foreground service, which must show a notification while it runs.
    override suspend fun getForegroundInfo() = ForegroundInfo(Notifications.ID_CHECKING_IN, Notifications.checkingIn(applicationContext))

    // A lost-mode tick retries (with back-off) so the location reports keep
    // coming once the network is back. The regular check simply waits for
    // its next 15-minute slot.
    private fun retryIfLostTick(lostTick: Boolean) = if (lostTick) Result.retry() else Result.success()

    companion object {
        const val KEY_LOST_TICK = "lostTick"
    }
}
