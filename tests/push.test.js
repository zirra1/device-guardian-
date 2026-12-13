import { describe, it, expect } from "vitest";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prisma } from "../src/config/database.js";
import { decrypt } from "../src/utils/crypto.js";
import { createPushSender, loadServiceAccount, startPush } from "../src/services/pushService.js";
import { useTestEnv } from "./helpers.js";

const { as, owner, enrolled, nextCode } = useTestEnv();

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = { projectId: "dg-test", clientEmail: "push@dg-test.iam.gserviceaccount.com", privateKey };

// A stand-in for Google: records every request and answers like the real
// token endpoint and FCM v1 API.
function fakeGoogle({ fcmStatus = 200, fcmBody = { name: "projects/dg-test/messages/1" } } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init });
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: "ya29.test", expires_in: 3600 });
    }
    return Response.json(fcmBody, { status: fcmStatus });
  };
  return { calls, fetchImpl };
}

describe("FCM sender", () => {
  it("signs in with a service-account JWT, then sends a content-free wake-up", async () => {
    const google = fakeGoogle();
    const sender = createPushSender(account, { fetchImpl: google.fetchImpl });
    expect(await sender.wake("phone-token-1")).toBe("sent");
    expect(await sender.wake("phone-token-2")).toBe("sent");

    const [signIn, push1, push2] = google.calls;
    expect(google.calls).toHaveLength(3); // the access token is reused
    const assertion = new URLSearchParams(signIn.body.toString()).get("assertion");
    const [header, claims, signature] = assertion.split(".");
    expect(createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, signature, "base64url")).toBe(true);
    expect(JSON.parse(Buffer.from(claims, "base64url"))).toMatchObject({
      iss: account.clientEmail,
      aud: "https://oauth2.googleapis.com/token",
      scope: "https://www.googleapis.com/auth/firebase.messaging",
    });

    expect(push1.url).toBe("https://fcm.googleapis.com/v1/projects/dg-test/messages:send");
    expect(push1.headers.Authorization).toBe("Bearer ya29.test");
    const { message } = JSON.parse(push1.body);
    expect(message).toEqual({
      token: "phone-token-1",
      data: { action: "check_in" }, // never the command itself
      android: { priority: "HIGH", ttl: "900s", collapse_key: "check_in" },
    });
    expect(JSON.parse(push2.body).message.token).toBe("phone-token-2");
  });

  it("reports dead tokens and throws on other errors", async () => {
    const gone = fakeGoogle({ fcmStatus: 404, fcmBody: { error: { status: "NOT_FOUND" } } });
    expect(await createPushSender(account, { fetchImpl: gone.fetchImpl }).wake("t")).toBe("unregistered");

    const unregistered = fakeGoogle({
      fcmStatus: 400,
      fcmBody: { error: { details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" }] } },
    });
    expect(await createPushSender(account, { fetchImpl: unregistered.fetchImpl }).wake("t")).toBe("unregistered");

    const down = fakeGoogle({ fcmStatus: 503, fcmBody: { error: { status: "UNAVAILABLE" } } });
    await expect(createPushSender(account, { fetchImpl: down.fetchImpl }).wake("t")).rejects.toThrow(/503 UNAVAILABLE/);
  });

  it("loads a service-account file and rejects other JSON", () => {
    const dir = mkdtempSync(join(tmpdir(), "dg-sa-"));
    const good = join(dir, "sa.json");
    writeFileSync(good, JSON.stringify({
      type: "service_account",
      project_id: "dg-test",
      client_email: account.clientEmail,
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
    }));
    expect(loadServiceAccount(good)).toMatchObject({ projectId: "dg-test", clientEmail: account.clientEmail });

    const bad = join(dir, "bad.json");
    writeFileSync(bad, JSON.stringify({ type: "authorized_user" }));
    expect(() => loadServiceAccount(bad)).toThrow(/isn't a Google service-account key/);
    expect(() => loadServiceAccount(join(dir, "missing.json"))).toThrow(/ENOENT/);
  });
});

describe("push tokens and wake-ups", () => {
  // One registration for this file: wakeService keeps its channels for the
  // whole process, like the real server.
  const google = fakeGoogle();
  const sent = () => google.calls.filter((c) => c.url.includes("fcm.googleapis.com")).map((c) => JSON.parse(c.body).message.token);
  let failNext = false;
  startPush(
    {
      wake: async (token) => {
        if (failNext) return (failNext = false), "unregistered";
        return createPushSender(account, { fetchImpl: google.fetchImpl }).wake(token);
      },
    },
    { provider: "fcm", projectId: "dg-test", applicationId: "1:1:android:ab", apiKey: "AIza-test", gcmSenderId: "1" },
  );

  it("stores the phone's token encrypted and pushes when a command is queued", async () => {
    const o = await owner("push");
    const { device, agent } = await enrolled(o);
    const token = "fcm-token-" + "x".repeat(140);

    const me = await agent.get("/api/agent/me");
    expect(me.body.push).toMatchObject({ provider: "fcm", projectId: "dg-test", applicationId: "1:1:android:ab" });

    expect((await agent.post("/api/agent/push-token", { token })).body).toEqual({ push: true });
    const row = await prisma.device.findUnique({ where: { id: device.id } });
    expect(row.pushToken).not.toContain(token);
    expect(decrypt(row.pushToken)).toBe(token);

    await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOCATE" });
    await until(() => sent().includes(token));
  });

  it("forgets a token FCM says is dead", async () => {
    const o = await owner("push-dead");
    const { device, agent } = await enrolled(o);
    await agent.post("/api/agent/push-token", { token: "dead-token-" + "y".repeat(40) });
    failNext = true;
    await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOCATE" });
    await until(async () => (await prisma.device.findUnique({ where: { id: device.id } })).pushToken === null);
  });

  it("clears the token on request and on revoke, and refuses laptops and bad input", async () => {
    const o = await owner("push-clear");
    const { device, agent } = await enrolled(o);
    const token = "clear-token-" + "z".repeat(40);
    await agent.post("/api/agent/push-token", { token });
    expect((await agent.post("/api/agent/push-token", { token: null })).body).toEqual({ push: false });
    expect((await prisma.device.findUnique({ where: { id: device.id } })).pushToken).toBeNull();

    await agent.post("/api/agent/push-token", { token });
    await o.api.post(`/api/devices/${device.id}/revoke`, { code: await nextCode(o.secret) });
    expect((await prisma.device.findUnique({ where: { id: device.id } })).pushToken).toBeNull();

    const other = await enrolled(o, "Phone 2");
    expect((await other.agent.post("/api/agent/push-token", { token: "short" })).status).toBe(400);
    expect((await other.agent.post("/api/agent/push-token", { token: "has spaces " + "a".repeat(30) })).status).toBe(400);
    expect((await other.agent.post("/api/agent/push-token", {})).status).toBe(400);

    const mac = await o.api.post("/api/devices", { name: "Mac", platform: "MACOS" });
    const res = await as(mac.body.deviceToken).post("/api/agent/push-token", { token });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/only for Android/);
  });
});

async function until(check, ms = 5_000) {
  const end = performance.now() + ms; // Date is faked in these tests
  while (!(await check())) {
    if (performance.now() > end) throw new Error("condition never became true");
    await new Promise((r) => setTimeout(r, 20));
  }
}
