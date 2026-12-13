package com.deviceguardian.agent

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class JournalTest {
    @Test
    fun `remembers reports across saves`() {
        val journal = Journal(null)
        journal.put("c5", Report.ok(JSONObject().put("durationSeconds", 60)))
        val restored = Journal(journal.serialize())
        assertEquals(60, restored.get("c5")!!.result.getInt("durationSeconds"))
        assertNull(restored.get("c6"))
    }

    @Test
    fun `keeps only the newest entries`() {
        val journal = Journal(null)
        (1..Journal.MAX_ENTRIES + 10).forEach { journal.put("c$it", Report.ok()) }
        assertEquals(Journal.MAX_ENTRIES, journal.size())
        assertNull(journal.get("c10"))
        assertNotNull(journal.get("c11"))
        assertNotNull(journal.get("c${Journal.MAX_ENTRIES + 10}"))
    }

    @Test
    fun `saving a command again replaces its entry`() {
        val journal = Journal(null)
        journal.put("a", Report.failed("x"))
        journal.put("a", Report.ok())
        assertEquals(1, journal.size())
        assertEquals(true, journal.get("a")!!.succeeded)
    }

    @Test
    fun `starts empty if the stored data is damaged`() {
        assertEquals(0, Journal("{not json").size())
    }
}
