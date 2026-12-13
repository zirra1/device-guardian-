import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { AgentApi, ApiError, NetworkError } from "../src/api.js";

async function withServer(handler, fn) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

test("sends the token and parses answers", async () => {
  await withServer((req, res) => {
    assert.equal(req.headers.authorization, "Bearer dg_test");
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ device: { id: "d1", name: "Laptop", platform: "LINUX", lostMode: false }, lostModeSettings: null }));
  }, async (url) => {
    assert.deepEqual(await new AgentApi(url, "dg_test").status(), {
      deviceId: "d1", deviceName: "Laptop", platform: "LINUX", lostMode: false, lostModeSettings: null,
    });
  });
});

test("turns error answers into ApiError with the server's message and code", async () => {
  await withServer((req, res) => {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: { message: "Invalid device token", code: "X" } }));
  }, async (url) => {
    await assert.rejects(new AgentApi(url, "dg_test").fetchCommands(), (err) =>
      err instanceof ApiError && err.status === 401 && err.message === "Invalid device token" && err.code === "X");
  });
});

test("never follows a redirect (it could carry the token elsewhere)", async () => {
  let hits = 0;
  await withServer((req, res) => {
    hits += 1;
    res.statusCode = 302;
    res.setHeader("Location", "http://example.invalid/steal");
    res.end();
  }, async (url) => {
    await assert.rejects(new AgentApi(url, "dg_test").fetchCommands(), (err) => err instanceof ApiError && err.status === 302);
    assert.equal(hits, 1);
  });
});

test("reports an unreachable server as a NetworkError", async () => {
  await assert.rejects(new AgentApi("http://127.0.0.1:9", "dg_test", { timeoutMs: 2000 }).status(), NetworkError);
});
