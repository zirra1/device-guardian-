import { run } from "../exec.js";
import { Unavailable } from "../report.js";

// Windows PowerShell 5.1 ships with every Windows 10/11. Values reach the
// scripts through environment variables, never pasted into the script text.
const ps = (script, options) =>
  run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], options);

const ALARM = `
$shell = New-Object -ComObject WScript.Shell
1..50 | ForEach-Object { $shell.SendKeys([char]175) }  # volume up to the maximum
$player = New-Object System.Media.SoundPlayer "$env:WINDIR\\Media\\Alarm01.wav"
$player.PlayLooping()
Start-Sleep -Seconds ([int]$env:DG_SECONDS)
$player.Stop()`;

const NOTIFY = `
Add-Type -AssemblyName System.Windows.Forms
$icon = New-Object System.Windows.Forms.NotifyIcon
$icon.Icon = [System.Drawing.SystemIcons]::Warning
$icon.Visible = $true
$icon.ShowBalloonTip(15000, $env:DG_TITLE, $env:DG_BODY, [System.Windows.Forms.ToolTipIcon]::Warning)
Start-Sleep -Seconds 15
$icon.Dispose()`;

// Windows' own location service (Settings > Privacy & security > Location:
// "Let desktop apps access your location" must be on).
const LOCATE = `
Add-Type -AssemblyName System.Device
$watcher = New-Object System.Device.Location.GeoCoordinateWatcher([System.Device.Location.GeoPositionAccuracy]::High)
$watcher.Start()
$deadline = (Get-Date).AddSeconds(30)
while ($watcher.Status -ne 'Ready' -and $watcher.Permission -ne 'Denied' -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
if ($watcher.Permission -eq 'Denied') { 'DENIED'; exit 0 }
$l = $watcher.Position.Location
if ($l.IsUnknown) { 'UNKNOWN'; exit 0 }
$c = [cultureinfo]::InvariantCulture
'{0} {1} {2}' -f $l.Latitude.ToString($c), $l.Longitude.ToString($c), $l.HorizontalAccuracy.ToString($c)`;

export default {
  name: "Windows",

  async lock() {
    const r = await run("rundll32.exe", ["user32.dll,LockWorkStation"]);
    if (r.code !== 0) throw new Unavailable("lock_failed", "Windows refused to lock the session");
  },

  async checkAlarm() {},

  // Stopping early ends the PowerShell process, which stops the sound.
  async alarm(seconds, signal) {
    try {
      await ps(ALARM, { env: { DG_SECONDS: String(seconds) }, signal, timeout: (seconds + 30) * 1000 });
    } catch (err) {
      if (err.name !== "AbortError") throw err;
    }
  },

  async notify(title, body) {
    await ps(NOTIFY, { env: { DG_TITLE: title, DG_BODY: body }, timeout: 30_000 });
  },

  async locate() {
    const r = await ps(LOCATE, { timeout: 45_000 });
    const out = r.stdout.trim();
    if (out === "DENIED") {
      throw new Unavailable("location_permission_denied", 'Turn on "Let desktop apps access your location" in Windows settings');
    }
    const [latitude, longitude, accuracy] = out.split(/\s+/).map(Number);
    if (out === "UNKNOWN" || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      throw new Unavailable("location_unavailable", "Windows couldn't determine the location (is Location turned on?)");
    }
    return { latitude, longitude, accuracyMeters: accuracy };
  },

  async batteryPercent() {
    const r = await ps("(Get-CimInstance Win32_Battery | Select-Object -First 1).EstimatedChargeRemaining");
    const n = Number.parseInt(r.stdout.trim(), 10);
    return Number.isFinite(n) ? n : null;
  },

  async networkName() {
    const r = await run("netsh", ["wlan", "show", "interfaces"]);
    return r.stdout.match(/^\s*SSID\s*:\s*(.+)$/m)?.[1].trim() || null;
  },
};
