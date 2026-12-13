package com.deviceguardian.agent

import org.json.JSONArray
import org.json.JSONObject

/**
 * Remembers the report for each recently run command, keyed by command id.
 *
 * If the agent runs a command but its report never reaches the server (lost
 * signal, app killed), the server hands the command out again a few minutes
 * later. For commands that shouldn't run twice, such as ALARM, the agent
 * then re-sends the saved report instead of running it again.
 *
 * Stored as a JSON array, oldest first; only the newest [MAX_ENTRIES] are kept.
 */
class Journal(serialized: String?) {
    private val entries: MutableList<Pair<String, JSONObject>> = parse(serialized)

    fun get(commandId: String): Report? = entries.lastOrNull { it.first == commandId }?.second?.let {
        try {
            Report.fromJson(it)
        } catch (e: Exception) {
            null
        }
    }

    fun put(commandId: String, report: Report) {
        entries.removeAll { it.first == commandId }
        entries.add(commandId to report.toJson())
        while (entries.size > MAX_ENTRIES) entries.removeAt(0)
    }

    fun size() = entries.size

    fun serialize(): String = JSONArray(entries.map { (id, report) -> JSONObject().put("id", id).put("report", report) }).toString()

    companion object {
        const val MAX_ENTRIES = 50

        private fun parse(serialized: String?): MutableList<Pair<String, JSONObject>> = try {
            val array = JSONArray(serialized ?: "[]")
            (0 until array.length()).map { array.getJSONObject(it) }.map { it.getString("id") to it.getJSONObject("report") }.toMutableList()
        } catch (e: Exception) {
            mutableListOf() // damaged data: start over rather than crash
        }
    }
}
