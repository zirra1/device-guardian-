package com.deviceguardian.agent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Talks to a real Device Guardian server. Skipped unless DG_SERVER and
 * DG_TOKEN are set; the device must have a LOCATE and a LOST_MODE_ON queued
 * (android/scripts/live-test.mjs sets this up and checks the results).
 */
class LiveServerTest {
    private val server = System.getenv("DG_SERVER")
    private val token = System.getenv("DG_TOKEN")

    @Test
    fun `speaks the agent protocol`() {
        assumeTrue("set DG_SERVER and DG_TOKEN to run", server != null && token != null)
        val api = AgentApi(server!!, token!!)

        val before = api.status()
        assertFalse(before.lostMode)

        val commands = api.fetchCommands()
        assertEquals(listOf("LOCATE", "LOST_MODE_ON"), commands.map { it.type })
        assertEquals(emptyList<Command>(), api.fetchCommands()) // handed out once

        val fix = Fix(48.8584, 2.2945, 15f, System.currentTimeMillis())
        api.postResult(commands[0].id, Report.ok(org.json.JSONObject().put("batteryPercent", 77), fix))
        val duplicate = assertThrows(ApiException::class.java) { api.postResult(commands[0].id, Report.ok()) }
        assertEquals(409, duplicate.status)

        val outsideLostMode = assertThrows(ApiException::class.java) { api.postLocation(fix, null) }
        assertEquals(409, outsideLostMode.status)

        val settings = LostSettings.from(commands[1].payload)
        assertEquals(120, settings.intervalSeconds)
        api.postResult(commands[1].id, Report.ok())
        api.postLocation(fix.copy(latitude = 48.86), 64)

        val after = api.status()
        assertTrue(after.lostMode)
        assertEquals("Call me", LostSettings.from(after.lostModeSettings).message)

        val wrongToken = assertThrows(ApiException::class.java) { AgentApi(server, "dg_" + "x".repeat(43)).status() }
        assertEquals(401, wrongToken.status)
    }
}
