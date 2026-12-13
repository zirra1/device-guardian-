import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Journal } from "./journal.js";

const DEFAULT_INTERVAL = 300;

// Lost-mode settings from the LOST_MODE_ON payload, with the server's limits.
export function lostSettings(payload) {
  const message = typeof payload?.message === "string" && payload.message.trim() ? payload.message.trim() : null;
  const contactPhone = typeof payload?.contactPhone === "string" && payload.contactPhone.trim() ? payload.contactPhone.trim() : null;
  const interval = Number.isInteger(payload?.locationIntervalSeconds) ? payload.locationIntervalSeconds : DEFAULT_INTERVAL;
  return { message, contactPhone, intervalSeconds: Math.min(Math.max(interval, 60), 3600) };
}

export function lostModeText({ message, contactPhone }) {
  return [message, contactPhone && `Please call ${contactPhone}`].filter(Boolean).join(" · ") || "Please contact the owner.";
}

// Everything the agent remembers, in agent.json (readable by you only).
// The device token is NOT here: it lives in the system keychain (see secrets.js).
export class State {
  constructor(dir) {
    this.file = join(dir, "agent.json");
    try {
      this.data = JSON.parse(readFileSync(this.file, "utf8"));
    } catch {
      this.data = {};
    }
  }

  // Write to a temporary file, then rename: a crash mid-write can't leave a
  // half-written agent.json behind.
  save() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  get enrolled() {
    return Boolean(this.data.server && this.data.secretStore);
  }
  get server() {
    return this.data.server;
  }
  get deviceName() {
    return this.data.deviceName;
  }
  get secretStore() {
    return this.data.secretStore;
  }
  get revoked() {
    return Boolean(this.data.revoked);
  }

  enroll({ server, deviceId, deviceName, platform, secretStore }) {
    this.data = { server, deviceId, deviceName, platform, secretStore, enrolledAt: new Date().toISOString() };
    this.save();
  }

  setDeviceName(name) {
    if (this.data.deviceName !== name) {
      this.data.deviceName = name;
      this.save();
    }
  }

  markRevoked() {
    this.data = { revoked: true, deviceName: this.data.deviceName, server: this.data.server };
    this.save();
  }

  clear() {
    this.data = {};
    this.save();
  }

  // --- Lost mode ---

  get lostMode() {
    return Boolean(this.data.lostMode);
  }
  get lostSettings() {
    return this.data.lostSettings ?? lostSettings(null);
  }

  setLostMode(settings) {
    this.data.lostMode = true;
    this.data.lostSettings = settings;
    this.data.lastLocationAt = 0; // report straight away
    this.resetLocationSchedule();
    this.save();
  }

  clearLostMode() {
    this.data.lostMode = false;
    delete this.data.lostSettings;
    this.resetLocationSchedule();
    this.save();
  }

  resetLocationSchedule() {
    delete this.data.locationDelaySeconds;
    delete this.data.stillCount;
    delete this.data.lastFix;
  }

  // Due when the adaptive delay (see cadence.js) has passed. A tenth early
  // counts, since the agent wakes on a one-minute rhythm.
  locationDue(now = Date.now()) {
    const delay = this.data.locationDelaySeconds ?? this.lostSettings.intervalSeconds;
    return now - (this.data.lastLocationAt ?? 0) >= delay * 900;
  }

  recordLocationAttempt(now = Date.now()) {
    this.data.lastLocationAt = now;
    this.save();
  }

  // The last fix sent and how many reports in a row found the device still.
  get lastFix() {
    return this.data.lastFix ?? null;
  }

  get stillCount() {
    return this.data.stillCount ?? 0;
  }

  setLocationSchedule({ delaySeconds, stillCount, fix }) {
    this.data.locationDelaySeconds = delaySeconds;
    this.data.stillCount = stillCount;
    if (fix) this.data.lastFix = { latitude: fix.latitude, longitude: fix.longitude };
    this.save();
  }

  // --- Health, shown by `dg-agent status` ---

  recordContact() {
    this.data.lastContactAt = new Date().toISOString();
    delete this.data.lastError;
    this.save();
  }

  recordError(message) {
    this.data.lastError = { message, at: new Date().toISOString() };
    this.save();
  }

  // --- Journal of reports (see journal.js) ---

  journal() {
    return new Journal(this.data.journal);
  }

  // Saved before the report is sent, so it survives a crash.
  saveReport(commandId, report) {
    const journal = this.journal();
    journal.put(commandId, report);
    this.data.journal = journal.toJSON();
    this.save();
  }
}
