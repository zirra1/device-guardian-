package com.deviceguardian.agent

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * One check-in with the server:
 *  1. fetch pending commands, run each one, report the result;
 *  2. on a full check (not a lost-mode tick), sync lost mode with the server;
 *  3. in lost mode, send a location if one is due.
 *
 * A Mutex makes sure only one check-in runs at a time, even if the regular
 * check and a lost-mode tick start together. Returns the work to do after
 * the reports are sent (e.g. sounding the alarm), so the caller can run it
 * without holding the lock.
 */
object AgentRunner {
    private val mutex = Mutex()

    /** Safe to run again if the server re-sends them, so no saved report is used. */
    private val REPEATABLE = setOf("LOCATE", "LOCK", "LOST_MODE_ON", "LOST_MODE_OFF")

    suspend fun run(context: Context, fullCheck: Boolean): List<suspend () -> Unit> = withContext(Dispatchers.IO) {
        mutex.withLock {
            val state = AgentState(context)
            val api = state.api() ?: return@withLock emptyList()
            val executor = CommandExecutor(context, state)
            val afterReports = mutableListOf<suspend () -> Unit>()

            for (command in api.fetchCommands()) {
                val saved = if (command.type in REPEATABLE) null else state.journal().get(command.id)
                val outcome = if (saved != null) {
                    Outcome(saved) // re-sent by the server: report again, don't run again
                } else {
                    executor.execute(command).also { state.saveReport(command.id, it.report) }
                }
                try {
                    api.postResult(command.id, outcome.report)
                } catch (e: ApiException) {
                    // 404/409: cancelled, expired or already recorded. 400: the server
                    // rejected the report; it will re-send the command, up to 3 times.
                    if (e.status !in setOf(400, 404, 409)) throw e
                }
                outcome.afterReport?.let(afterReports::add)
            }

            if (fullCheck) {
                val status = api.status()
                syncWithServer(context, state, status)
                Push.sync(context, state, api, status.push)
            }
            if (state.lostMode && state.locationDue()) sendLocation(context, state, api)
            state.recordContact()
            afterReports
        }
    }

    /** The server is the source of truth for lost mode (e.g. after a reinstall or a missed command). */
    private fun syncWithServer(context: Context, state: AgentState, status: AgentStatus) {
        state.updateDeviceName(status.deviceName)
        if (status.lostMode && !state.lostMode) {
            val settings = LostSettings.from(status.lostModeSettings)
            state.setLostMode(settings)
            Notifications.showLost(context, settings)
        } else if (!status.lostMode && state.lostMode) {
            state.clearLostMode()
            Notifications.cancelLost(context)
        }
    }

    private suspend fun sendLocation(context: Context, state: AgentState, api: AgentApi) {
        Notifications.showLost(context, state.lostSettings) // put it back if it was swiped away
        state.recordLocationAttempt()
        val fix = try {
            LocationFinder(context).currentFix()
        } catch (e: LocationFinder.Unavailable) {
            state.recordError(e.message)
            null
        }
        val battery = batteryPercent(context)
        val next = Cadence.next(state.lostSettings.intervalSeconds, state.lastFix, fix, battery, state.stillCount)
        if (fix != null) {
            try {
                api.postLocation(fix, battery)
            } catch (e: ApiException) {
                if (e.status != 409) throw e
                // 409: the server says lost mode is off; follow it.
                state.clearLostMode()
                Notifications.cancelLost(context)
                return
            }
        }
        state.setLocationSchedule(next, fix)
    }
}
