package com.deviceguardian.agent

import android.content.Context
import android.os.BatteryManager

/** The battery level in percent, or null if the phone doesn't say. */
fun batteryPercent(context: Context): Int? =
    context.getSystemService(BatteryManager::class.java)
        ?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        ?.takeIf { it in 0..100 }
