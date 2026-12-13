import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createExecutor } from "../src/executor.js";
import { Unavailable } from "../src/report.js";
import { State } from "../src/state.js";

// A pretend computer that records what the agent asked it to do.
export function fakePlatform(overrides = {}) {
  const calls = [];
  return {
    calls,
    name: "Fake",
    lock: async () => calls.push("lock"),
    checkAlarm: async () => {},
    alarm: async (seconds) => calls.push(`alarm:${seconds}`),
    notify: async (title, body) => calls.push(`notify:${title}:${body}`),
    locate: async () => ({ latitude: 48.85, longitude: 2.35, accuracyMeters: 30 }),
    batteryPercent: async () => 64,
    networkName: async () => "HomeWiFi",
    ...overrides,
  };
}

const setup = (overrides) => {
  const platform = fakePlatform(overrides);
  const state = new State(mkdtempSync(join(tmpdir(), "dg-agent-")));
  return { platform, state, executor: createExecutor({ platform, state }) };
};

test("LOCATE reports the location with battery and Wi-Fi name", async () => {
  const { executor } = setup();
  const { report } = await executor.execute({ id: "1", type: "LOCATE", payload: {} });
  assert.equal(report.status, "SUCCEEDED");
  assert.equal(report.location.latitude, 48.85);
  assert.deepEqual(report.result, { batteryPercent: 64, networkName: "HomeWiFi" });
});

test("LOCATE without location support fails with a reason and the extra info", async () => {
  const { executor } = setup({ locate: async () => { throw new Unavailable("location_unavailable", "no GPS here"); } });
  const { report } = await executor.execute({ id: "1", type: "LOCATE", payload: {} });
  assert.equal(report.status, "FAILED");
  assert.equal(report.result.error, "location_unavailable");
  assert.equal(report.result.batteryPercent, 64);
});

test("ALARM reports first, then rings for the capped duration", async () => {
  const { executor, platform } = setup();
  const outcome = await executor.execute({ id: "1", type: "ALARM", payload: { durationSeconds: 9999 } });
  assert.equal(outcome.report.status, "SUCCEEDED");
  assert.deepEqual(platform.calls, []); // nothing rings until after the report
  await outcome.afterReport();
  assert.deepEqual(platform.calls, ["alarm:600"]);
});

test("ALARM fails up front if this computer can't play it", async () => {
  const { executor } = setup({ checkAlarm: async () => { throw new Unavailable("alarm_unavailable", "no paplay"); } });
  const outcome = await executor.execute({ id: "1", type: "ALARM", payload: {} });
  assert.equal(outcome.report.result.error, "alarm_unavailable");
  assert.equal(outcome.afterReport, undefined);
});

test("LOCK shows the owner's message, then locks", async () => {
  const { executor, platform } = setup();
  const { report } = await executor.execute({ id: "1", type: "LOCK", payload: { message: "Found it?", contactPhone: "+1555" } });
  assert.equal(report.status, "SUCCEEDED");
  assert.deepEqual(platform.calls, ["notify:Message from the owner:Found it? · Please call +1555", "lock"]);
});

test("lost mode on and off update the saved state", async () => {
  const { executor, state, platform } = setup();
  await executor.execute({ id: "1", type: "LOST_MODE_ON", payload: { message: "Reward", locationIntervalSeconds: 120 } });
  assert.ok(state.lostMode);
  assert.equal(state.lostSettings.intervalSeconds, 120);
  assert.match(platform.calls[0], /This laptop is lost:Reward/);
  await executor.execute({ id: "2", type: "LOST_MODE_OFF", payload: {} });
  assert.ok(!state.lostMode);
});

test("WIPE is refused with advice, and unknown commands are reported", async () => {
  const { executor } = setup();
  const wipe = await executor.execute({ id: "1", type: "WIPE", payload: {} });
  assert.equal(wipe.report.result.error, "wipe_not_supported");
  assert.match(wipe.report.result.message, /encryption/);
  const odd = await executor.execute({ id: "2", type: "SELF_DESTRUCT", payload: {} });
  assert.equal(odd.report.result.error, "unsupported_command");
});

test("unexpected errors become FAILED reports instead of crashing", async () => {
  const { executor } = setup({ lock: async () => { throw new Error("boom"); } });
  const { report } = await executor.execute({ id: "1", type: "LOCK", payload: {} });
  assert.deepEqual(report.result, { error: "agent_error", message: "boom" });
});
