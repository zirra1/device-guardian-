import { test } from "node:test";
import assert from "node:assert/strict";
import { waitForNextCheckIn } from "../src/agent.js";
import { ApiError, NetworkError } from "../src/api.js";

const quiet = () => {};

test("returns as soon as the server says a command is waiting", async () => {
  const asked = [];
  const api = { waitForWake: async (s) => (asked.push(s), true) };
  const started = Date.now();
  await waitForNextCheckIn(api, 60, undefined, { supported: true }, quiet);
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(asked, [50]); // never more than the server's 50-second limit
});

test("keeps long-polling until the interval is used up", async () => {
  let calls = 0;
  const api = { waitForWake: async () => (calls++, await new Promise((r) => setTimeout(r, 400)), false) };
  await waitForNextCheckIn(api, 1.5, undefined, { supported: true }, quiet);
  assert.ok(calls >= 1 && calls <= 3);
});

test("falls back to sleeping on an older server (404) and remembers it", async () => {
  const longPoll = { supported: true };
  const logs = [];
  const api = { waitForWake: async () => { throw new ApiError(404, "Not found"); } };
  await waitForNextCheckIn(api, 1.1, undefined, longPoll, (m) => logs.push(m));
  assert.equal(longPoll.supported, false);
  assert.match(logs[0], /every minute/);
});

test("sleeps out the interval after a network error, without giving up on long polling", async () => {
  const longPoll = { supported: true };
  const api = { waitForWake: async () => { throw new NetworkError("offline"); } };
  const started = Date.now();
  await waitForNextCheckIn(api, 1.2, undefined, longPoll, quiet);
  assert.ok(Date.now() - started >= 1000);
  assert.equal(longPoll.supported, true);
});

test("stops at once when the agent shuts down", async () => {
  const stop = new AbortController();
  const api = { waitForWake: (s, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))) };
  const waiting = waitForNextCheckIn(api, 60, stop.signal, { supported: true }, quiet);
  stop.abort();
  await waiting;
});
