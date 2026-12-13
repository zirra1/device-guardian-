import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "../src/config/database.js";
import { decrypt } from "../src/utils/crypto.js";
import { buildRequest, setAlertTransport } from "../src/services/alertService.js";
import { checkAlertUrl, isPublicAddress } from "../src/utils/safeHttp.js";
import { useTestEnv, PASSWORD } from "./helpers.js";

const { req, owner, enrolled, nextCode, advance } = useTestEnv();

// Records alerts instead of sending them. `answer` is the HTTP status the
// pretend alert service replies with.
let sent = [];
let answer = 200;
beforeEach(() => {
  sent = [];
  answer = 200;
  setAlertTransport(async (url, request) => {
    sent.push({ url, ...request, title: request.headers.Title, json: safeJson(request.body) });
    if (answer instanceof Error) throw answer;
    return answer;
  });
});
afterAll(() => setAlertTransport(null));
const safeJson = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

const NTFY = "https://ntfy.sh/dg-k3x9q2m7w8v4";
const HOOK = "https://hooks.example.com/services/T000/B000/XXXX";

async function ownerWithAlerts(tag, channel = "NTFY", url = NTFY) {
  const o = await owner(tag);
  const res = await o.api.put("/api/alerts", { channel, url });
  expect(res.status).toBe(200);
  return o;
}

async function until(check, ms = 3000) {
  const end = performance.now() + ms;
  while (!(await check())) {
    if (performance.now() > end) throw new Error("condition never became true");
    await new Promise((r) => setTimeout(r, 10));
  }
}
const settle = () => new Promise((r) => setTimeout(r, 150)); // let background alerts finish

describe("alert settings", () => {
  it("stores the address encrypted and only ever shows a masked version", async () => {
    const o = await owner("alert-set");
    expect((await o.api.get("/api/alerts")).body).toEqual({ channel: null, destination: null });

    const res = await o.api.put("/api/alerts", { channel: "NTFY", url: NTFY });
    expect(res.body).toEqual({ channel: "NTFY", destination: "ntfy.sh/dg-…" });
    expect(JSON.stringify((await o.api.get("/api/alerts")).body)).not.toContain("k3x9");

    const row = await prisma.user.findUnique({ where: { email: o.email } });
    expect(row.alertUrl).not.toContain("ntfy.sh");
    expect(decrypt(row.alertUrl)).toBe(NTFY);

    const hook = await o.api.put("/api/alerts", { channel: "WEBHOOK", url: HOOK });
    expect(hook.body).toEqual({ channel: "WEBHOOK", destination: "hooks.example.com/…" });

    expect((await o.api.delete("/api/alerts")).body).toEqual({ channel: null, destination: null });
    expect((await prisma.user.findUnique({ where: { email: o.email } })).alertUrl).toBeNull();
  });

  it("refuses unsafe or guessable addresses", async () => {
    const o = await owner("alert-bad");
    const put = (channel, url) => o.api.put("/api/alerts", { channel, url });
    const cases = [
      ["http://ntfy.sh/dg-k3x9q2m7w8v4", /https/],
      ["https://127.0.0.1/hook", /private/],
      ["https://169.254.169.254/latest", /private/],
      ["https://[::ffff:10.0.0.1]/x", /private/],
      ["https://localhost/hook", /public/],
      ["https://nas.local/hook", /public/],
      ["https://user:pw@hooks.example.com/x", /user name/],
      ["https://hooks.example.com:8443/x", /port/],
      ["not a url", /valid URL/],
    ];
    for (const [url, message] of cases) {
      const res = await put("WEBHOOK", url);
      expect(res.status, url).toBe(400);
      expect(res.body.error.message, url).toMatch(message);
    }
    expect((await put("NTFY", "https://ntfy.sh/alerts")).body.error.message).toMatch(/hard-to-guess/);
    expect((await put("EMAIL", NTFY)).status).toBe(400);
  });

  it("needs a 2FA session", async () => {
    const o = await owner("alert-auth");
    expect((await req().get("/api/alerts")).status).toBe(401);
    expect((await req().get("/api/alerts").set("Authorization", `Bearer ${o.oldToken}`)).status).toBe(403);
  });

  it("tells the old address when alerts are moved or turned off", async () => {
    const o = await ownerWithAlerts("alert-move");
    await o.api.put("/api/alerts", { channel: "WEBHOOK", url: HOOK });
    expect(sent.at(-1)).toMatchObject({ url: NTFY, title: "Alerts now go somewhere else" });
    await o.api.delete("/api/alerts");
    expect(sent.at(-1).url).toBe(HOOK);
    expect(sent.at(-1).json.title).toBe("Alerts were turned off");
  });
});

