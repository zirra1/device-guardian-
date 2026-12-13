package com.deviceguardian.agent

import java.net.URI
import java.net.URLDecoder

/** Input checks shared by the enrollment screen and the QR-code link. */
object Rules {
    private val TOKEN = Regex("^dg_[A-Za-z0-9_-]{43}$")

    fun isDeviceToken(value: String) = TOKEN.matches(value)

    /**
     * Cleans up a server address typed by the user: trims it, drops trailing
     * slashes, and refuses anything that isn't a plain http(s) address.
     * `allowHttp` is true only in debug builds: a release build sends the
     * device token over HTTPS only.
     */
    fun normalizeServer(input: String, allowHttp: Boolean): String {
        val trimmed = input.trim().trimEnd('/')
        val uri = try {
            URI(trimmed)
        } catch (e: Exception) {
            throw IllegalArgumentException("That isn't a valid address")
        }
        val scheme = uri.scheme?.lowercase()
        require(scheme == "https" || scheme == "http") { "The address must start with https://" }
        require(!uri.host.isNullOrEmpty()) { "The address needs a host name, e.g. https://guardian.example.com" }
        require(uri.rawQuery == null && uri.rawFragment == null && uri.rawUserInfo == null) {
            "Use just the server address, without ?, # or a user name"
        }
        require(scheme == "https" || allowHttp) {
            "Use https://. Plain http:// would send the device token unencrypted."
        }
        return trimmed
    }

    data class EnrollLink(val server: String, val token: String)

    /** Parses deviceguardian://enroll?server=...&token=... (from the dashboard's QR code). */
    fun parseEnrollLink(link: String): EnrollLink? {
        val uri = try {
            URI(link)
        } catch (e: Exception) {
            return null
        }
        if (uri.scheme != "deviceguardian" || uri.host != "enroll") return null
        val params = (uri.rawQuery ?: return null).split("&").mapNotNull { part ->
            val i = part.indexOf('=')
            if (i <= 0) null else part.substring(0, i) to URLDecoder.decode(part.substring(i + 1), "UTF-8")
        }.toMap()
        val server = params["server"] ?: return null
        val token = params["token"]?.takeIf(::isDeviceToken) ?: return null
        return EnrollLink(server, token)
    }
}
