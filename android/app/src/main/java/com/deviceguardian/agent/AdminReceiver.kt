package com.deviceguardian.agent

import android.app.admin.DeviceAdminReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent

/**
 * The app's device-admin component. Android only grants the powers listed in
 * res/xml/device_admin.xml (lock the screen, wipe the phone), and only after
 * you approve them on Android's own screen. You can remove it again in
 * Settings > Security > Device admin apps.
 */
class AdminReceiver : DeviceAdminReceiver() {
    override fun onDisableRequested(context: Context, intent: Intent): CharSequence =
        "Device Guardian will no longer be able to lock or wipe this phone if it is lost."

    companion object {
        fun component(context: Context) = ComponentName(context, AdminReceiver::class.java)
    }
}
