import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import request from "supertest";

let app, prisma;

beforeAll(async () => {
  vi.stubEnv("SIGNUP_ENABLED", "false");
  const { createApp } = await import("../src/app.js");
  app = createApp();
  ({ prisma } = await import("../src/config/database.js"));
});

afterAll(async () => {
  await prisma.$disconnect();
  vi.unstubAllEnvs();
});

describe("SIGNUP_ENABLED=false", () => {
  it("refuses every sign-up with 403", async () => {
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ email: "anyone@test.local", password: "correct horse battery" });
    expect(res.status).toBe(403);
    expect(res.body.error.message).toBe("Sign-up is disabled");
  });
});
