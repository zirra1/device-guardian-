package com.deviceguardian.agent

import android.app.admin.DeviceAdminInfo
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.os.BatteryManager
import android.os.Build
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import kotlin.concurrent.thread

/** Carries out one command on the phone and says how it went. Never throws. */
class CommandExecutor(private val context: Context, private val state: AgentState) {
    private val policy = context.getSystemService(DevicePolicyManager::class.java)
    private val admin = AdminReceiver.component(context)

    suspend fun execute(command: Command): Outcome = try {
        when (command.type) {
            "LOCATE" -> locate()
            "ALARM" -> alarm(command.payload)
            "LOCK" -> lock(command.payload)
            "LOST_MODE_ON" -> lostModeOn(command.payload)
            "LOST_MODE_OFF" -> lostModeOff()
            "WIPE" -> wipe()
            else -> Outcome(Report.failed("unsupported_command", "This app version doesn't support ${command.type}"))
        }
    } catch (e: LocationFinder.Unavailable) {
        Outcome(Report.failed(e.code, e.message))
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Outcome(Report.failed("agent_error", e.toString()))
    }

    private suspend fun locate(): Outcome {
        val fix = LocationFinder(context).currentFix()
        return Outcome(Report.ok(JSONObject().put("batteryPercent", batteryPercent()), fix))
    }

    /** Reported straight away; the sound then plays for the requested time. */
    private fun alarm(payload: JSONObject): Outcome {
        // Background work may run for up to 10 minutes, so cap the alarm at 9.
        val seconds = payload.optInt("durationSeconds", 60).coerceIn(5, MAX_ALARM_SECONDS)
        AlarmPlayer.soundUri(context) ?: return Outcome(Report.failed("no_alarm_sound", "The phone has no alarm sound"))
        return Outcome(Report.ok(JSONObject().put("durationSeconds", seconds))) { AlarmPlayer.play(context, seconds) }
    }

    private fun lock(payload: JSONObject): Outcome {
        if (!policy.isAdminActive(admin)) return noAdmin()
        val message = payload.optString("message").takeIf { it.isNotBlank() }
        val phone = payload.optString("contactPhone").takeIf { it.isNotBlank() }
        if (message != null || phone != null) Notifications.showLockMessage(context, message, phone)
        policy.lockNow()
        return Outcome(Report.ok(JSONObject().put("messageShown", (message != null || phone != null) && Notifications.enabled(context))))
    }

    private fun lostModeOn(payload: JSONObject): Outcome {
        val settings = LostSettings.from(payload)
        state.setLostMode(settings)
        Notifications.showLost(context, settings)
        // Lost mode still turns on, but the owner should know what won't work.
        val warnings = JSONArray()
        if (!LocationFinder(context).hasBackgroundPermission()) warnings.put("background_location_not_allowed")
        if (!Notifications.enabled(context)) warnings.put("notifications_disabled")
        return Outcome(Report.ok(JSONObject().put("intervalSeconds", settings.intervalSeconds).put("warnings", warnings)))
    }

    private fun lostModeOff(): Outcome {
        state.clearLostMode()
        Notifications.cancelLost(context)
        return Outcome(Report.ok())
    }

    /**
     * Factory reset. A successful wipe call doesn't return (the phone reboots
     * into recovery), so the wipe starts on its own thread. If Android refuses
     * it, it does so at once: an error within 2 seconds is reported as FAILED;
     * otherwise the wipe is under way and SUCCEEDED is sent while the phone
     * shuts down. That report can be lost if the phone is faster than the
     * network; the dashboard then shows the command as unanswered.
     */
    private suspend fun wipe(): Outcome {
        if (!policy.isAdminActive(admin) || !policy.hasGrantedPolicy(admin, DeviceAdminInfo.USES_POLICY_WIPE_DATA)) return noAdmin()
        val refused = CompletableDeferred<Throwable?>()
        thread(name = "wipe") {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                    try {
                        policy.wipeDevice(0)
                    } catch (e: SecurityException) {
                        policy.wipeData(0)
                    }
                } else {
                    policy.wipeData(0)
                }
                refused.complete(null)
            } catch (t: Throwable) {
                refused.complete(t)
            }
        }
        val error = withTimeoutOrNull(2_000) { refused.await() }
        return if (error != null) {
            Outcome(Report.failed("wipe_refused", error.message ?: error.toString()))
        } else {
            Outcome(Report.ok(JSONObject().put("wipeStarted", true)))
        }
    }

    private fun noAdmin() = Outcome(
        Report.failed("device_admin_not_active", "Device admin isn't turned on for Device Guardian on the phone"),
    )

    private fun batteryPercent(): Int =
        context.getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)

    companion object {
        const val MAX_ALARM_SECONDS = 540
    }
}
