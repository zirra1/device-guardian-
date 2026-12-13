package com.deviceguardian.agent

import android.Manifest
import android.app.KeyguardManager
import android.app.admin.DevicePolicyManager
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.format.DateUtils
import android.view.View
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.core.net.toUri
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import androidx.lifecycle.lifecycleScope
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.deviceguardian.agent.databinding.ActivityMainBinding
import com.deviceguardian.agent.databinding.RowPermissionBinding
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The app's only screen: enroll the phone, see its status, and grant the
 * permissions each feature needs.
 */
class MainActivity : AppCompatActivity() {
    private lateinit var binding: ActivityMainBinding
    private lateinit var state: AgentState
    private val policy by lazy { getSystemService(DevicePolicyManager::class.java) }
    private val admin by lazy { AdminReceiver.component(this) }
    private val location by lazy { LocationFinder(this) }

    // Each launcher shows a system screen; refreshUi() runs again in onResume.
    private val askPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { refreshUi() }
    private val openSystemScreen = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { refreshUi() }
    private val confirmIdentity = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == RESULT_OK) unenroll()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)
        state = AgentState(this)

        // Android 15+ draws apps edge to edge: keep content clear of the
        // status bar, navigation bar and keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(binding.root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        binding.enrollButton.setOnClickListener { enroll() }
        binding.checkNowButton.setOnClickListener { Scheduler.checkNow(this) }
        binding.unenrollButton.setOnClickListener { confirmUnenroll() }

        // Refresh the status whenever a "Check now" starts or finishes.
        WorkManager.getInstance(this).getWorkInfosForUniqueWorkLiveData(Scheduler.CHECK_NOW).observe(this) { infos ->
            val busy = infos.any { it.state == WorkInfo.State.RUNNING || it.state == WorkInfo.State.ENQUEUED }
            binding.checkNowButton.isEnabled = !busy
            binding.checkNowButton.text = if (busy) "Checking…" else getString(R.string.check_now)
            refreshUi()
        }

        if (savedInstanceState == null) handleEnrollLink(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleEnrollLink(intent)
    }

    override fun onResume() {
        super.onResume()
        refreshUi()
    }

    // --- Enrollment ---

    /** deviceguardian://enroll?server=...&token=... fills the form; you still tap Enroll. */
    private fun handleEnrollLink(intent: Intent?) {
        val link = intent?.data?.toString()?.let(Rules::parseEnrollLink) ?: return
        setIntent(Intent(this, MainActivity::class.java)) // don't refill after rotation
        if (state.isEnrolled) {
            showDialog("Already enrolled", "This phone is already enrolled as ${state.deviceName}. Unenroll it first to enroll it again.")
            return
        }
        binding.serverInput.setText(link.server)
        binding.tokenInput.setText(link.token)
        showEnrollMessage("Check that the server address is yours, then tap Enroll.", error = false)
    }

    private fun enroll() {
        binding.serverLayout.error = null
        binding.tokenLayout.error = null
        val server = try {
            Rules.normalizeServer(binding.serverInput.text.toString(), allowHttp = BuildConfig.DEBUG)
        } catch (e: IllegalArgumentException) {
            binding.serverLayout.error = e.message
            return
        }
        val token = binding.tokenInput.text.toString().trim()
        if (!Rules.isDeviceToken(token)) {
            binding.tokenLayout.error = "A device token starts with dg_ and is 46 characters long"
            return
        }

        binding.enrollButton.isEnabled = false
        binding.enrollButton.text = "Checking…"
        lifecycleScope.launch {
            // Ask the server who this token belongs to before saving anything.
            val result = withContext(Dispatchers.IO) { runCatching { AgentApi(server, token).status() } }
            binding.enrollButton.isEnabled = true
            binding.enrollButton.text = getString(R.string.enroll)
            result.onSuccess { status ->
                state.enroll(server, token, status)
                binding.tokenInput.text = null
                binding.enrollMessage.isVisible = false
                Scheduler.start(this@MainActivity)
                Scheduler.checkNow(this@MainActivity) // also picks up lost mode if it's on
                refreshUi()
                showDialog(
                    "Enrolled as ${status.deviceName}",
                    "Now allow the permissions below. Each one turns on a feature: Locate needs location, Lock and Wipe need device admin.",
                )
            }.onFailure { e ->
                showEnrollMessage(
                    when {
                        e is ApiException && e.status == 401 ->
                            "The server didn't accept this token. It may be mistyped, or the device was revoked in the dashboard."
                        e is ApiException -> e.message ?: "The server refused the request"
                        else -> "Couldn't reach $server (${e.message ?: e.javaClass.simpleName}). Is the address right, and is the phone on the same network?"
                    },
                    error = true,
                )
            }
        }
    }

    private fun showEnrollMessage(text: String, error: Boolean) {
        binding.enrollMessage.text = text
        binding.enrollMessage.setTextColor(ContextCompat.getColor(this, if (error) R.color.danger else R.color.brand))
        binding.enrollMessage.isVisible = true
    }

    // --- Unenroll: confirmed with the phone's own screen lock ---

    private fun confirmUnenroll() {
        MaterialAlertDialogBuilder(this)
            .setTitle("Unenroll this phone?")
            .setMessage("The app will stop answering commands and turn off device admin. Also revoke the device in the dashboard, so its token can't be used again.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Unenroll") { _, _ ->
                val keyguard = getSystemService(KeyguardManager::class.java)
                if (keyguard.isDeviceSecure) {
                    @Suppress("DEPRECATION") // still the simplest way to ask for the PIN/pattern/password
                    val intent = keyguard.createConfirmDeviceCredentialIntent("Unenroll Device Guardian", "Confirm it's you")
                    confirmIdentity.launch(intent)
                } else {
                    unenroll()
                }
            }
            .show()
    }

    private fun unenroll() {
        Scheduler.stopAll(this)
        Notifications.cancelAll(this)
        if (policy.isAdminActive(admin)) policy.removeActiveAdmin(admin)
        state.clear()
        refreshUi()
    }

    // --- Screen state ---

    private fun refreshUi() {
        val enrolled = state.isEnrolled
        binding.enrollCard.isVisible = !enrolled
        binding.statusCard.isVisible = enrolled
        binding.setupCard.isVisible = enrolled

        if (!enrolled) {
            if (state.wasRevoked && !binding.enrollMessage.isVisible) {
                showEnrollMessage(
                    "${state.deviceName ?: "This phone"} was removed from Device Guardian in the dashboard. Enroll it again with a new token.",
                    error = false,
                )
            }
            return
        }

        binding.deviceName.text = state.deviceName
        binding.serverText.text = state.serverUrl
        binding.statusText.text = state.lastContactAt.let {
            if (it == 0L) "Not connected yet" else "Last check-in: " + DateUtils.getRelativeTimeSpanString(it)
        } + if (Push.active(state)) {
            "\nInstant commands are on: the server wakes this phone when you send one."
        } else {
            "\nChecks in every 15 minutes, or when you tap Check now."
        }
        binding.errorText.text = state.lastError
        binding.errorText.isVisible = state.lastError != null

        if (state.lostMode) {
            val s = state.lostSettings
            binding.lostBanner.text = "Lost mode is on. Sending location about every ${s.intervalSeconds / 60} min."
            binding.lostBanner.isVisible = true
        } else {
            binding.lostBanner.isVisible = false
        }

        refreshPermissions()
    }

    private fun refreshPermissions() {
        val hasLocation = location.hasForegroundPermission()
        row(binding.rowLocation, "Location", "Needed to answer Locate.", hasLocation) {
            askPermissions.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        }

        binding.rowBackground.root.isVisible = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            row(
                binding.rowBackground,
                "Location: Allow all the time",
                if (hasLocation) "The app works in the background, so it needs this too." else "Allow Location first.",
                location.hasBackgroundPermission(),
                enabled = hasLocation,
            ) {
                // On Android 11+ this opens the app's location settings; choose "Allow all the time".
                askPermissions.launch(arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION))
            }
        }

        row(binding.rowNotifications, "Notifications", "Shows the lost-mode message and the alarm's Stop button.", Notifications.enabled(this)) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !shouldOpenSettingsFor(Manifest.permission.POST_NOTIFICATIONS)) {
                askPermissions.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
            } else {
                openSystemScreen.launch(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
            }
        }

        row(binding.rowAdmin, "Device admin", "Lets the app lock the screen and wipe the phone.", policy.isAdminActive(admin)) {
            openSystemScreen.launch(
                Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN)
                    .putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, admin)
                    .putExtra(DevicePolicyManager.EXTRA_ADD_EXPLANATION, getString(R.string.admin_explanation)),
            )
        }

        val power = getSystemService(PowerManager::class.java)
        row(
            binding.rowBattery,
            "Unrestricted battery (optional)",
            "Android may delay background check-ins to save battery. Choose \"Not optimized\" or \"Unrestricted\" for Device Guardian.",
            power.isIgnoringBatteryOptimizations(packageName),
        ) {
            openSystemScreen.launch(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
    }

    /** After two refusals Android stops showing the prompt; then only Settings can change it. */
    private fun shouldOpenSettingsFor(permission: String): Boolean {
        val prefs = getSharedPreferences("ui", MODE_PRIVATE)
        val askedBefore = prefs.getBoolean("asked:$permission", false)
        prefs.edit { putBoolean("asked:$permission", true) }
        return askedBefore && !shouldShowRequestPermissionRationale(permission)
    }

    private fun row(
        row: RowPermissionBinding,
        label: String,
        detail: String,
        granted: Boolean,
        enabled: Boolean = true,
        onAllow: () -> Unit,
    ) {
        row.label.text = if (granted) "✓ $label" else label
        row.label.setTextColor(ContextCompat.getColor(this, if (granted) R.color.ok else R.color.warn))
        row.detail.text = detail
        row.action.visibility = if (granted) View.GONE else View.VISIBLE
        row.action.isEnabled = enabled
        row.action.setOnClickListener {
            try {
                onAllow()
            } catch (e: Exception) {
                // Some phones lack a settings screen; fall back to the app's info page.
                openSystemScreen.launch(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, "package:$packageName".toUri()))
            }
        }
    }

    private fun showDialog(title: String, message: String) {
        MaterialAlertDialogBuilder(this).setTitle(title).setMessage(message).setPositiveButton("OK", null).show()
    }
}
