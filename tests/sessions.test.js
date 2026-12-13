import { describe, it, expect } from "vitest";
import { prisma } from "../src/config/database.js";
import { useTestEnv, PASSWORD } from "./helpers.js";

const { run, req, as, owner, nextCode } = useTestEnv();
const NEW_PASSWORD = "an even longer new passphrase";

const login = (email, password) => req().post("/api/auth/login").send({ email, password });

describe("changing the password (2FA account)", () => {
  it("validates the request", async () => {
    const o = await owner("pw-validate");
    const path = "/api/auth/password";
    const code = () => nextCode(o.secret);

    expect((await o.api.post(path, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(400); // no 2FA code
    expect((await o.api.post(path, { currentPassword: "wrong password", newPassword: NEW_PASSWORD, code: await code() })).status).toBe(401);
    expect((await o.api.post(path, { currentPassword: PASSWORD, newPassword: PASSWORD, code: await code() })).status).toBe(400); // unchanged
    expect((await o.api.post(path, { currentPassword: PASSWORD, newPassword: "short", code: await code() })).status).toBe(400);
  });

  it("changes it, ends every other session, and keeps the caller signed in", async () => {
    const o = await owner("pw-change");

    // A second session (e.g. a laptop that was stolen while logged in).
    const { body: s1 } = await login(o.email, PASSWORD);
    const { body: s2 } = await req().post("/api/auth/login/verify").send({ mfaToken: s1.mfaToken, code: await nextCode(o.secret) });
    const laptop = as(s2.accessToken);
    expect((await laptop.get("/api/auth/me")).status).toBe(200);

    // A half-finished login started before the change.
    const { body: pending } = await login(o.email, PASSWORD);

    const res = await o.api.post("/api/auth/password", {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
      code: await nextCode(o.secret),
    });
    expect(res.status).toBe(200);

    const stale = await o.api.get("/api/auth/me");
    expect(stale.status).toBe(401); // caller's old token
    expect(stale.body.error.code).toBe("SESSION_INVALID");
    expect((await laptop.get("/api/auth/me")).status).toBe(401); // other session
    const finish = await req().post("/api/auth/login/verify").send({ mfaToken: pending.mfaToken, code: await nextCode(o.secret) });
    expect(finish.status).toBe(401); // half-finished login

    // The fresh token works, still counts as a 2FA session, and can manage devices.
    const fresh = as(res.body.accessToken);
    expect((await fresh.get("/api/devices")).status).toBe(200);

    expect((await login(o.email, PASSWORD)).status).toBe(401);
    expect((await login(o.email, NEW_PASSWORD)).body.mfaRequired).toBe(true);

    const user = await prisma.user.findUnique({ where: { email: o.email } });
    expect(await prisma.event.count({ where: { userId: user.id, type: "PASSWORD_CHANGED" } })).toBe(1);
  });
});

describe("changing the password (account without 2FA)", () => {
  it("needs only the current password", async () => {
    const email = `no2fa-pw-${run}@test.local`;
    await req().post("/api/auth/signup").send({ email, password: PASSWORD });
    const { body } = await login(email, PASSWORD);

    const res = await as(body.accessToken).post("/api/auth/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);
    expect((await login(email, NEW_PASSWORD)).status).toBe(200);
  });
});

describe("sign out everywhere", () => {
  it("invalidates every existing token, including the caller's", async () => {
    const o = await owner("logout-all");
    const { body: s1 } = await login(o.email, PASSWORD);
    const { body: s2 } = await req().post("/api/auth/login/verify").send({ mfaToken: s1.mfaToken, code: await nextCode(o.secret) });
    const other = as(s2.accessToken);

    expect((await o.api.post("/api/auth/logout-all")).status).toBe(204);
    expect((await o.api.get("/api/auth/me")).status).toBe(401);
    expect((await other.get("/api/auth/me")).status).toBe(401);

    // Logging in again works, and the event is in the log.
    const { body: a } = await login(o.email, PASSWORD);
    const { body: b } = await req().post("/api/auth/login/verify").send({ mfaToken: a.mfaToken, code: await nextCode(o.secret) });
    const types = (await as(b.accessToken).get("/api/events")).body.events.map((e) => e.type);
    expect(types).toContain("SESSIONS_REVOKED");
  });
});
