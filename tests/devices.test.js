import { describe, it, expect } from "vitest";
import { prisma } from "../src/config/database.js";
import { useTestEnv, PASSWORD } from "./helpers.js";

const { run, req, as, owner, enrolled, advance, nextCode } = useTestEnv();

describe("2FA gate on device routes", () => {
  it("refuses accounts without 2FA", async () => {
    const email = `no2fa-${run}@test.local`;
    await req().post("/api/auth/signup").send({ email, password: PASSWORD });
    const { body } = await req().post("/api/auth/login").send({ email, password: PASSWORD });
    const res = await as(body.accessToken).get("/api/devices");
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/enable two-factor/i);
    expect(res.body.error.code).toBe("MFA_NOT_ENABLED");
  });

  it("refuses a token from before 2FA was switched on", async () => {
    const o = await owner("oldtoken");
    const res = await as(o.oldToken).get("/api/devices");
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/log in again/i);
    expect(res.body.error.code).toBe("MFA_SESSION_REQUIRED");
  });

  it("allows a session that used 2FA", async () => {
    const o = await owner("gate-ok");
    const res = await o.api.get("/api/devices");
    expect(res.status).toBe(200);
    expect(res.body.devices).toEqual([]);
  });
});

describe("enrolling and listing devices", () => {
  it("returns the device token once and stores only its hash", async () => {
    const o = await owner("enroll");
    const { device, token } = await enrolled(o);
    expect(token).toMatch(/^dg_[A-Za-z0-9_-]{43}$/);

    const row = await prisma.device.findUnique({ where: { id: device.id } });
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.tokenHash).not.toContain(token);

    const list = await o.api.get("/api/devices");
    expect(list.body.devices).toHaveLength(1);
    expect(list.body.devices[0]).not.toHaveProperty("tokenHash");
  });

  it("validates input", async () => {
    const o = await owner("enroll-bad");
    expect((await o.api.post("/api/devices", { name: "x", platform: "IOS" })).status).toBe(400);
    expect((await o.api.post("/api/devices", { name: "", platform: "LINUX" })).status).toBe(400);
  });

  it("hides other users' devices behind 404, and 404s malformed ids", async () => {
    const alice = await owner("alice");
    const bob = await owner("bob");
    const { device } = await enrolled(alice);

    expect((await bob.api.get(`/api/devices/${device.id}`)).status).toBe(404);
    expect((await bob.api.post(`/api/devices/${device.id}/commands`, { type: "LOCATE" })).status).toBe(404);
    expect((await bob.api.get(`/api/devices/${device.id}/events`)).status).toBe(404);
    expect((await bob.api.get("/api/devices")).body.devices).toEqual([]);
    expect((await alice.api.get("/api/devices/not-a-uuid")).status).toBe(404);
  });
});

describe("sending commands", () => {
  it("queues commands with per-type payload rules and default expiry", async () => {
    const o = await owner("cmds");
    const { device } = await enrolled(o);
    const path = `/api/devices/${device.id}/commands`;

    const locate = await o.api.post(path, { type: "LOCATE" });
    expect(locate.status).toBe(201);
    expect(locate.body.command.status).toBe("PENDING");
    expect(new Date(locate.body.command.expiresAt) - Date.now()).toBeCloseTo(60 * 60_000, -4);

    const alarm = await o.api.post(path, { type: "ALARM" });
    expect(alarm.body.command.payload).toEqual({ durationSeconds: 60 });

    expect((await o.api.post(path, { type: "LOCK", payload: { mesage: "typo" } })).status).toBe(400);
    expect((await o.api.post(path, { type: "SELF_DESTRUCT" })).status).toBe(400);
  });

  it("requires a fresh 2FA code for WIPE", async () => {
    const o = await owner("wipe");
    const { device } = await enrolled(o);
    const path = `/api/devices/${device.id}/commands`;

    expect((await o.api.post(path, { type: "WIPE" })).status).toBe(400);
    const wrong = await o.api.post(path, { type: "WIPE", code: "000000" });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBeUndefined(); // a wrong code must not look like "session ended"
    const ok = await o.api.post(path, { type: "WIPE", code: await nextCode(o.secret) });
    expect(ok.status).toBe(201);
  });

  it("cancels a pending command, but only once", async () => {
    const o = await owner("cancel");
    const { device } = await enrolled(o);
    const { body } = await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOCK" });
    const path = `/api/devices/${device.id}/commands/${body.command.id}/cancel`;

    const first = await o.api.post(path);
    expect(first.body.command.status).toBe("CANCELLED");
    expect((await o.api.post(path)).status).toBe(409);
  });
});

