import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import request from "supertest";
import { generate } from "otplib";
import { createApp } from "../src/app.js";
import { prisma } from "../src/config/database.js";

const run = crypto.randomUUID().slice(0, 8);
const PASSWORD = "correct horse battery";

// Each TOTP code can be used once, and the server accepts codes from roughly
// "now" only. So the tests fake the clock (Date only; real timers keep
// working) and move it forward one 30-second window per new code.
let clock;
beforeAll(() => {
  clock = Date.now();
  vi.useFakeTimers({ toFake: ["Date"], now: clock });
});
afterAll(async () => {
  vi.useRealTimers();
  await prisma.user.deleteMany({ where: { email: { endsWith: `-${run}@test.local` } } });
  await prisma.$disconnect();
});
const nextCode = (secret) => {
  clock += 30_000;
  vi.setSystemTime(clock);
  return generate({ secret });
};

let app;
beforeEach(() => {
  app = createApp(); // fresh rate-limit counters per test
});

const post = (path, body, token) => {
  const r = request(app).post(path).send(body);
  return token ? r.set("Authorization", `Bearer ${token}`) : r;
};

// Sign up, log in, and turn 2FA on. Returns what later steps need.
async function userWith2fa(tag) {
  const email = `${tag}-${run}@test.local`;
  await post("/api/auth/signup", { email, password: PASSWORD });
  const { body: login } = await post("/api/auth/login", { email, password: PASSWORD });
  const { body: setup } = await post("/api/auth/2fa/setup", {}, login.accessToken);
  const { body: enabled } = await post("/api/auth/2fa/enable", { code: await nextCode(setup.secret) }, login.accessToken);
  return { email, secret: setup.secret, accessToken: login.accessToken, recoveryCodes: enabled.recoveryCodes };
}

describe("2FA setup and enable", () => {
  it("issues a QR code, stores the secret encrypted, and needs a valid code to enable", async () => {
    const email = `setup-${run}@test.local`;
    await post("/api/auth/signup", { email, password: PASSWORD });
    const { body: login } = await post("/api/auth/login", { email, password: PASSWORD });

    const setup = await post("/api/auth/2fa/setup", {}, login.accessToken);
    expect(setup.status).toBe(200);
    expect(setup.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/Device%20Guardian:/);
    expect(setup.body.qrCodeDataUrl).toMatch(/^data:image\/png;base64,/);

    const row = await prisma.user.findUnique({ where: { email } });
    expect(row.totpSecret.startsWith("v1.")).toBe(true);
    expect(row.totpSecret).not.toContain(setup.body.secret);
    expect(row.totpEnabled).toBe(false); // not active until confirmed

    const wrong = await post("/api/auth/2fa/enable", { code: "000000" }, login.accessToken);
    expect(wrong.status).toBe(401);

    const ok = await post("/api/auth/2fa/enable", { code: await nextCode(setup.body.secret) }, login.accessToken);
    expect(ok.status).toBe(200);
    expect(ok.body.recoveryCodes).toHaveLength(10);
    expect(ok.body.recoveryCodes[0]).toMatch(/^[2-9a-z]{5}-[2-9a-z]{5}$/);

    const stored = await prisma.recoveryCode.findMany({ where: { userId: row.id } });
    expect(stored).toHaveLength(10);
    expect(stored.map((c) => c.codeHash)).not.toContain(ok.body.recoveryCodes[0]); // hashes only

    const again = await post("/api/auth/2fa/setup", {}, login.accessToken);
    expect(again.status).toBe(409);
  });
});

