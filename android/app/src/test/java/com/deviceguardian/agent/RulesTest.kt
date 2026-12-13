package com.deviceguardian.agent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class RulesTest {
    private val token = "dg_" + "A".repeat(40) + "_-9"

    @Test
    fun `accepts only well-formed device tokens`() {
        assertTrue(Rules.isDeviceToken(token))
        assertFalse(Rules.isDeviceToken(token.drop(1)))
        assertFalse(Rules.isDeviceToken(token + "x"))
        assertFalse(Rules.isDeviceToken("dg_" + "!".repeat(43)))
    }

    @Test
    fun `normalizes server addresses`() {
        assertEquals("https://guardian.example.com", Rules.normalizeServer("  https://guardian.example.com/// ", allowHttp = false))
        assertEquals("https://example.com/guardian", Rules.normalizeServer("https://example.com/guardian/", allowHttp = false))
        assertEquals("http://192.168.1.20:3000", Rules.normalizeServer("http://192.168.1.20:3000", allowHttp = true))
    }

    @Test
    fun `refuses plain http in release builds and odd addresses`() {
        assertThrows(IllegalArgumentException::class.java) { Rules.normalizeServer("http://192.168.1.20:3000", allowHttp = false) }
        assertThrows(IllegalArgumentException::class.java) { Rules.normalizeServer("guardian.example.com", allowHttp = true) }
        assertThrows(IllegalArgumentException::class.java) { Rules.normalizeServer("ftp://example.com", allowHttp = true) }
        assertThrows(IllegalArgumentException::class.java) { Rules.normalizeServer("https://example.com/?x=1", allowHttp = true) }
        assertThrows(IllegalArgumentException::class.java) { Rules.normalizeServer("https://me@example.com", allowHttp = true) }
        assertThrows(IllegalArgumentException::class.java) { Rules.normalizeServer("https://", allowHttp = true) }
    }

    @Test
    fun `parses the dashboard's enrollment link`() {
        val link = Rules.parseEnrollLink("deviceguardian://enroll?server=http%3A%2F%2F192.168.1.20%3A3000&token=$token")
        assertEquals(Rules.EnrollLink("http://192.168.1.20:3000", token), link)
    }

    @Test
    fun `ignores other links and bad tokens`() {
        assertNull(Rules.parseEnrollLink("https://enroll?server=x&token=$token"))
        assertNull(Rules.parseEnrollLink("deviceguardian://other?server=x&token=$token"))
        assertNull(Rules.parseEnrollLink("deviceguardian://enroll?server=x&token=dg_short"))
        assertNull(Rules.parseEnrollLink("deviceguardian://enroll?token=$token"))
        assertNull(Rules.parseEnrollLink("not a link"))
    }
}
