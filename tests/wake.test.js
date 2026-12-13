import { describe, it, expect } from "vitest";
import { useTestEnv } from "./helpers.js";
import { onWake, waitForWake, waitingDeviceCount } from "../src/services/wakeService.js";

const { owner, enrolled } = useTestEnv();

describe("long polling (GET /api/agent/wait)", () => {
  it("answers as soon as the owner queues a command", async () => {
    const o = await owner("wait-wake");
    const { device, agent } = await enrolled(o);

    const started = performance.now();
    // supertest sends only once awaited, so start it with .then()
    const waiting = agent.get("/api/agent/wait?timeout=20").then((r) => r);
    await until(() => waitingDeviceCount() > 0);
    await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOCATE" });

    const res = await waiting;
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ wake: true });
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("answers straight away when a command is already waiting", async () => {
    const o = await owner("wait-pending");
    const { device, agent } = await enrolled(o);
    await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOCATE" });
    expect((await agent.get("/api/agent/wait?timeout=20")).body).toEqual({ wake: true });
  });

  it("times out with wake: false", async () => {
    const o = await owner("wait-timeout");
    const { agent } = await enrolled(o);
    const res = await agent.get("/api/agent/wait?timeout=1");
    expect(res.body).toEqual({ wake: false });
  });

  it("validates the timeout and needs a device token", async () => {
    const o = await owner("wait-bad");
    const { agent } = await enrolled(o);
    expect((await agent.get("/api/agent/wait?timeout=600")).status).toBe(400);
    expect((await agent.get("/api/agent/wait?timeout=0")).status).toBe(400);
    expect((await o.api.get("/api/agent/wait")).status).toBe(401);
  });

  it("does not wake other devices", async () => {
    const o = await owner("wait-other");
    const a = await enrolled(o, "Laptop A");
    const b = await enrolled(o, "Laptop B");
    const waiting = b.agent.get("/api/agent/wait?timeout=2").then((r) => r);
    await until(() => waitingDeviceCount() > 0);
    await o.api.post(`/api/devices/${a.device.id}/commands`, { type: "LOCATE" });
    expect((await waiting).body).toEqual({ wake: false });
  });

  it("calls registered wake-up channels with the device", async () => {
    const o = await owner("wait-channel");
    const { device } = await enrolled(o);
    const woken = [];
    onWake((d) => woken.push(d.id));
    await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOCATE" });
    expect(woken).toContain(device.id);
  });
});

describe("waitForWake", () => {
  it("keeps one wait per device: a new wait ends the old one", async () => {
    const first = waitForWake("dev-1", 30);
    const second = waitForWake("dev-1", 0.05);
    expect(await first).toBe(false);
    expect(await second).toBe(false);
    expect(waitingDeviceCount()).toBe(0);
  });

  it("stops waiting when the agent disconnects", async () => {
    const ctl = new AbortController();
    const waiting = waitForWake("dev-2", 30, ctl.signal);
    ctl.abort();
    expect(await waiting).toBe(false);
    expect(waitingDeviceCount()).toBe(0);
  });
});

async function until(check) {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  if (!check()) throw new Error("condition never became true");
}
