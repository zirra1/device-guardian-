package com.deviceguardian.agent

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ModelTest {
    @Test
    fun `fix serializes in the server's format`() {
        val json = Fix(48.8584, 2.2945, 12.5f, 1_765_000_000_000).toJson()
        assertEquals(48.8584, json.getDouble("latitude"), 0.0)
        assertEquals(2.2945, json.getDouble("longitude"), 0.0)
        assertEquals(12.5, json.getDouble("accuracyMeters"), 0.0)
        assertEquals("2025-12-06T05:46:40Z", json.getString("capturedAt"))
    }

    @Test
    fun `fix caps accuracy at the server's limit and omits it when unknown`() {
        assertEquals(100_000.0, Fix(0.0, 0.0, 250_000f, 0).toJson().getDouble("accuracyMeters"), 0.0)
        assertFalse(Fix(0.0, 0.0, null, 0).toJson().has("accuracyMeters"))
    }

    @Test
    fun `report round-trips through JSON`() {
        val report = Report.ok(JSONObject().put("batteryPercent", 80), Fix(1.0, 2.0, 3f, 1_000))
        val back = Report.fromJson(JSONObject(report.toJson().toString()))
        assertTrue(back.succeeded)
        assertEquals(80, back.result.getInt("batteryPercent"))
        assertEquals(report.location, back.location)
    }

    @Test
    fun `failed report carries an error code and a short message`() {
        val json = Report.failed("location_off", "x".repeat(900)).toJson()
        assertEquals("FAILED", json.getString("status"))
        assertEquals("location_off", json.getJSONObject("result").getString("error"))
        assertEquals(500, json.getJSONObject("result").getString("message").length)
        assertFalse(json.has("location"))
    }

    @Test
    fun `command parsing tolerates a missing payload`() {
        val cmd = Command.fromJson(JSONObject("""{"id":"9b2f6c1e-0d4a-4c5e-8f00-1a2b3c4d5e6f","type":"LOCATE","payload":null,"attempt":2}"""))
        assertEquals("9b2f6c1e-0d4a-4c5e-8f00-1a2b3c4d5e6f", cmd.id)
        assertEquals("LOCATE", cmd.type)
        assertEquals(0, cmd.payload.length())
        assertEquals(2, cmd.attempt)
    }

    @Test
    fun `lost settings apply the server's defaults and limits`() {
        assertEquals(LostSettings(null, null, 300), LostSettings.from(null))
        val s = LostSettings.from(JSONObject().put("message", "Reward").put("contactPhone", " ").put("locationIntervalSeconds", 5))
        assertEquals("Reward", s.message)
        assertNull(s.contactPhone)
        assertEquals(60, s.intervalSeconds)
    }
}
