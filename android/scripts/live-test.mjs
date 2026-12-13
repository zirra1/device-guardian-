// End-to-end check of the Android agent's network code against a running server.
// Creates a throwaway account with 2FA, enrolls a device, queues commands, runs
// LiveServerTest with the device token, then checks what the server recorded.
//   node android/scripts/live-test.mjs http://localhost:3000
// Needs the backend's node_modules (otplib) and sign-up enabled on that server.
import { execFileSync } from "node:child_process";
import { generate } from "otplib";

const server = process.argv[2] ?? "http://localhost:3000";
const email = `agent-live-${Date.now()}@test.local`;
const password = "correct horse battery staple";

async function call(method, path, { token, body } = {}, retried = false) {
  const options = {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  };
  let res;
  try {
    res = await fetch(server + path, options);
  } catch (err) {
    // A kept-alive connection the server closed while Gradle ran: try once more.
    if (retried) throw err;
    return call(method, path, { token, body }, true);
  }
  const data = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(data)}`);
  return data;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

await call("POST", "/api/auth/signup", { body: { email, password } });
const first = await call("POST", "/api/auth/login", { body: { email, password } });
const setup = await call("POST", "/api/auth/2fa/setup", { token: first.accessToken });
await call("POST", "/api/auth/2fa/enable", { token: first.accessToken, body: { code: await generate({ secret: setup.secret }) } });
await wait(31_000); // the next 2FA code (each code works only once)
const step1 = await call("POST", "/api/auth/login", { body: { email, password } });
const step2 = await call("POST", "/api/auth/login/verify", { body: { mfaToken: step1.mfaToken, code: await generate({ secret: setup.secret }) } });
const owner = step2.accessToken;

const { device, deviceToken } = await call("POST", "/api/devices", { token: owner, body: { name: "Live test phone", platform: "ANDROID" } });
await call("POST", `/api/devices/${device.id}/commands`, { token: owner, body: { type: "LOCATE" } });
await call("POST", `/api/devices/${device.id}/commands`, {
  token: owner,
  body: { type: "LOST_MODE_ON", payload: { message: "Call me", locationIntervalSeconds: 120 } },
});

execFileSync("./gradlew", ["--no-daemon", "-q", "testDebugUnitTest", "--tests", "*LiveServerTest", "--rerun"], {
  cwd: new URL("..", import.meta.url),
  env: { ...process.env, DG_SERVER: server, DG_TOKEN: deviceToken },
  stdio: "inherit",
});

const { commands } = await call("GET", `/api/devices/${device.id}/commands`, { token: owner });
const { events } = await call("GET", `/api/devices/${device.id}/events`, { token: owner });
const { device: after } = await call("GET", `/api/devices/${device.id}`, { token: owner });
console.log("commands:", commands.map((c) => `${c.type}=${c.status}`).join(", "));
console.log("locate result:", JSON.stringify(commands.find((c) => c.type === "LOCATE").result));
console.log("location events:", events.filter((e) => e.type === "LOCATION_REPORTED").length, "| lost mode:", after.lostMode, "| last seen:", after.lastSeenAt);
console.log(`test account: ${email} (delete it when done)`);
