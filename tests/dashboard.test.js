import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/config/database.js";

// A fake dashboard build, so this test doesn't depend on running Vite.
let dir, app;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "dg-dashboard-"));
  mkdirSync(path.join(dir, "assets"));
  writeFileSync(path.join(dir, "index.html"), "<!doctype html><div id=root></div>");
  writeFileSync(path.join(dir, "assets", "index-abc123.js"), "console.log('app')");
  app = createApp({ dashboardDir: dir });
});
afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await prisma.$disconnect();
});

describe("serving the dashboard", () => {
  it("serves index.html for dashboard routes, uncached", async () => {
    for (const p of ["/", "/devices/123", "/account"]) {
      const res = await request(app).get(p);
      expect(res.status).toBe(200);
      expect(res.text).toContain('<div id=root>');
      expect(res.headers["cache-control"]).toBe("no-cache");
    }
  });

  it("serves hashed assets with a long cache", async () => {
    const res = await request(app).get("/assets/index-abc123.js");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toContain("immutable");
  });

  it("keeps API 404s as JSON, not the dashboard page", async () => {
    const res = await request(app).get("/api/nope");
    expect(res.status).toBe(404);
    expect(res.body.error).toBeDefined();
  });

  it("sends a strict Content-Security-Policy", async () => {
    const csp = (await request(app).get("/")).headers["content-security-policy"];
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).toContain("frame-ancestors 'self'"); // can't be embedded in other sites (clickjacking)
  });

  it("is skipped entirely when there is no build", async () => {
    const bare = createApp({ dashboardDir: path.join(dir, "does-not-exist") });
    expect((await request(bare).get("/devices/123")).status).toBe(404);
  });
});