describe("test alert", () => {
  it("sends one, reports failures, and is rate limited", async () => {
    const o = await owner("alert-test");
    expect((await o.api.post("/api/alerts/test")).status).toBe(409);
    await o.api.put("/api/alerts", { channel: "NTFY", url: NTFY });

    expect((await o.api.post("/api/alerts/test")).body).toEqual({ sent: true });
    expect(sent.at(-1)).toMatchObject({ url: NTFY, title: "Device Guardian test alert" });

    answer = 403;
    const refused = await o.api.post("/api/alerts/test");
    expect(refused.status).toBe(502);
    expect(refused.body.error.message).toMatch(/answered 403/);

    answer = new Error("getaddrinfo ENOTFOUND ntfy.sh");
    expect((await o.api.post("/api/alerts/test")).body.error.message).toMatch(/ENOTFOUND/);

    answer = 200;
    await o.api.post("/api/alerts/test");
    await o.api.post("/api/alerts/test");
    expect((await o.api.post("/api/alerts/test")).status).toBe(429); // 6th in 15 minutes
  });
});

describe("events that become alerts", () => {
  it("alerts on a lost device's new network and its first location, without coordinates", async () => {
    const o = await ownerWithAlerts("alert-lost");
    const { device, agent } = await enrolled(o, "Pixel");
    sent = [];
    await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOST_MODE_ON" });
    const [cmd] = (await agent.get("/api/agent/commands")).body.commands;
    await agent.post(`/api/agent/commands/${cmd.id}/result`, { status: "SUCCEEDED" });

    await agent.get("/api/agent/commands"); // a check-in while lost: first IP seen
    await until(() => sent.some((a) => a.title === "Pixel is online on a new network"));
    const network = sent.find((a) => a.title === "Pixel is online on a new network");
    expect(network.headers.Priority).toBe("5");
    expect(network.body).toMatch(/IP address .*127\.0\.0\.1/);

    const fix = { latitude: 48.8584, longitude: 2.2945 };
    await agent.post("/api/agent/location", fix);
    await agent.post("/api/agent/location", fix); // within 30 minutes: no second alert
    await settle();
    const located = sent.filter((a) => a.title === "Pixel sent its location");
    expect(located).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toContain("48.85");

    await agent.get("/api/agent/commands"); // same IP again: no new alert
    await settle();
    expect(sent.filter((a) => a.title.includes("new network"))).toHaveLength(1);
  });

  it("does not alert for a Locate you asked for, but does for a failed command", async () => {
    const o = await ownerWithAlerts("alert-cmd", "WEBHOOK", HOOK);
    const { device, agent } = await enrolled(o, "Work laptop");
    await settle();
    sent = [];
    await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOCATE" });
    await o.api.post(`/api/devices/${device.id}/commands`, { type: "WIPE", code: await nextCode(o.secret) });
    const list = (await agent.get("/api/agent/commands")).body.commands;
    const byType = Object.fromEntries(list.map((c) => [c.type, c]));
    await agent.post(`/api/agent/commands/${byType.LOCATE.id}/result`, { status: "SUCCEEDED", location: { latitude: 1, longitude: 2 } });
    await agent.post(`/api/agent/commands/${byType.WIPE.id}/result`, { status: "FAILED", result: { error: "wipe_not_supported" } });

    await until(() => sent.length > 0);
    await settle();
    expect(sent.map((a) => a.json.title)).toEqual(["Wipe failed on Work laptop"]);
    expect(sent[0].json).toMatchObject({
      event: "COMMAND_COMPLETED",
      priority: "high",
      device: { id: device.id, name: "Work laptop" },
      text: "Wipe failed on Work laptop\nOpen the device in the dashboard to see why.",
    });
  });

  it("alerts on account security events, throttling repeats", async () => {
    const o = await ownerWithAlerts("alert-sec");
    sent = [];
    for (let i = 0; i < 3; i++) await req().post("/api/auth/login").send({ email: o.email, password: "wrong password!" });
    await settle();
    expect(sent.filter((a) => a.title === "Failed sign-in to your account")).toHaveLength(1);

    advance(16 * 60_000); // after the 15-minute window, the next one alerts again
    await req().post("/api/auth/login").send({ email: o.email, password: "wrong password!" });
    await until(() => sent.filter((a) => a.title === "Failed sign-in to your account").length === 2);

    const { body } = await req().post("/api/auth/login").send({ email: o.email, password: PASSWORD });
    await req().post("/api/auth/login/verify").send({ mfaToken: body.mfaToken, code: "000000" });
    await until(() => sent.some((a) => a.title === "Wrong 2FA code for your account"));

    await req().post("/api/auth/signup").send({ email: o.email, password: PASSWORD });
    await until(() => sent.some((a) => a.title === "Someone tried to sign up with your email"));
  });

  it("alerts when a device is added, and sends nothing without settings", async () => {
    const o = await ownerWithAlerts("alert-enroll");
    await enrolled(o, "Zoë's phone");
    await until(() => sent.some((a) => a.body.includes("If you didn't add it")));
    const added = sent.find((a) => a.body.includes("If you didn't add it"));
    // Non-ASCII titles are sent RFC 2047-encoded (HTTP headers are Latin-1).
    expect(added.title).toBe(`=?UTF-8?B?${Buffer.from("New device added: Zoë's phone").toString("base64")}?=`);

    const quiet = await owner("alert-none");
    sent = [];
    await enrolled(quiet);
    await req().post("/api/auth/login").send({ email: quiet.email, password: "wrong password!" });
    await settle();
    expect(sent).toEqual([]);
  });
});

