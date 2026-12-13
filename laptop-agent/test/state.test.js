import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_ENTRIES, Journal } from "../src/journal.js";
import { State, lostSettings } from "../src/state.js";
import { fix } from "../src/report.js";

const tempDir = () => mkdtempSync(join(tmpdir(), "dg-agent-"));

test("state survives a reload and is private to the user", { skip: process.platform === "win32" }, () => {
  const dir = tempDir();
  const state = new State(dir);
  state.enroll({ server: "https://x", deviceId: "d1", deviceName: "Laptop", platform: "LINUX", secretStore: "file" });
  state.saveReport("c1", { status: "SUCCEEDED", result: {} });
  const again = new State(dir);
  assert.ok(again.enrolled);
  assert.equal(again.deviceName, "Laptop");
  assert.equal(again.journal().get("c1").status, "SUCCEEDED");
  assert.equal(statSync(join(dir, "agent.json")).mode & 0o777, 0o600);
});

test("revoking keeps only what's needed to explain it", () => {
  const state = new State(tempDir());
  state.enroll({ server: "https://x", deviceId: "d1", deviceName: "Laptop", platform: "LINUX", secretStore: "file" });
  state.markRevoked();
  assert.ok(state.revoked);
  assert.ok(!state.enrolled);
  assert.equal(state.deviceName, "Laptop");
});

test("lost mode: settings, limits and when a location is due", () => {
  const state = new State(tempDir());
  assert.deepEqual(lostSettings({ message: " Reward ", contactPhone: "", locationIntervalSeconds: 10 }), {
    message: "Reward",
    contactPhone: null,
    intervalSeconds: 60,
  });
  state.setLostMode(lostSettings({ locationIntervalSeconds: 100 }));
  assert.ok(state.locationDue());
  state.recordLocationAttempt(1_000_000);
  assert.ok(!state.locationDue(1_000_000 + 89_000));
  assert.ok(state.locationDue(1_000_000 + 90_000)); // a tenth early counts

  // The adaptive schedule (cadence.js) replaces the interval...
  state.setLocationSchedule({ delaySeconds: 400, stillCount: 3, fix: { latitude: 1, longitude: 2, accuracyMeters: 5 } });
  assert.ok(!state.locationDue(1_000_000 + 300_000));
  assert.ok(state.locationDue(1_000_000 + 360_000));
  assert.deepEqual(state.lastFix, { latitude: 1, longitude: 2 });
  // ...until lost mode ends.
  state.clearLostMode();
  assert.equal(state.stillCount, 0);
  assert.equal(state.lastFix, null);
});

test("journal keeps the newest entries and replaces repeats", () => {
  const journal = new Journal();
  for (let i = 1; i <= MAX_ENTRIES + 5; i++) journal.put(`c${i}`, { status: "SUCCEEDED" });
  assert.equal(journal.entries.length, MAX_ENTRIES);
  assert.equal(journal.get("c5"), null);
  assert.ok(journal.get("c6"));
  journal.put("c6", { status: "FAILED" });
  assert.equal(journal.get("c6").status, "FAILED");
  assert.equal(new Journal("garbage").entries.length, 0);
});

test("location fixes match the server's format", () => {
  assert.deepEqual(fix({ latitude: 1, longitude: 2, accuracyMeters: 250_000, capturedAt: 0 }), {
    latitude: 1,
    longitude: 2,
    accuracyMeters: 100_000,
    capturedAt: "1970-01-01T00:00:00.000Z",
  });
  assert.ok(!("accuracyMeters" in fix({ latitude: 1, longitude: 2, accuracyMeters: Number.NaN })));
});
