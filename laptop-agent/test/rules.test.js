import { test } from "node:test";
import assert from "node:assert/strict";
import { currentPlatform, isDeviceToken, normalizeServer } from "../src/rules.js";

const token = `dg_${"A".repeat(40)}_-9`;

test("accepts only well-formed device tokens", () => {
  assert.ok(isDeviceToken(token));
  assert.ok(!isDeviceToken(token.slice(1)));
  assert.ok(!isDeviceToken(`${token}x`));
  assert.ok(!isDeviceToken(`dg_${"!".repeat(43)}`));
});

test("normalizes server addresses", () => {
  assert.equal(normalizeServer(" https://guardian.example.com/// "), "https://guardian.example.com");
  assert.equal(normalizeServer("http://192.168.1.20:3000/", { allowHttp: true }), "http://192.168.1.20:3000");
});

test("refuses http without --allow-http, and odd addresses", () => {
  assert.throws(() => normalizeServer("http://192.168.1.20:3000"), /allow-http/);
  for (const bad of ["guardian.example.com", "ftp://x.com", "https://x.com/?a=1", "https://me@x.com", "https://x.com/#f", ""]) {
    assert.throws(() => normalizeServer(bad, { allowHttp: true }), undefined, bad);
  }
});

test("maps operating systems to the server's platform names", () => {
  assert.equal(currentPlatform("darwin"), "MACOS");
  assert.equal(currentPlatform("win32"), "WINDOWS");
  assert.equal(currentPlatform("linux"), "LINUX");
  assert.equal(currentPlatform("aix"), null);
});
