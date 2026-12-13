package com.deviceguardian.agent

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.CancellationSignal
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

/**
 * Gets one fresh location fix using Android's own LocationManager (no Google
 * Play services needed, so it also works on phones without them).
 */
class LocationFinder(private val context: Context) {

    /** Why no location could be taken; `code` is reported to the dashboard. */
    class Unavailable(val code: String, message: String) : Exception(message)

    private val manager = context.getSystemService(LocationManager::class.java)

    fun hasForegroundPermission() =
        granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION)

    /** Android 10+ needs "Allow all the time" for location while the app isn't on screen. */
    fun hasBackgroundPermission() =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION)

    private fun granted(permission: String) =
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

    fun checkAccess() {
        if (!hasForegroundPermission()) {
            throw Unavailable("location_permission_missing", "Location permission isn't granted on the phone")
        }
        if (!hasBackgroundPermission()) {
            throw Unavailable("background_location_not_allowed", "Location isn't set to \"Allow all the time\" on the phone")
        }
        if (!LocationManagerCompat.isLocationEnabled(manager)) {
            throw Unavailable("location_off", "Location is turned off on the phone")
        }
    }

    /**
     * Asks every available location source for a fix and keeps the most
     * accurate one. Falls back to a fix from the last 10 minutes if nothing
     * answers in time (e.g. GPS indoors with no network location).
     */
    @SuppressLint("MissingPermission") // checked in checkAccess()
    suspend fun currentFix(timeoutMs: Long = 30_000): Fix {
        checkAccess()
        val providers =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && manager.hasProvider(LocationManager.FUSED_PROVIDER)) {
                listOf(LocationManager.FUSED_PROVIDER)
            } else {
                listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).filter { manager.isProviderEnabled(it) }
            }

        val fixes = coroutineScope {
            providers.map { provider -> async { withTimeoutOrNull(timeoutMs) { single(provider) } } }.awaitAll()
        }.filterNotNull()

        val best = fixes.minByOrNull { if (it.hasAccuracy()) it.accuracy else Float.MAX_VALUE }
            ?: providers.mapNotNull { manager.getLastKnownLocation(it) }
                .filter { System.currentTimeMillis() - it.time < 10 * 60_000 }
                .maxByOrNull { it.time }
            ?: throw Unavailable("no_fix", "The phone couldn't get a location fix in ${timeoutMs / 1000} seconds")

        return Fix(best.latitude, best.longitude, if (best.hasAccuracy()) best.accuracy else null, best.time)
    }

    @SuppressLint("MissingPermission")
    private suspend fun single(provider: String): Location? = suspendCancellableCoroutine { cont ->
        val signal = CancellationSignal()
        cont.invokeOnCancellation { signal.cancel() }
        LocationManagerCompat.getCurrentLocation(manager, provider, signal, ContextCompat.getMainExecutor(context)) { location ->
            if (cont.isActive) cont.resume(location)
        }
    }
}
