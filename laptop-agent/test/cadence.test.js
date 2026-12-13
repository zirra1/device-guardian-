import { test } from "node:test";
import assert from "node:assert/strict";
import { distanceMeters, nextLocationDelay } from "../src/cadence.js";

const home = { latitude: 51.5007, longitude: -0.1246 };
const nearby = { latitude: 51.5008, longitude: -0.1247 }; // ~13 m away
const far = { latitude: 51.5100, longitude: -0.1246 }; // ~1 km north

test("measures distances", () => {
  assert.ok(Math.abs(distanceMeters(home, far) - 1034) < 5);
  assert.ok(distanceMeters(home, nearby) < 20);
  // London → Paris is about 344 km
  assert.ok(Math.abs(distanceMeters(home, { latitude: 48.8584, longitude: 2.2945 }) - 341_000) < 5_000);
});

test("first report keeps the interval", () => {
  assert.deepEqual(nextLocationDelay({ intervalSeconds: 300, previous: null, current: home }), { delaySeconds: 300, stillCount: 0 });
});

test("moving: twice as often, never under a minute", () => {
  assert.equal(nextLocationDelay({ intervalSeconds: 300, previous: home, current: far, stillCount: 3 }).delaySeconds, 150);
  assert.equal(nextLocationDelay({ intervalSeconds: 60, previous: home, current: far }).delaySeconds, 60);
  assert.equal(nextLocationDelay({ intervalSeconds: 300, previous: home, current: far, stillCount: 3 }).stillCount, 0);
});

test("still: 1x, 2x, then 4x", () => {
  let still = 0;
  const delays = [];
  for (let i = 0; i < 4; i++) {
    const r = nextLocationDelay({ intervalSeconds: 300, previous: home, current: nearby, stillCount: still });
    delays.push(r.delaySeconds);
    still = r.stillCount;
  }
  assert.deepEqual(delays, [300, 600, 1200, 1200]);
});

test("a vague fix doesn't count as moving", () => {
  const vague = { ...far, accuracyMeters: 2000 };
  assert.equal(nextLocationDelay({ intervalSeconds: 300, previous: home, current: vague }).stillCount, 1);
});

test("low battery: less often, capped at 4x", () => {
  assert.equal(nextLocationDelay({ intervalSeconds: 300, previous: null, current: home, batteryPercent: 15 }).delaySeconds, 600);
  assert.equal(nextLocationDelay({ intervalSeconds: 300, previous: null, current: home, batteryPercent: 8 }).delaySeconds, 1200);
  assert.equal(nextLocationDelay({ intervalSeconds: 300, previous: home, current: nearby, stillCount: 5, batteryPercent: 8 }).delaySeconds, 1200);
  assert.equal(nextLocationDelay({ intervalSeconds: 300, previous: home, current: far, batteryPercent: 15 }).delaySeconds, 300); // moving and low
});

test("no fix: the interval, adjusted for battery only", () => {
  assert.deepEqual(nextLocationDelay({ intervalSeconds: 300, previous: home, current: null, stillCount: 2 }), { delaySeconds: 300, stillCount: 2 });
  assert.equal(nextLocationDelay({ intervalSeconds: 300, previous: home, current: null, batteryPercent: 5 }).delaySeconds, 1200);
});
