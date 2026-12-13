import { run, loopSound } from "../exec.js";
import { Unavailable } from "../report.js";

const SOUND = "/System/Library/Sounds/Sosumi.aiff";
const osascript = (...lines) => run("osascript", lines.flatMap((l) => ["-e", l]));

export default {
  name: "macOS",

  // Puts the display to sleep. It locks when System Settings > Lock Screen >
  // "Require password after screen saver begins or display is turned off" is
  // set to "Immediately" (the default on recent macOS).
  async lock() {
    const r = await run("pmset", ["displaysleepnow"]);
    if (r.code !== 0) throw new Unavailable("lock_failed", r.stderr.trim() || "pmset failed");
  },

  async checkAlarm() {},

  // Full volume, unmuted; your previous volume is restored afterwards.
  async alarm(seconds, signal) {
    const current = await osascript('set s to get volume settings', 'return (output volume of s as text) & "," & (output muted of s as text)');
    const [volume, muted] = current.stdout.trim().split(",");
    await osascript("set volume output volume 100 without output muted");
    try {
      await loopSound(() => run("afplay", [SOUND], { signal, timeout: 15_000 }), seconds, signal);
    } finally {
      const v = Number.parseInt(volume, 10);
      if (Number.isFinite(v)) await osascript(`set volume output volume ${v}${muted === "true" ? " with output muted" : ""}`);
    }
  },

  // The title and text go in as arguments (argv), never into the script itself.
  async notify(title, body) {
    await run("osascript", [
      "-e", "on run argv",
      "-e", 'display notification (item 2 of argv) with title (item 1 of argv) sound name "Sosumi"',
      "-e", "end run",
      title, body,
    ]);
  },

  async locate() {
    throw new Unavailable(
      "location_unavailable",
      "macOS doesn't give location to background command-line programs. Lost mode records the IP address this Mac checks in from instead.",
    );
  },

  async batteryPercent() {
    const r = await run("pmset", ["-g", "batt"]);
    const m = r.stdout.match(/(\d+)%/);
    return m ? Number(m[1]) : null;
  },

  // macOS 14+ hides the Wi-Fi name from programs without location access.
  async networkName() {
    return null;
  },
};
