import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { createApp } from "../src/app.js";
import { prisma } from "../src/config/database.js";

// Unique per run so tests never collide with old data or each other.
const run = crypto.randomUUID().slice(0, 8);
const newEmail = (tag) => `${tag}-${run}@test.local`;
const PASSWORD = "correct horse battery";

afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: { endsWith: `-${run}@test.local` } } });
  await prisma.$disconnect();
});

describe("POST /api/auth/signup", () => {
  const app = createApp();

  it("creates a user, normalises the email, and never returns the hash", async () => {
    const email = newEmail("signup");
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ email: `  ${email.toUpperCase()} `, password: PASSWORD });

    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe(email);
    expect(res.body.user).not.toHaveProperty("passwordHash");

    const row = await prisma.user.findUnique({ where: { email } });
    expect(row.passwordHash).toMatch(/^\$2[aby]\$10\$/); // a bcrypt hash, not the password
    const events = await prisma.event.findMany({ where: { userId: row.id } });
    expect(events.map((e) => e.type)).toEqual(["USER_SIGNED_UP"]);
  });

  it("rejects a duplicate email with 409", async () => {
    const email = newEmail("dup");
    await request(app).post("/api/auth/signup").send({ email, password: PASSWORD });
    const res = await request(app).post("/api/auth/signup").send({ email, password: PASSWORD });
    expect(res.status).toBe(409);
  });

  it("rejects invalid input with 400 and field details", async () => {
    const res = await request(app).post("/api/auth/signup").send({ email: "not-an-email", password: "short" });
    expect(res.status).toBe(400);
    const paths = res.body.error.details.map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(["email", "password"]));
  });

  it("rejects passwords over bcrypt's 72-byte limit", async () => {
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ email: newEmail("long"), password: "a".repeat(73) });
    expect(res.status).toBe(400);
  });
});

describe("POST /api/auth/login and GET /api/auth/me", () => {
  const app = createApp();
  const email = newEmail("login");

  it("logs in with correct credentials and the token opens /me", async () => {
    await request(app).post("/api/auth/signup").send({ email, password: PASSWORD });

    const login = await request(app).post("/api/auth/login").send({ email, password: PASSWORD });
    expect(login.status).toBe(200);
    expect(login.body.tokenType).toBe("Bearer");

    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${login.body.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
  });

  it("gives the same 401 for a wrong password and an unknown email", async () => {
    const wrongPw = await request(app).post("/api/auth/login").send({ email, password: "wrong password!!" });
    const noUser = await request(app).post("/api/auth/login").send({ email: newEmail("ghost"), password: PASSWORD });
    expect(wrongPw.status).toBe(401);
    expect(noUser.status).toBe(401);
    expect(wrongPw.body).toEqual(noUser.body);

    const user = await prisma.user.findUnique({ where: { email } });
    const failed = await prisma.event.count({ where: { userId: user.id, type: "LOGIN_FAILED" } });
    expect(failed).toBeGreaterThanOrEqual(1);
  });

  it("rejects missing, forged and wrong-type tokens on /me", async () => {
    const user = await prisma.user.findUnique({ where: { email } });

    const none = await request(app).get("/api/auth/me");
    expect(none.status).toBe(401);

    const forged = jwt.sign({ typ: "access" }, "not-the-real-secret-not-the-real-secret", { subject: user.id });
    const r1 = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${forged}`);
    expect(r1.status).toBe(401);

    // Correct secret but not an access token (e.g. a future 2FA step token).
    const wrongType = jwt.sign({ typ: "mfa" }, process.env.JWT_SECRET, {
      subject: user.id, issuer: "device-guardian", audience: "device-guardian-api",
    });
    const r2 = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${wrongType}`);
    expect(r2.status).toBe(401);
  });

  it("stops accepting a token once the user is deleted", async () => {
    const e = newEmail("deleted");
    await request(app).post("/api/auth/signup").send({ email: e, password: PASSWORD });
    const { body } = await request(app).post("/api/auth/login").send({ email: e, password: PASSWORD });
    await prisma.user.delete({ where: { email: e } });
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${body.accessToken}`);
    expect(res.status).toBe(401);
  });
});

describe("rate limiting", () => {
  it("blocks login after 10 failed attempts from one IP", async () => {
    const app = createApp(); // fresh counters
    const attempt = () => request(app).post("/api/auth/login").send({ email: newEmail("rl"), password: "nope" });
    for (let i = 0; i < 10; i++) expect((await attempt()).status).toBe(401);
    const blocked = await attempt();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.message).toMatch(/too many/i);
  });
});
