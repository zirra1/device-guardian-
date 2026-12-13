package com.deviceguardian.agent

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import org.json.JSONObject

/** Lost-mode settings, from the LOST_MODE_ON payload. */
data class LostSettings(val message: String?, val contactPhone: String?, val intervalSeconds: Int) {
    companion object {
        fun from(payload: JSONObject?) = LostSettings(
            message = payload?.optString("message")?.takeIf { it.isNotBlank() },
            contactPhone = payload?.optString("contactPhone")?.takeIf { it.isNotBlank() },
            intervalSeconds = (payload?.optInt("locationIntervalSeconds", 300) ?: 300).coerceIn(60, 3600),
        )
    }
}

/**
 * Everything the agent remembers, in the app's private SharedPreferences
 * (readable only by this app). The device token is stored encrypted.
 */
class AgentState(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("agent", Context.MODE_PRIVATE)

    val serverUrl: String? get() = prefs.getString("serverUrl", null)
    val deviceName: String? get() = prefs.getString("deviceName", null)

    /** The decrypted token, or null if not enrolled (or the key was lost). */
    val token: String?
        get() = prefs.getString("token", null)?.let {
            try {
                TokenCipher.decrypt(it)
            } catch (e: Exception) {
                null
            }
        }

    val isEnrolled: Boolean get() = serverUrl != null && token != null

    /** True after the server refused the token (the device was revoked in the dashboard). */
    val wasRevoked: Boolean get() = prefs.getBoolean("revoked", false)

    fun api(): AgentApi? {
        val server = serverUrl ?: return null
        val token = token ?: return null
        return AgentApi(server, token)
    }

    fun enroll(server: String, token: String, status: AgentStatus) {
        prefs.edit(commit = true) {
            clear()
            putString("serverUrl", server)
            putString("token", TokenCipher.encrypt(token))
            putString("deviceName", status.deviceName)
        }
    }

    fun updateDeviceName(name: String) = prefs.edit { putString("deviceName", name) }

    fun markRevoked() {
        val name = deviceName
        prefs.edit(commit = true) {
            clear()
            putBoolean("revoked", true)
            putString("deviceName", name)
        }
    }

    fun clear() = prefs.edit(commit = true) { clear() }

    // --- Lost mode ---

    val lostMode: Boolean get() = prefs.getBoolean("lostMode", false)

    val lostSettings: LostSettings
        get() = LostSettings(
            message = prefs.getString("lostMessage", null),
            contactPhone = prefs.getString("lostPhone", null),
            intervalSeconds = prefs.getInt("lostInterval", 300),
        )

    fun setLostMode(settings: LostSettings) = prefs.edit(commit = true) {
        putBoolean("lostMode", true)
        putString("lostMessage", settings.message)
        putString("lostPhone", settings.contactPhone)
        putInt("lostInterval", settings.intervalSeconds)
        putLong("lastLocationAt", 0) // report a location straight away
        resetLocationSchedule()
    }

    fun clearLostMode() = prefs.edit(commit = true) {
        putBoolean("lostMode", false)
        remove("lostMessage")
        remove("lostPhone")
        remove("lostInterval")
        resetLocationSchedule()
    }

    /** Seconds until the next lost-mode report: the adaptive delay from Cadence. */
    val locationDelaySeconds: Int get() = prefs.getInt("locationDelay", lostSettings.intervalSeconds)
    val stillCount: Int get() = prefs.getInt("stillCount", 0)
    val lastFix: Cadence.Point?
        get() = if (prefs.contains("lastFixLat")) {
            Cadence.Point(
                Double.fromBits(prefs.getLong("lastFixLat", 0)),
                Double.fromBits(prefs.getLong("lastFixLon", 0)),
            )
        } else {
            null
        }

    /** A location is due once the delay has (nearly) passed since the last attempt. */
    fun locationDue(now: Long = System.currentTimeMillis()): Boolean =
        now - prefs.getLong("lastLocationAt", 0) >= locationDelaySeconds * 900L

    fun recordLocationAttempt() = prefs.edit { putLong("lastLocationAt", System.currentTimeMillis()) }

    fun setLocationSchedule(next: Cadence.Next, fix: Fix?) = prefs.edit {
        putInt("locationDelay", next.delaySeconds)
        putInt("stillCount", next.stillCount)
        if (fix != null) {
            // SharedPreferences has no Double: store the exact bits in a Long.
            putLong("lastFixLat", fix.latitude.toRawBits())
            putLong("lastFixLon", fix.longitude.toRawBits())
        }
    }

    private fun SharedPreferences.Editor.resetLocationSchedule() {
        remove("locationDelay")
        remove("stillCount")
        remove("lastFixLat")
        remove("lastFixLon")
    }

    // --- Push (see Push) ---

    val pushConfig: PushConfig?
        get() = prefs.getString("pushConfig", null)?.let { PushConfig.fromJson(JSONObject(it)) }

    /** The Firebase token the server last accepted from this phone. */
    val sentPushToken: String? get() = prefs.getString("sentPushToken", null)

    fun setPushConfig(config: PushConfig?) = prefs.edit(commit = true) {
        if (config == null) remove("pushConfig") else putString("pushConfig", config.toJson().toString())
        remove("sentPushToken")
    }

    fun recordPushTokenSent(token: String?) = prefs.edit { putString("sentPushToken", token) }

    // --- Health shown in the app ---

    val lastContactAt: Long get() = prefs.getLong("lastContactAt", 0)
    val lastError: String? get() = prefs.getString("lastError", null)

    fun recordContact() = prefs.edit {
        putLong("lastContactAt", System.currentTimeMillis())
        remove("lastError")
    }

    fun recordError(message: String?) = prefs.edit { putString("lastError", message ?: "Unknown error") }

    // --- Journal of command reports (see Journal) ---

    fun journal() = Journal(prefs.getString("journal", null))

    /** Saved synchronously, before the report is sent, so it survives the app being killed. */
    fun saveReport(commandId: String, report: Report) {
        val journal = journal().apply { put(commandId, report) }
        prefs.edit(commit = true) { putString("journal", journal.serialize()) }
    }
}
