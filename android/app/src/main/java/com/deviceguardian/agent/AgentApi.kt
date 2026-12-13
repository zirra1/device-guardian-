package com.deviceguardian.agent

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** An error answer from the server (4xx/5xx), with its message and code. */
class ApiException(val status: Int, message: String, val code: String? = null) : IOException(message)

/** The agent's status from GET /api/agent/me. */
data class AgentStatus(
    val deviceId: String,
    val deviceName: String,
    val lostMode: Boolean,
    val lostModeSettings: JSONObject?,
    val push: PushConfig? = null,
)

/**
 * Client for the server's agent API. Every request carries the device token.
 * Calls block, so run them off the main thread (the app uses Dispatchers.IO).
 * Built on HttpURLConnection and org.json, both part of Android, to keep the
 * app free of extra networking libraries.
 */
class AgentApi(private val baseUrl: String, private val token: String) {

    fun status(): AgentStatus {
        val body = request("GET", "/api/agent/me")!!
        val device = body.getJSONObject("device")
        return AgentStatus(
            deviceId = device.getString("id"),
            deviceName = device.getString("name"),
            lostMode = device.getBoolean("lostMode"),
            lostModeSettings = body.optJSONObject("lostModeSettings"),
            push = PushConfig.fromJson(body.optJSONObject("push")),
        )
    }

    /** Tells the server this phone's Firebase token, so it can wake the phone; null turns that off. */
    fun setPushToken(pushToken: String?) {
        request("POST", "/api/agent/push-token", JSONObject().put("token", pushToken ?: JSONObject.NULL))
    }

    /** Fetches pending commands. The server marks them DELIVERED as it hands them out. */
    fun fetchCommands(): List<Command> {
        val list = request("GET", "/api/agent/commands")!!.getJSONArray("commands")
        return (0 until list.length()).map { Command.fromJson(list.getJSONObject(it)) }
    }

    fun postResult(commandId: String, report: Report) {
        request("POST", "/api/agent/commands/$commandId/result", report.toJson())
    }

    /** Periodic location in lost mode. The server answers 409 if lost mode is off. */
    fun postLocation(fix: Fix, batteryPercent: Int?) {
        request("POST", "/api/agent/location", fix.toJson().apply { batteryPercent?.let { put("batteryPercent", it) } })
    }

    private fun request(method: String, path: String, body: JSONObject? = null): JSONObject? {
        val conn = URL(baseUrl + path).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = method
            conn.connectTimeout = 15_000
            conn.readTimeout = 20_000
            // Never follow a redirect: it could carry the token to another server.
            conn.instanceFollowRedirects = false
            conn.setRequestProperty("Authorization", "Bearer $token")
            conn.setRequestProperty("Accept", "application/json")
            if (body != null) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { it.write(body.toString().toByteArray()) }
            }

            val status = conn.responseCode
            val stream = if (status < 400) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()

            if (status in 300..399) throw ApiException(status, "The server redirected to another address. Check the server address.")
            if (status >= 400) {
                val error = try {
                    JSONObject(text).optJSONObject("error")
                } catch (e: Exception) {
                    null
                }
                throw ApiException(
                    status,
                    error?.optString("message")?.takeIf { it.isNotEmpty() } ?: "Server answered $status",
                    error?.optString("code")?.takeIf { it.isNotEmpty() },
                )
            }
            return if (text.isBlank()) null else JSONObject(text)
        } finally {
            conn.disconnect()
        }
    }
}
