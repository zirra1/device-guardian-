import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.js";
import { prisma } from "../src/config/database.js";
import { AgentApi } from "../laptop-agent/src/api.js";
import { runAgent } from "../laptop-agent/src/agent.js";
import { createExecutor } from "../laptop-agent/src/executor.js";
import { checkIn } from "../laptop-agent/src/runner.js";
import { State } from "../laptop-agent/src/state.js";
import { useTestEnv } from "./helpers.js";

// End to end: the laptop agent's real check-in code against the real API and
// database, over HTTP. Only the computer itself is pretend (fakePlatform).
const { owner, enrolled, nextCode } = useTestEnv();

function fakePlatform() {
  const calls = [];
  return {
    calls,
    lock: async () => calls.push("lock"),
    checkAlarm: async () => {},
    alarm: async (seconds) => calls.push(`alarm:${seconds}`),
    notify: async (title) => calls.push(`notify:${title}`),
    locate: async () => ({ latitude: 51.5007, longitude: -0.1246, accuracyMeters: 40 }),
    batteryPercent: async () => 81,
    networkName: async () => "Cafe WiFi",
  };
}

let server;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

async function startLaptop(o, name = "MacBook") {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { device, token } = await enrolled(o, name);
  await prisma.device.update({ where: { id: device.id }, data: { platform: "MACOS" } });
  const api = new AgentApi(`http://127.0.0.1:${server.address().port}`, token);
  const state = new State(mkdtempSync(join(tmpdir(), "dg-laptop-")));
  state.enroll({ server: api.baseUrl, deviceId: device.id, deviceName: name, platform: "MACOS", secretStore: "file" });
  const platform = fakePlatform();
  return { device, api, state, platform, executor: createExecutor({ platform, state }) };
}

describe("laptop agent against the real server", () => {
  it("runs every command type and reports back", async () => {
    const o = await owner("laptop");
    const laptop = await startLaptop(o);
    const send = (body) => o.api.post(`/api/devices/${laptop.device.id}/commands`, body);
    await send({ type: "LOCATE" });
    await send({ type: "ALARM", payload: { durationSeconds: 5 } });
    await send({ type: "LOCK", payload: { message: "Please return" } });
    await send({ type: "WIPE", code: await nextCode(o.secret) });
    await send({ type: "LOST_MODE_ON", payload: { message: "Reward", locationIntervalSeconds: 60 } });

    const afterReports = await checkIn({ ...laptop, fullCheck: true });
    for (const work of afterReports) await work();

    const { body } = await o.api.get(`/api/devices/${laptop.device.id}/commands`);
    const byType = Object.fromEntries(body.commands.map((c) => [c.type, c]));
    expect(byType.LOCATE.status).toBe("SUCCEEDED");
    expect(byType.LOCATE.result).toMatchObject({ batteryPercent: 81, networkName: "Cafe WiFi", location: { latitude: 51.5007 } });
    expect(byType.ALARM.status).toBe("SUCCEEDED");
    expect(byType.LOCK.status).toBe("SUCCEEDED");
    expect(byType.WIPE.status).toBe("FAILED");
    expect(byType.WIPE.result.error).toBe("wipe_not_supported");
    expect(byType.LOST_MODE_ON.status).toBe("SUCCEEDED");
    expect(laptop.platform.calls).toEqual(expect.arrayContaining(["lock", "alarm:5", "notify:This laptop is lost"]));

    const device = (await o.api.get(`/api/devices/${laptop.device.id}`)).body.device;
    expect(device.lostMode).toBe(true);
    const events = await prisma.event.findMany({ where: { deviceId: laptop.device.id } });
    expect(events.filter((e) => e.type === "LOCATION_REPORTED")).toHaveLength(2); // LOCATE + the first lost-mode report
    // Both carry the battery level: Locate in its result, lost mode with the report.
    expect(events.filter((e) => e.type === "LOCATION_REPORTED").map((e) => e.data.batteryPercent)).toEqual([81, 81]);
    expect(laptop.state.lastFix).toEqual({ latitude: 51.5007, longitude: -0.1246 });
    expect(laptop.state.lostMode).toBe(true);

    // Nothing is handed out twice.
    await checkIn({ ...laptop });
    expect(laptop.platform.calls.filter((c) => c === "lock")).toHaveLength(1);
  });

  it("re-sends a saved report instead of ringing the alarm twice", async () => {
    const o = await owner("laptop-retry");
    const laptop = await startLaptop(o);
    const { body } = await o.api.post(`/api/devices/${laptop.device.id}/commands`, { type: "ALARM" });
    // Pretend an earlier run rang the alarm but its report was lost.
    laptop.state.saveReport(body.command.id, { status: "SUCCEEDED", result: { durationSeconds: 60 } });

    const afterReports = await checkIn({ ...laptop });
    expect(afterReports).toHaveLength(0);
    const cmd = (await o.api.get(`/api/devices/${laptop.device.id}/commands`)).body.commands[0];
    expect(cmd.status).toBe("SUCCEEDED");
  });

  it("gets a command within seconds through long polling", async () => {
    const o = await owner("laptop-instant");
    const laptop = await startLaptop(o);
    const stop = new AbortController();
    const running = runAgent({ ...laptop, signal: stop.signal, log: () => {} });

    // Wait until the first check-in is done and the agent is long-polling.
    await until(() => laptop.state.data.lastContactAt);
    await new Promise((r) => setTimeout(r, 200));
    const sent = performance.now();
    await o.api.post(`/api/devices/${laptop.device.id}/commands`, { type: "LOCK" });
    await until(() => laptop.platform.calls.includes("lock"));
    expect(performance.now() - sent).toBeLessThan(5_000); // not the 60-second poll

    stop.abort();
    expect(await running).toBe("stopped");
  });

  it("stops for good when the device is revoked", async () => {
    const o = await owner("laptop-revoked");
    const laptop = await startLaptop(o);
    await o.api.post(`/api/devices/${laptop.device.id}/revoke`, { code: await nextCode(o.secret) });

    const result = await runAgent({ ...laptop, log: () => {} });
    expect(result).toBe("revoked");
    expect(laptop.state.revoked).toBe(true);
    expect(laptop.platform.calls).toContain("notify:Device Guardian stopped");
  });
});

async function until(check, ms = 10_000) {
  const end = performance.now() + ms; // Date is faked in these tests
  while (!check()) {
    if (performance.now() > end) throw new Error("condition never became true");
    await new Promise((r) => setTimeout(r, 20));
  }
}
