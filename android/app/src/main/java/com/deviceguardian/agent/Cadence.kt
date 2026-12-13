package com.deviceguardian.agent

import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * How long to wait before the next lost-mode location report.
 *
 * You pick an interval in the dashboard (say 5 minutes). The phone adapts:
 *  - moving (more than ~200 m since the last report): twice as often, so the
 *    trail keeps up; never more than once a minute;
 *  - staying put: the 1st still report keeps the interval, the 2nd doubles
 *    it, the 3rd and later quadruple it: nothing new to learn, so save power;
 *  - battery at or below 20%: half as often; at or below 10%: a quarter.
 *    A phone that reports less often keeps reporting for longer;
 *  - never more than 4 times your interval, whatever the combination.
 *
 * The laptop agent has the same rules in cadence.js.
 */
object Cadence {
    const val MOVED_METERS = 200.0
    private const val MIN_SECONDS = 60

    data class Point(val latitude: Double, val longitude: Double)
    data class Next(val delaySeconds: Int, val stillCount: Int)

    fun next(intervalSeconds: Int, previous: Point?, current: Fix?, batteryPercent: Int?, stillCount: Int): Next {
        var factor = 1.0
        var still = stillCount
        if (current != null) {
            val here = Point(current.latitude, current.longitude)
            val threshold = max(MOVED_METERS, current.accuracyMeters?.toDouble() ?: 0.0) // a vague fix "moving" is noise
            val moved = previous == null || distanceMeters(previous, here) > threshold
            if (moved) {
                still = 0
                factor = if (previous == null) 1.0 else 0.5 // nothing to compare the first report with
            } else {
                still += 1
                factor = 2.0.pow(min(still - 1, 2))
            }
        }
        if (batteryPercent != null) {
            if (batteryPercent <= 10) factor *= 4 else if (batteryPercent <= 20) factor *= 2
        }
        // The server only allows intervals of 60 s or more, so the limits never cross.
        val seconds = (intervalSeconds * factor).coerceIn(MIN_SECONDS.toDouble(), intervalSeconds * 4.0)
        return Next(seconds.roundToInt(), still)
    }

    /** Great-circle distance (haversine formula), in metres. */
    fun distanceMeters(a: Point, b: Point): Double {
        val r = 6_371_000.0
        val dLat = Math.toRadians(b.latitude - a.latitude)
        val dLon = Math.toRadians(b.longitude - a.longitude)
        val h = sin(dLat / 2).pow(2) + cos(Math.toRadians(a.latitude)) * cos(Math.toRadians(b.latitude)) * sin(dLon / 2).pow(2)
        return 2 * r * asin(sqrt(h))
    }
}
