import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import request from "supertest";

// env.js reads settings once when first imported. vitest gives each test file
// its own module cache, so set the variables first, then import the app.
const run = crypto.randomUUID().slice(0, 8);
const allowed = `owner-${run}@test.local`;
let app, prisma;

beforeAll(async () => {
  vi.stubEnv("SIGNUP_ENABLED", "true");
  vi.stubEnv("SIGNUP_ALLOWED_EMAILS", ` ${allowed.toUpperCase()} , other@example.org`);
  ({ createApp: app } = await import("../src/app.js"));
  app = app();
  ({ prisma } = await import("../src/config/database.js"));
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: { endsWith: `-${run}@test.local` } } });
  await prisma.$disconnect();
  vi.unstubAllEnvs();
});

describe("sign-up allowlist", () => {
  it("allows a listed email (matched after normalising both sides)", async () => {
    const res = await request(app).post("/api/auth/signup").send({ email: allowed, password: "correct horse battery" });
    expect(res.status).toBe(201);
  });

  it("refuses an unlisted email with 403, without touching the database", async () => {
    const email = `stranger-${run}@test.local`;
    const res = await request(app).post("/api/auth/signup").send({ email, password: "correct horse battery" });
    expect(res.status).toBe(403);
    expect(await prisma.user.count({ where: { email } })).toBe(0);
  });
});