describe("agent", () => {
  it("rejects missing, wrong and user tokens", async () => {
    const o = await owner("agent-auth");
    expect((await req().get("/api/agent/commands")).status).toBe(401);
    expect((await as("dg_wrong").get("/api/agent/commands")).status).toBe(401);
    const userToken = (await o.api.get("/api/auth/me")).request.header.Authorization.split(" ")[1];
    expect((await as(userToken).get("/api/agent/commands")).status).toBe(401);
  });

  it("hands each pending command out exactly once, even to simultaneous polls", async () => {
    const o = await owner("poll");
    const { device, agent } = await enrolled(o);
    for (const type of ["LOCATE", "ALARM", "LOCK"]) {
      await o.api.post(`/api/devices/${device.id}/commands`, { type });
    }

    const [a, b] = await Promise.all([agent.get("/api/agent/commands"), agent.get("/api/agent/commands")]);
    const ids = [...a.body.commands, ...b.body.commands].map((c) => c.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);

    expect((await agent.get("/api/agent/commands")).body.commands).toEqual([]);
    const row = await prisma.device.findUnique({ where: { id: device.id } });
    expect(row.lastSeenAt).not.toBeNull();
  });

  it("records results and locations, once", async () => {
    const o = await owner("result");
    const { device, agent } = await enrolled(o);
    await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOCATE" });
    const [cmd] = (await agent.get("/api/agent/commands")).body.commands;
    const path = `/api/agent/commands/${cmd.id}/result`;

    expect((await agent.post(path, { status: "SUCCEEDED" })).status).toBe(400); // LOCATE needs a location
    const location = { latitude: 51.5007, longitude: -0.1246, accuracyMeters: 12 };
    const ok = await agent.post(path, { status: "SUCCEEDED", location });
    expect(ok.status).toBe(200);
    expect(ok.body.command.status).toBe("SUCCEEDED");
    expect((await agent.post(path, { status: "FAILED" })).status).toBe(409);

    const events = (await o.api.get(`/api/devices/${device.id}/events`)).body.events;
    const loc = events.find((e) => e.type === "LOCATION_REPORTED");
    expect(loc.data).toMatchObject(location);
  });

  it("can't touch another device's commands", async () => {
    const o = await owner("cross");
    const phone = await enrolled(o, "Phone");
    const laptop = await enrolled(o, "Laptop");
    await o.api.post(`/api/devices/${phone.device.id}/commands`, { type: "LOCATE" });
    const [cmd] = (await phone.agent.get("/api/agent/commands")).body.commands;

    const res = await laptop.agent.post(`/api/agent/commands/${cmd.id}/result`, { status: "FAILED" });
    expect(res.status).toBe(404);
  });

  it("doesn't deliver expired commands", async () => {
    const o = await owner("expiry");
    const { device, agent } = await enrolled(o);
    await o.api.post(`/api/devices/${device.id}/commands`, { type: "ALARM", expiresInMinutes: 1 });
    advance(2 * 60_000);

    expect((await agent.get("/api/agent/commands")).body.commands).toEqual([]);
    const list = await o.api.get(`/api/devices/${device.id}/commands`);
    expect(list.body.commands[0].status).toBe("EXPIRED");
  });

  it("accepts periodic locations only in lost mode", async () => {
    const o = await owner("lost");
    const { device, agent } = await enrolled(o);
    const point = { latitude: 48.8584, longitude: 2.2945 };

    expect((await agent.post("/api/agent/location", point)).status).toBe(409);

    await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOST_MODE_ON", payload: { message: "Reward if found" } });
    const [cmd] = (await agent.get("/api/agent/commands")).body.commands;
    expect(cmd.payload).toEqual({ message: "Reward if found", locationIntervalSeconds: 300 });
    await agent.post(`/api/agent/commands/${cmd.id}/result`, { status: "SUCCEEDED" });

    expect((await o.api.get(`/api/devices/${device.id}`)).body.device.lostMode).toBe(true);
    expect((await agent.post("/api/agent/location", point)).status).toBe(204);
    expect((await agent.post("/api/agent/location", { latitude: 200, longitude: 0 })).status).toBe(400);
    expect((await agent.post("/api/agent/location", { ...point, batteryPercent: 150 })).status).toBe(400);
    expect((await agent.post("/api/agent/location", { ...point, batteryPercent: 42 })).status).toBe(204);
    const reports = await prisma.event.findMany({ where: { deviceId: device.id, type: "LOCATION_REPORTED" } });
    expect(reports.map((e) => e.data.batteryPercent ?? null).sort()).toEqual([42, null]);
  });

  it("records a lost-mode IP trail, at most every 15 minutes per address", async () => {
    const o = await owner("trail");
    const { device, agent } = await enrolled(o, "Laptop");
    // Read from the database: the owner's 15-minute session expires during this test.
    const trail = () => prisma.event.findMany({ where: { deviceId: device.id, type: "LOST_MODE_CHECK_IN" } });

    await agent.get("/api/agent/commands");
    expect(await trail()).toHaveLength(0); // not lost: nothing recorded

    await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOST_MODE_ON" });
    const [cmd] = (await agent.get("/api/agent/commands")).body.commands;
    await agent.post(`/api/agent/commands/${cmd.id}/result`, { status: "SUCCEEDED" });

    await agent.get("/api/agent/commands");
    await agent.get("/api/agent/commands");
    const first = await trail();
    expect(first).toHaveLength(1);
    expect(first[0].ip).toBeTruthy();

    advance(16 * 60_000);
    await agent.get("/api/agent/commands");
    expect(await trail()).toHaveLength(2);
  });

  it("tells the agent who it is and restores its lost-mode settings", async () => {
    const o = await owner("me");
    const { device, agent } = await enrolled(o, "Work phone");

    expect((await as("dg_wrong").get("/api/agent/me")).status).toBe(401);
    const before = await agent.get("/api/agent/me");
    expect(before.status).toBe(200);
    expect(before.body).toEqual({
      device: { id: device.id, name: "Work phone", platform: "ANDROID", lostMode: false },
      lostModeSettings: null,
      push: null, // FCM isn't configured in tests
    });

    const payload = { message: "Please call", contactPhone: "+15550100", locationIntervalSeconds: 120 };
    await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOST_MODE_ON", payload });
    const [cmd] = (await agent.get("/api/agent/commands")).body.commands;
    await agent.post(`/api/agent/commands/${cmd.id}/result`, { status: "SUCCEEDED" });

    const after = await agent.get("/api/agent/me");
    expect(after.body.device.lostMode).toBe(true);
    expect(after.body.lostModeSettings).toEqual(payload);
  });
});

describe("revoking a device", () => {
  it("needs a 2FA code, cuts off the token, and cancels open commands", async () => {
    const o = await owner("revoke");
    const { device, agent } = await enrolled(o);
    const { body } = await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOCK" });

    expect((await o.api.post(`/api/devices/${device.id}/revoke`)).status).toBe(400);
    const res = await o.api.post(`/api/devices/${device.id}/revoke`, { code: await nextCode(o.secret) });
    expect(res.status).toBe(200);
    expect(res.body.device.revokedAt).not.toBeNull();

    expect((await agent.get("/api/agent/commands")).status).toBe(401);
    const cmd = await prisma.command.findUnique({ where: { id: body.command.id } });
    expect(cmd.status).toBe("CANCELLED");
    expect((await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOCATE" })).status).toBe(409);

    expect((await o.api.get("/api/devices")).body.devices).toEqual([]);
    expect((await o.api.get("/api/devices?includeRevoked=true")).body.devices).toHaveLength(1);

    const types = (await o.api.get("/api/events")).body.events.map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(["DEVICE_ENROLLED", "DEVICE_REVOKED"]));
  });
});
