import { describe, it, expect, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/config/database.js";

const run = crypto.randomUUID().slice(0, 8);
const PASSWORD = "correct horse battery";
// Fresh app per test: the sign-up limiter allows 5 per IP per hour, and this
// file makes more than that in total.
let app;
beforeEach(() => {
  app = createApp();
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: { endsWith: `-${run}@test.local` } } });
  await prisma.$disconnect();
});

const signUp = (email) => request(app).post("/api/auth/signup").send({ email, password: PASSWORD });
const toFullWidth = (s) => s.replace(/[a-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));

describe("duplicate email protection", () => {
  it("treats case, spaces and full-width variants as the same email", async () => {
    const email = `dup-${run}@test.local`;
    expect((await signUp(email)).status).toBe(201);

    for (const variant of [email.toUpperCase(), `  ${email}  `, toFullWidth(email)]) {
      const res = await signUp(variant);
      expect(res.status).toBe(409);
    }
    expect(await prisma.user.count({ where: { email } })).toBe(1);
  });

  it("logs a security event on the existing account and gives a vague message", async () => {
    const email = `alert-${run}@test.local`;
    await signUp(email);
    const res = await signUp(email);

    expect(res.status).toBe(409);
    expect(res.body.error.message).not.toMatch(/exist|registered|taken/i);

    const user = await prisma.user.findUnique({ where: { email } });
    const attempts = await prisma.event.findMany({
      where: { userId: user.id, type: "SIGNUP_ATTEMPT_EXISTING_EMAIL" },
    });
    expect(attempts).toHaveLength(1);
    expect(attempts[0].ip).toBeTruthy();
  });

  it("rejects look-alike letters from other alphabets", async () => {
    // "е" below is Cyrillic U+0435, not Latin "e".
    const res = await signUp(`mе-${run}@test.local`);
    expect(res.status).toBe(400);
  });

  it("lets the user log in with any normalised variant of their email", async () => {
    const email = `variant-${run}@test.local`;
    await signUp(email);
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: ` ${toFullWidth(email).toUpperCase()} `, password: PASSWORD });
    expect(res.status).toBe(200);
  });
});

describe("database CHECK constraint (defence in depth)", () => {
  // These bypass the API on purpose, as a buggy future code path might.
  const insertRaw = (email) => prisma.user.create({ data: { email, passwordHash: "x" } });

  it.each([
    ["upper-case", `Upper-${run}@test.local`],
    ["surrounding space", ` space-${run}@test.local`],
    ["non-ASCII look-alike", `cyrillicе-${run}@test.local`],
  ])("refuses a non-normalised email (%s)", async (_label, email) => {
    await expect(insertRaw(email)).rejects.toThrow(/users_email_normalized_check|check constraint/i);
  });
});