describe("safe addresses", () => {
  it("knows public from private addresses, however they're written", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700::1111", "::ffff:8.8.8.8", "::ffff:808:808"]) expect(isPublicAddress(ip), ip).toBe(true);
    for (const ip of ["127.0.0.1", "10.0.0.1", "172.16.5.4", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
      "::1", "::", "fd12::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::a00:1", "224.0.0.1", "not-an-ip"]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    // The URL parser turns these spellings of 127.0.0.1 into 127.0.0.1.
    for (const url of ["https://2130706433/", "https://0x7f.1/", "https://[::ffff:127.0.0.1]/"]) {
      expect(() => checkAlertUrl(url), url).toThrow(/private/);
    }
  });

  it("formats ntfy and webhook requests", () => {
    const alert = { event: "X", title: "Title", message: "Body", priority: "urgent", device: null };
    expect(buildRequest("NTFY", alert)).toEqual({
      headers: { "Content-Type": "text/plain; charset=utf-8", Title: "Title", Priority: "5", Tags: "rotating_light" },
      body: "Body",
    });
    const hook = JSON.parse(buildRequest("WEBHOOK", alert).body);
    expect(hook).toMatchObject({ event: "X", title: "Title", message: "Body", priority: "urgent", text: "Title\nBody", content: "Title\nBody" });
  });
});
