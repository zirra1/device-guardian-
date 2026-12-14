import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { connectRedis, disconnectRedis, redis } from "../src/config/redis.js";
import { useTestEnv } from "./helpers.js";

// Runs only with a Redis to test against, e.g.:
//   TEST_REDIS_URL=redis://127.0.0.1:6379/15 npm test
// Use a spare database number: these tests delete the dg:rl:* keys in it.
const url = process.env.TEST_REDIS_URL;
const { run } = useTestEnv();

describe.skipIf(!url)("rate limits in Redis", () => {
  beforeAll(async () => {
    await connectRedis(url);
    for await (const keys of redis().scanIterator({ MATCH: "dg:rl:*" })) if (keys.length) await redis().del(keys);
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
