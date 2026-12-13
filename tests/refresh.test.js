import { describe, it, expect } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/config/database.js";
import { useTestEnv, PASSWORD } from "./helpers.js";

const { run, req, as, owner, advance, nextCode } = useTestEnv();
const DAY = 24 * 60 * 60 * 1000;

// supertest's agent keeps cookies between requests, like a browser.
const browser = () => request.agent(createApp());
const cookieOf = (res) => (res.headers["set-cookie"] ?? []).find((c) => c.startsWith("dg_refresh="));
const tokenOf = (res) => cookieOf(res)?.split(";")[0].split("=")[1];
const withCookie = (token) => req().post("/api/auth/refresh").set("Cookie", `dg_refresh=${token}`);

async function signedIn(tag) {
  const email = `${tag}-${run}@test.local`;
  await req().post("/api/auth/signup").send({ email, password: PASSWORD });
  const b = browser();
  const res = await b.post("/api/auth/login").send({ email, password: PASSWORD });
  return { b, res, email };
}

describe("refresh tokens", () => {
  it("are set as a locked-down cookie, never in the response body", async () => {
    const { res } = await signedIn("rt-cookie");
    expect(res.status).toBe(200);
    const cookie = cookieOf(res);
    expect(cookie).toMatch(/^dg_refresh=dgr_[A-Za-z0-9_-]{43};/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/auth/);
    expect(JSON.stringify(res.body)).not.toContain("dgr_");
    expect(res.body.accessToken).toBeTruthy();

    const row = await prisma.refreshToken.findFirst({ where: { user: { email: `rt-cookie-${run}@test.local` } } });
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/); // only the hash is stored
  });

  it("give a new access token and rotate on every use", async () => {
    const { b, res: login } = await signedIn("rt-rotate");
    advance(16 * 60_000); // the access token has expired
    expect((await as(login.body.accessToken).get("/api/auth/me")).status).toBe(401);

    const r1 = await b.post("/api/auth/refresh");
    expect(r1.status).toBe(200);
    expect(tokenOf(r1)).not.toBe(tokenOf(login));
    expect((await as(r1.body.accessToken).get("/api/auth/me")).body.user.email).toMatch(/^rt-rotate/);

    advance(60_000);
    const r2 = await b.post("/api/auth/refresh");
    expect(r2.status).toBe(200);
    expect(tokenOf(r2)).not.toBe(tokenOf(r1));
  });

  it("end the whole sign-in when a used token comes back (theft), and say so", async () => {
    const { b, res: login, email } = await signedIn("rt-reuse");
    const stolen = tokenOf(login);
    const r1 = await b.post("/api/auth/refresh"); // the owner refreshes
    expect(r1.status).toBe(200);

    advance(60_000); // past the two-tabs grace period
    const thief = await withCookie(stolen);
    expect(thief.status).toBe(401);
    expect(thief.body.error.code).toBe("SESSION_INVALID");
    expect(cookieOf(thief)).toMatch(/Expires=Thu, 01 Jan 1970/); // told to forget the cookie

    // The owner's newer token stopped working too: the server can't tell who is who.
    expect((await b.post("/api/auth/refresh")).status).toBe(401);
    const user = await prisma.user.findUnique({ where: { email } });
    expect(await prisma.event.count({ where: { userId: user.id, type: "REFRESH_TOKEN_REUSED" } })).toBe(1);
  });

  it("let two tabs refresh at the same moment", async () => {
    const { res: login } = await signedIn("rt-tabs");
    const token = tokenOf(login);
    const [a, b] = await Promise.all([withCookie(token), withCookie(token)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    // Exactly one of them rotated the cookie; the other got only an access token.
    expect([cookieOf(a), cookieOf(b)].filter(Boolean)).toHaveLength(1);
    expect(a.body.accessToken && b.body.accessToken).toBeTruthy();
  });

  it("keep the 2FA level of the sign-in, and drop it when 2FA is turned off", async () => {
    const o = await owner("rt-mfa");
    const b = browser();
    const { body: step1 } = await b.post("/api/auth/login").send({ email: o.email, password: PASSWORD });
    await b.post("/api/auth/login/verify").send({ mfaToken: step1.mfaToken, code: await nextCode(o.secret) });

    const refreshed = await b.post("/api/auth/refresh");
    expect((await as(refreshed.body.accessToken).get("/api/devices")).status).toBe(200);

    await as(refreshed.body.accessToken).post("/api/auth/2fa/disable", { password: PASSWORD, code: await nextCode(o.secret) });
    advance(60_000);
    const after = await b.post("/api/auth/refresh");
    expect(after.status).toBe(200);
    expect((await as(after.body.accessToken).get("/api/devices")).status).toBe(403);
  });

  it("expire when unused for 7 days, and 30 days after sign-in at the latest", async () => {
    const idle = await signedIn("rt-idle");
    advance(8 * DAY);
    expect((await idle.b.post("/api/auth/refresh")).status).toBe(401);

    const busy = await signedIn("rt-max");
    let status = 200;
    let days = 0;
    while (status === 200 && days < 40) {
      advance(6 * DAY);
      days += 6;
      status = (await busy.b.post("/api/auth/refresh")).status;
    }
    expect(status).toBe(401);
    expect(days).toBe(30); // 6, 12, 18, 24 work; at 30 days the sign-in ends
  });

  it("stop working after sign-out, sign-out everywhere and a password change", async () => {
    const out = await signedIn("rt-logout");
    const res = await out.b.post("/api/auth/logout");
    expect(res.status).toBe(204);
    expect(cookieOf(res)).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect((await withCookie(tokenOf(out.res))).status).toBe(401);

    const everywhere = await signedIn("rt-everywhere");
    await everywhere.b.post("/api/auth/logout-all").set("Authorization", `Bearer ${everywhere.res.body.accessToken}`);
    expect((await withCookie(tokenOf(everywhere.res))).status).toBe(401);

    const pw = await signedIn("rt-password");
    const second = browser(); // another browser signed in to the same account
    const other2 = await second.post("/api/auth/login").send({ email: pw.email, password: PASSWORD });
    const changed = await pw.b
      .post("/api/auth/password")
      .set("Authorization", `Bearer ${pw.res.body.accessToken}`)
      .send({ currentPassword: PASSWORD, newPassword: "an even better passphrase" });
    expect(changed.status).toBe(200);
    expect(tokenOf(changed)).toBeTruthy(); // this browser gets a new session...
    expect((await pw.b.post("/api/auth/refresh")).status).toBe(200);
    expect((await withCookie(tokenOf(other2))).status).toBe(401); // ...the other one is signed out
  });

  it("refuse missing or made-up tokens", async () => {
    expect((await req().post("/api/auth/refresh")).status).toBe(401);
    expect((await withCookie("dgr_" + "x".repeat(43))).status).toBe(401);
    expect((await withCookie("something-else")).status).toBe(401);
    expect((await req().post("/api/auth/logout")).status).toBe(204); // harmless without a cookie
  });
});

