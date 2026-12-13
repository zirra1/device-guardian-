import { mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { run } from "./exec.js";

// Starts the agent when you log in, as your own user (no administrator rights):
//  * macOS: a LaunchAgent (~/Library/LaunchAgents)
//  * Linux: a systemd user service (~/.config/systemd/user)
//  * Windows: a Task Scheduler task "at log on"

export const LABEL = "com.deviceguardian.agent";
export const UNIT = "device-guardian-agent.service";
export const TASK = "Device Guardian Agent";

const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function launchAgentPlist({ node, script, logFile }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(node)}</string>
    <string>${xml(script)}</string>
    <string>run</string>
  </array>
  <key>RunAtLoad</key><true/>
  <!-- Restart if it crashes, but not after a clean stop (e.g. the device was revoked). -->
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>${xml(logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(logFile)}</string>
</dict>
</plist>
`;
}

// systemd treats % as a placeholder and needs quotes around paths with spaces.
const systemdArg = (s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;

export function systemdUnit({ node, script }) {
  return `[Unit]
Description=Device Guardian laptop agent
After=network-online.target

[Service]
ExecStart=${systemdArg(node)} ${systemdArg(script)} run
# Restart after a crash, not after a clean stop (e.g. the device was revoked).
Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
`;
}

// PowerShell single-quoted strings: only ' needs escaping (as '').
const psQuote = (s) => `'${s.replace(/'/g, "''")}'`;

// A small launcher that starts node without a console window.
export function windowsLauncher({ node, script }) {
  return `& ${psQuote(node)} ${psQuote(script)} run *>> (Join-Path $PSScriptRoot 'agent.log')\n`;
}

export function windowsRegisterScript({ launcher }) {
  return `
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + ${psQuote(launcher)} + '"')
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName ${psQuote(TASK)} -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName ${psQuote(TASK)}`;
}

const ps = (script) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script]);

function plan({ platform, node, script, home }) {
  if (platform === "darwin") {
    const file = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
    return { file, content: launchAgentPlist({ node, script, logFile: join(home, "agent.log") }) };
  }
  if (platform === "linux") {
    const file = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "systemd", "user", UNIT);
    return { file, content: systemdUnit({ node, script }) };
  }
  if (platform === "win32") {
    const file = join(home, "run-agent.ps1");
    return { file, content: windowsLauncher({ node, script }), register: windowsRegisterScript({ launcher: file }) };
  }
  throw new Error(`Unsupported operating system: ${platform}`);
}

async function mustSucceed(promise, what) {
  const r = await promise;
  if (r.code !== 0) throw new Error(`${what} failed: ${(r.stderr || r.stdout).trim()}`);
}

export async function installService({ platform = process.platform, node = process.execPath, script, home, print = false }) {
  const p = plan({ platform, node, script, home });
  if (print) return p;
  mkdirSync(dirname(p.file), { recursive: true });
  writeFileSync(p.file, p.content, { mode: 0o644 });
  if (platform === "darwin") {
    const uid = process.getuid();
    await run("launchctl", ["bootout", `gui/${uid}/${LABEL}`]); // replace an older copy; fails harmlessly if none
    await mustSucceed(run("launchctl", ["bootstrap", `gui/${uid}`, p.file]), "launchctl bootstrap");
  } else if (platform === "linux") {
    await mustSucceed(run("systemctl", ["--user", "daemon-reload"]), "systemctl daemon-reload");
    await mustSucceed(run("systemctl", ["--user", "enable", "--now", UNIT]), "systemctl enable");
  } else {
    await mustSucceed(ps(p.register), "Register-ScheduledTask");
  }
  return p;
}

export async function uninstallService({ platform = process.platform, home }) {
  if (platform === "darwin") {
    const file = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
    await run("launchctl", ["bootout", `gui/${process.getuid()}/${LABEL}`]);
    rmSync(file, { force: true });
  } else if (platform === "linux") {
    const file = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "systemd", "user", UNIT);
    if (existsSync(file)) {
      await run("systemctl", ["--user", "disable", "--now", UNIT]);
      rmSync(file, { force: true });
      await run("systemctl", ["--user", "daemon-reload"]);
    }
  } else if (platform === "win32") {
    await ps(`Unregister-ScheduledTask -TaskName ${psQuote(TASK)} -Confirm:$false -ErrorAction SilentlyContinue`);
    rmSync(join(home, "run-agent.ps1"), { force: true });
  }
}
