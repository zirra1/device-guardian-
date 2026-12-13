package com.deviceguardian.agent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class CadenceTest {
    private val home = Cadence.Point(51.5007, -0.1246)
    private fun fix(lat: Double, lon: Double, accuracy: Float? = 10f) = Fix(lat, lon, accuracy, 0L)
    private val nearby = fix(51.5008, -0.1247) // ~13 m away
    private val far = fix(51.5100, -0.1246) // ~1 km north

    @Test fun measuresDistances() {
        assertTrue(abs(Cadence.distanceMeters(home, Cadence.Point(51.5100, -0.1246)) - 1034) < 5)
    }

    @Test fun firstReportKeepsTheInterval() {
        assertEquals(Cadence.Next(300, 0), Cadence.next(300, null, nearby, null, 0))
    }

    @Test fun movingReportsTwiceAsOftenButNotUnderAMinute() {
        assertEquals(Cadence.Next(150, 0), Cadence.next(300, home, far, null, 3))
        assertEquals(60, Cadence.next(60, home, far, null, 0).delaySeconds)
    }

    @Test fun stillBacksOffOneTwoFourTimes() {
        var still = 0
        val delays = (1..4).map { Cadence.next(300, home, nearby, null, still).also { n -> still = n.stillCount }.delaySeconds }
        assertEquals(listOf(300, 600, 1200, 1200), delays)
    }

    @Test fun vagueFixIsNotMoving() {
        assertEquals(1, Cadence.next(300, home, fix(51.5100, -0.1246, 2000f), null, 0).stillCount)
    }

    @Test fun lowBatteryReportsLessOftenCappedAtFourTimes() {
        assertEquals(600, Cadence.next(300, null, nearby, 15, 0).delaySeconds)
        assertEquals(1200, Cadence.next(300, null, nearby, 8, 0).delaySeconds)
        assertEquals(1200, Cadence.next(300, home, nearby, 8, 5).delaySeconds)
        assertEquals(300, Cadence.next(300, home, far, 15, 0).delaySeconds) // moving and low
    }

    @Test fun noFixUsesTheIntervalAdjustedForBattery() {
        assertEquals(Cadence.Next(300, 2), Cadence.next(300, home, null, null, 2))
        assertEquals(1200, Cadence.next(300, home, null, 5, 0).delaySeconds)
    }
}
