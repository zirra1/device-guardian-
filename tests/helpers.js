import { beforeAll, afterAll, beforeEach, vi, expect } from "vitest";
import request from "supertest";
import { generate } from "otplib";
import { createApp } from "../src/app.js";
import { prisma } from "../src/config/database.js";

export const PASSWORD = "correct horse battery";

// Call once at the top of a test file. Registers the hooks the device tests
// need and returns helpers bound to them:
//  * a fake clock (Date only), so each 2FA code is fresh and expiry/timeouts
//    can be tested without waiting
//  * a fresh app per test (independent rate-limit counters)
//  * cleanup of every user the file created
export function useTestEnv() {
  const run = crypto.randomUUID().slice(0, 8);
  let clock;
  let app;

  beforeAll(() => {
    clock = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: clock });
  });
  beforeEach(() => {
    app = createApp();
  });
  afterAll(async () => {
    vi.useRealTimers();
    await prisma.user.deleteMany({ where: { email: { endsWith: `-${run}@test.local` } } });
    await prisma.$disconnect();
  });

  const advance = (ms) => {
    clock += ms;
    vi.setSystemTime(clock);
  };
  const nextCode = (secret) => {
    advance(30_000); // next 30-second TOTP window
    return generate({ secret });
  };

  const req = () => request(app);
  const as = (token) => ({
    get: (path) => request(app).get(path).set("Authorization", `Bearer ${token}`),
    post: (path, body = {}) => request(app).post(path).set("Authorization", `Bearer ${token}`).send(body),
    put: (path, body = {}) => request(app).put(path).set("Authorization", `Bearer ${token}`).send(body),
    delete: (path) => request(app).delete(path).set("Authorization", `Bearer ${token}`),
  });

  // Signs up, turns 2FA on, and logs in with 2FA. Returns the 2FA session
  // (`api`) plus the pre-2FA token and the TOTP secret.
  async function owner(tag) {
    const email = `${tag}-${run}@test.local`;
    await req().post("/api/auth/signup").send({ email, password: PASSWORD });
    const { body: first } = await req().post("/api/auth/login").send({ email, password: PASSWORD });
    const { body: setup } = await as(first.accessToken).post("/api/auth/2fa/setup");
    const { body: enabled } = await as(first.accessToken).post("/api/auth/2fa/enable", { code: await nextCode(setup.secret) });

    const { body: step1 } = await req().post("/api/auth/login").send({ email, password: PASSWORD });
    const { body: step2 } = await req()
      .post("/api/auth/login/verify")
      .send({ mfaToken: step1.mfaToken, code: await nextCode(setup.secret) });

    return {
      email,
      secret: setup.secret,
      recoveryCodes: enabled.recoveryCodes,
      oldToken: first.accessToken,
      accessToken: step2.accessToken,
      api: as(step2.accessToken),
    };
  }

  async function enrolled(o, name = "Pixel 9") {
    const res = await o.api.post("/api/devices", { name, platform: "ANDROID" });
    expect(res.status).toBe(201);
    return { device: res.body.device, agent: as(res.body.deviceToken), token: res.body.deviceToken };
  }

  return { run, req, as, owner, enrolled, advance, nextCode };
}
