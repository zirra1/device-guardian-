package com.deviceguardian.agent

import org.json.JSONObject
import java.time.Instant

/** A command handed out by GET /api/agent/commands. */
data class Command(
    val id: String, // UUID
    val type: String,
    val payload: JSONObject,
    /** 1 on first delivery; higher means the server is re-sending it. */
    val attempt: Int,
) {
    companion object {
        fun fromJson(json: JSONObject) = Command(
            id = json.getString("id"),
            type = json.getString("type"),
            payload = json.optJSONObject("payload") ?: JSONObject(),
            attempt = json.optInt("attempt", 1),
        )
    }
}

/** A location fix, in the shape the server's /location and LOCATE result expect. */
data class Fix(
    val latitude: Double,
    val longitude: Double,
    val accuracyMeters: Float?,
    val capturedAtMillis: Long,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("latitude", latitude)
        .put("longitude", longitude)
        .apply {
            // The server caps accuracy at 100 km; a worse fix is still useful.
            accuracyMeters?.let { put("accuracyMeters", it.toDouble().coerceIn(0.0, 100_000.0)) }
        }
        .put("capturedAt", Instant.ofEpochMilli(capturedAtMillis).toString())

    companion object {
        fun fromJson(json: JSONObject) = Fix(
            latitude = json.getDouble("latitude"),
            longitude = json.getDouble("longitude"),
            accuracyMeters = if (json.has("accuracyMeters")) json.getDouble("accuracyMeters").toFloat() else null,
            capturedAtMillis = Instant.parse(json.getString("capturedAt")).toEpochMilli(),
        )
    }
}

/** What the agent reports for a command: POST /api/agent/commands/:id/result. */
data class Report(
    val succeeded: Boolean,
    val result: JSONObject = JSONObject(),
    val location: Fix? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("status", if (succeeded) "SUCCEEDED" else "FAILED")
        .put("result", result)
        .apply { location?.let { put("location", it.toJson()) } }

    companion object {
        fun ok(result: JSONObject = JSONObject(), location: Fix? = null) = Report(true, result, location)

        /** `error` is a stable code the dashboard can show; `message` is for people. */
        fun failed(error: String, message: String? = null) =
            Report(false, JSONObject().put("error", error).apply { message?.let { put("message", it.take(500)) } })

        fun fromJson(json: JSONObject) = Report(
            succeeded = json.getString("status") == "SUCCEEDED",
            result = json.optJSONObject("result") ?: JSONObject(),
            location = json.optJSONObject("location")?.let(Fix::fromJson),
        )
    }
}

/**
 * The result of running a command: the report to send, plus optional work to
 * do after the report has been sent (sounding the alarm for a few minutes),
 * so the dashboard hears back straight away.
 */
class Outcome(val report: Report, val afterReport: (suspend () -> Unit)? = null)
