import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loopSound, run, tryRun } from "../exec.js";
import { Unavailable } from "../report.js";

const SOUNDS = [
  "/usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga",
  "/usr/share/sounds/freedesktop/stereo/phone-incoming-call.oga",
  "/usr/share/sounds/freedesktop/stereo/complete.oga",
];

// GeoClue's demo client, shipped with the geoclue package on most distributions.
const WHERE_AM_I = ["/usr/libexec/geoclue-2.0/demos/where-am-i", "/usr/lib/geoclue-2.0/demos/where-am-i"];

const LOCKERS = [
  ...(process.env.XDG_SESSION_ID ? [["loginctl", ["lock-session"]]] : []),
  ["xdg-screensaver", ["lock"]],
  ["gnome-screensaver-command", ["-l"]],
  ["dm-tool", ["lock"]],
  ["loginctl", ["lock-sessions"]],
];

const findSound = () => SOUNDS.find((s) => existsSync(s));

export default {
  name: "Linux",

  // Desktops differ; try the common screen lockers in turn.
  async lock() {
    for (const [cmd, args] of LOCKERS) {
      const r = await tryRun(cmd, args, { timeout: 10_000 });
      if (r?.code === 0) return;
    }
    throw new Unavailable("lock_unavailable", "No working screen locker found (tried loginctl, xdg-screensaver, gnome-screensaver-command, dm-tool)");
  },

  async checkAlarm() {
    if (!findSound()) throw new Unavailable("alarm_unavailable", "No alarm sound found (install the sound-theme-freedesktop package)");
    if (!(await tryRun("paplay", ["--version"]))) throw new Unavailable("alarm_unavailable", "paplay isn't installed (PulseAudio/PipeWire tools)");
  },

  async alarm(seconds, signal) {
    const sound = findSound();
    const before = await tryRun("pactl", ["get-sink-volume", "@DEFAULT_SINK@"]);
    const muted = (await tryRun("pactl", ["get-sink-mute", "@DEFAULT_SINK@"]))?.stdout.includes("yes");
    const volume = before?.stdout.match(/(\d+)%/)?.[1];
    await tryRun("pactl", ["set-sink-mute", "@DEFAULT_SINK@", "0"]);
    await tryRun("pactl", ["set-sink-volume", "@DEFAULT_SINK@", "100%"]);
    try {
      await loopSound(() => run("paplay", [sound], { signal, timeout: 30_000 }), seconds, signal);
    } finally {
      if (volume) await tryRun("pactl", ["set-sink-volume", "@DEFAULT_SINK@", `${volume}%`]);
      if (muted) await tryRun("pactl", ["set-sink-mute", "@DEFAULT_SINK@", "1"]);
    }
  },

  async notify(title, body) {
    await tryRun("notify-send", ["--urgency=critical", title, body]);
  },

  async locate() {
    const tool = WHERE_AM_I.find((p) => existsSync(p));
    if (!tool) throw new Unavailable("location_unavailable", "Install GeoClue (the geoclue-2 package) to let this laptop report its location");
    const r = await run(tool, ["-t", "30", "-a", "8"], { timeout: 45_000 });
    const num = (label) => Number.parseFloat(r.stdout.match(new RegExp(`${label}:\\s*(-?[\\d.]+)`))?.[1]);
    const latitude = num("Latitude");
    const longitude = num("Longitude");
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      throw new Unavailable("location_unavailable", "GeoClue didn't return a location (is location access allowed for where-am-i?)");
    }
    return { latitude, longitude, accuracyMeters: num("Accuracy") };
  },

  async batteryPercent() {
    const base = "/sys/class/power_supply";
    try {
      for (const name of readdirSync(base)) {
        if (readFileSync(join(base, name, "type"), "utf8").trim() === "Battery") {
          return Number.parseInt(readFileSync(join(base, name, "capacity"), "utf8"), 10);
        }
      }
    } catch {
      // no battery information (desktop or container)
    }
    return null;
  },

  async networkName() {
    const nm = await tryRun("nmcli", ["-t", "-f", "active,ssid", "dev", "wifi"]);
    const active = nm?.stdout.split("\n").find((l) => l.startsWith("yes:"));
    if (active) return active.slice(4) || null;
    return (await tryRun("iwgetid", ["-r"]))?.stdout.trim() || null;
  },
};
