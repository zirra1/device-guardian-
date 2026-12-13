package com.deviceguardian.agent

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PushConfigTest {
    private val json = JSONObject()
        .put("provider", "fcm")
        .put("projectId", "device-guardian-123")
        .put("applicationId", "1:123456789:android:abcdef0123")
        .put("apiKey", "AIzaSyA-1234567890abcdefghijklmnopq")
        .put("gcmSenderId", "123456789")

    @Test fun parsesTheServersSettings() {
        val config = PushConfig.fromJson(json)!!
        assertEquals("device-guardian-123", config.projectId)
        assertEquals(config, PushConfig.fromJson(config.toJson())) // stored and read back unchanged
    }

    @Test fun noPushWhenAbsentOrOff() {
        assertNull(PushConfig.fromJson(null))
        assertNull(PushConfig.fromJson(JSONObject(json.toString()).put("provider", "other")))
    }

    @Test fun rejectsMalformedValues() {
        assertNull(PushConfig.fromJson(JSONObject(json.toString()).put("applicationId", "1:123:ios:abc")))
        assertNull(PushConfig.fromJson(JSONObject(json.toString()).put("gcmSenderId", "12a")))
        assertNull(PushConfig.fromJson(JSONObject(json.toString()).put("apiKey", "short")))
        assertNull(PushConfig.fromJson(JSONObject(json.toString()).put("projectId", "")))
    }
}
