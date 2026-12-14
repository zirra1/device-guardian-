import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { connectRedis, disconnectRedis, redis } from "../src/config/redis.js";
import { throttled } from "../src/services/alertService.js";
import { startWakeSharing, stopWakeSharing, waitForWake, wakeDevice } from "../src/services/wakeService.js";
import { useTestEnv } from "./helpers.js";

// Runs only with a Redis to test against, e.g.:
//   TEST_REDIS_URL=redis://127.0.0.1:6379/15 npm test
// Use a spare database number: these tests delete the dg:* keys in it.
const url = process.env.TEST_REDIS_URL;
const { run } = useTestEnv();

describe.skipIf(!url)("rate limits in Redis", () => {
  beforeAll(async () => {
    await connectRedis(url);
    for await (const keys of redis().scanIterator({ MATCH: "dg:*" })) if (keys.length) await redis().del(keys);
  });
  afterAll(disconnectRedis);

  const failLogin = (app) =>
    request(app).post("/api/auth/login").send({ email: `nobody-${run}@test.local`, password: "wrong password" });

  it("share one counter between server processes", async () => {
    // Two apps stand for two server processes behind a load balancer.
    const a = createApp();
    const b = createApp();
    for (let i = 0; i < 5; i++) expect((await failLogin(a)).status).toBe(401);
    for (let i = 0; i < 5; i++) expect((await failLogin(b)).status).toBe(401);
    // 10 failures in total: the 11th is refused, whichever process gets it.
    expect((await failLogin(a)).status).toBe(429);
    expect((await failLogin(b)).status).toBe(429);
  });

  it("store prefixed keys that expire with the window", async () => {
    const keys = [];
    for await (const batch of redis().scanIterator({ MATCH: "dg:rl:login:*" })) keys.push(...batch);
    expect(keys.length).toBeGreaterThan(0);
    const ttl = await redis().pTTL(keys[0]);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(15 * 60 * 1000);
  });

  it("report Redis in the health check", async () => {
    expect((await request(createApp()).get("/health")).body).toEqual({ status: "ok", database: "ok", redis: "ok" });
  });

  it("let requests through, rather than lock you out, if Redis goes away", async () => {
    const app = createApp();
    redis().destroy(); // Redis unreachable from now on
    const errors = [];
    const original = console.error;
    console.error = (...args) => errors.push(args.join(" "));
    try {
      const res = await request(app).post("/api/auth/signup").send({ email: `outage-${run}@test.local`, password: "correct horse battery" });
      expect(res.status).toBe(201); // served, though the counter couldn't be updated
      expect((await request(app).get("/health")).body).toMatchObject({ status: "degraded", redis: "unreachable" });
    } finally {
      console.error = original;
    }
    await disconnectRedis();
    await connectRedis(url); // for afterAll
  });
});

describe.skipIf(!url)("alert throttling in Redis", () => {
  beforeAll(() => connectRedis(url));
  afterAll(disconnectRedis);
  const key = () => `user-${run}:LOGIN_FAILED:${Math.random()}`;

  it("lets exactly one of many simultaneous senders through", async () => {
    // As if 10 server processes logged the same kind of event at once.
    const k = key();
    const results = await Promise.all(Array.from({ length: 10 }, () => throttled(k, 60_000)));
    expect(results.filter((t) => t === false)).toHaveLength(1);
    expect(await redis().pTTL(`dg:alert:${k}`)).toBeGreaterThan(59_000);
  });

  it("lets the next one through once the window has passed", async () => {
    const k = key();
    expect(await throttled(k, 300)).toBe(false);
    expect(await throttled(k, 300)).toBe(true);
    await new Promise((r) => setTimeout(r, 400)); // Redis deleted the key
    expect(await throttled(k, 300)).toBe(false);
  });

  it("falls back to memory if Redis goes away, so alerts still go out (and still throttle)", async () => {
    redis().destroy();
    const warn = console.warn;
    const warnings = [];
    console.warn = (m) => warnings.push(m);
    try {
      const k = key();
      expect(await throttled(k, 60_000)).toBe(false);
      expect(await throttled(k, 60_000)).toBe(true);
      expect(warnings.join()).toMatch(/Redis unavailable/);
    } finally {
      console.warn = warn;
    }
    await disconnectRedis();
    await connectRedis(url);
  });
});

describe.skipIf(!url)("long-poll wake-ups through Redis", () => {
  let outside; // a separate connection, standing in for another server process
  beforeAll(async () => {
    await connectRedis(url);
    await startWakeSharing();
    outside = redis().duplicate();
    await outside.connect();
  });
  afterAll(async () => {
    stopWakeSharing();
    await outside.close();
    await disconnectRedis();
  });
  const settle = () => new Promise((r) => setTimeout(r, 100));

  it("wakes a laptop waiting here when another process queues its command", async () => {
    const waiting = waitForWake("device-a", 5);
    await outside.publish("dg:wake", JSON.stringify({ deviceId: "device-a", from: "another-process" }));
    expect(await waiting).toBe(true);
  });

  it("tells the other processes when a command is queued here", async () => {
    const heard = [];
    const listener = outside.duplicate();
    await listener.connect();
    await listener.subscribe("dg:wake", (m) => heard.push(JSON.parse(m).deviceId));
    wakeDevice({ id: "device-b", platform: "MACOS" });
    await settle();
    expect(heard).toEqual(["device-b"]);
    await listener.close();
  });

  it("ignores its own messages coming back, so a laptop isn't woken twice", async () => {
    const first = waitForWake("device-c", 5);
    wakeDevice({ id: "device-c", platform: "MACOS" });
    expect(await first).toBe(true); // woken directly, at once
    // The laptop checks in and waits again; the echo from Redis must not wake it.
    expect(await waitForWake("device-c", 0.5)).toBe(false);
  });

  it("ignores malformed messages and other devices", async () => {
    const waiting = waitForWake("device-d", 0.5);
    await outside.publish("dg:wake", "not json");
    await outside.publish("dg:wake", JSON.stringify({ deviceId: "device-zzz", from: "x" }));
    expect(await waiting).toBe(false);
  });
});