describe("two-step login", () => {
  it("returns an mfaToken (not an access token) and completes with a code", async () => {
    const u = await userWith2fa("twostep");

    const step1 = await post("/api/auth/login", { email: u.email, password: PASSWORD });
    expect(step1.status).toBe(200);
    expect(step1.body).toEqual({ mfaRequired: true, mfaToken: expect.any(String) });

    // The mfaToken must not open protected routes.
    const sneaky = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${step1.body.mfaToken}`);
    expect(sneaky.status).toBe(401);

    const step2 = await post("/api/auth/login/verify", { mfaToken: step1.body.mfaToken, code: await nextCode(u.secret) });
    expect(step2.status).toBe(200);
    expect(step2.body.recoveryCodesRemaining).toBe(10);

    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${step2.body.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.user.totpEnabled).toBe(true);
  });

  it("refuses a code that was already used (replay)", async () => {
    const u = await userWith2fa("replay");
    const code = await nextCode(u.secret);

    const { body: a } = await post("/api/auth/login", { email: u.email, password: PASSWORD });
    expect((await post("/api/auth/login/verify", { mfaToken: a.mfaToken, code })).status).toBe(200);

    const { body: b } = await post("/api/auth/login", { email: u.email, password: PASSWORD });
    expect((await post("/api/auth/login/verify", { mfaToken: b.mfaToken, code })).status).toBe(401);
  });

  it("refuses an access token or a forged token in place of the mfaToken", async () => {
    const u = await userWith2fa("forged");
    const code = await nextCode(u.secret);
    expect((await post("/api/auth/login/verify", { mfaToken: u.accessToken, code })).status).toBe(401);
    expect((await post("/api/auth/login/verify", { mfaToken: "not.a.jwt", code })).status).toBe(401);
  });

  it("accepts each recovery code once, in any letter case or format", async () => {
    const u = await userWith2fa("recovery");
    const typed = u.recoveryCodes[0].toUpperCase().replace("-", " ");

    const { body: a } = await post("/api/auth/login", { email: u.email, password: PASSWORD });
    const first = await post("/api/auth/login/verify", { mfaToken: a.mfaToken, recoveryCode: typed });
    expect(first.status).toBe(200);
    expect(first.body.recoveryCodesRemaining).toBe(9);

    const { body: b } = await post("/api/auth/login", { email: u.email, password: PASSWORD });
    const second = await post("/api/auth/login/verify", { mfaToken: b.mfaToken, recoveryCode: typed });
    expect(second.status).toBe(401);
  });

  it("locks the account after 5 wrong codes, even for the right code", async () => {
    const u = await userWith2fa("lockout");
    const { body } = await post("/api/auth/login", { email: u.email, password: PASSWORD });

    for (let i = 0; i < 5; i++) {
      const r = await post("/api/auth/login/verify", { mfaToken: body.mfaToken, code: "123456" });
      expect(r.status).toBe(401);
    }
    const locked = await post("/api/auth/login/verify", { mfaToken: body.mfaToken, code: await nextCode(u.secret) });
    expect(locked.status).toBe(429);
  });

  it("requires exactly one of code / recoveryCode", async () => {
    const res = await post("/api/auth/login/verify", { mfaToken: "x" });
    expect(res.status).toBe(400);
  });
});

describe("managing 2FA", () => {
  it("regenerating recovery codes invalidates the old ones", async () => {
    const u = await userWith2fa("regen");
    const res = await post("/api/auth/2fa/recovery-codes", { code: await nextCode(u.secret) }, u.accessToken);
    expect(res.status).toBe(200);
    expect(res.body.recoveryCodes).not.toContain(u.recoveryCodes[0]);

    const { body } = await post("/api/auth/login", { email: u.email, password: PASSWORD });
    const old = await post("/api/auth/login/verify", { mfaToken: body.mfaToken, recoveryCode: u.recoveryCodes[0] });
    expect(old.status).toBe(401);
  });

  it("disabling needs the password and a code, then login is one step again", async () => {
    const u = await userWith2fa("disable");

    const noPw = await post("/api/auth/2fa/disable", { password: "wrong password", code: await nextCode(u.secret) }, u.accessToken);
    expect(noPw.status).toBe(401);

    const ok = await post("/api/auth/2fa/disable", { password: PASSWORD, code: await nextCode(u.secret) }, u.accessToken);
    expect(ok.status).toBe(204);

    const row = await prisma.user.findUnique({ where: { email: u.email } });
    expect(row.totpSecret).toBeNull();
    expect(await prisma.recoveryCode.count({ where: { userId: row.id } })).toBe(0);

    const login = await post("/api/auth/login", { email: u.email, password: PASSWORD });
    expect(login.body.accessToken).toEqual(expect.any(String));

    const types = (await prisma.event.findMany({ where: { userId: row.id }, orderBy: { createdAt: "asc" } })).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(["MFA_ENABLED", "MFA_DISABLED"]));
  });
});
