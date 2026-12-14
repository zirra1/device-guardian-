import { prisma } from "../config/database.js";
import { redis } from "../config/redis.js";
import { decrypt, encrypt } from "../utils/crypto.js";
import { HttpError } from "../utils/httpError.js";
import { checkAlertUrl, safePost } from "../utils/safeHttp.js";

// Alerts: short messages to you when something important happens, through
//  * ntfy (https://ntfy.sh, or your own ntfy server): a free push service
//    with a phone app. You pick a topic name; anyone who knows it can read
//    and post to it, so pick a long random one and treat it like a password.
//  * a webhook: any HTTPS address that accepts JSON (Slack, Discord, Home
//    Assistant, your own script...).
//
// Alerts say *what* happened, never secrets: no coordinates (open the
// dashboard for the map), no codes, no tokens. An ntfy topic is only as
// private as its name.

const PRIORITY = { default: 3, high: 4, urgent: 5 }; // ntfy's scale
const MINUTE = 60_000;

// Which logged events become alerts. `when` filters, and `everyMs` caps how
// often one kind of alert can repeat (per user and device), so a password-
// guessing bot or a fast lost-mode schedule doesn't flood your phone.
const RULES = {
  LOST_MODE_CHECK_IN: {
    when: ({ event }) => event.data?.newIp === true,
    priority: "urgent",
    title: ({ name }) => `${name} is online on a new network`,
    message: ({ event }) => `It's in lost mode and checked in from IP address ${event.ip}. The dashboard shows its trail.`,
  },
  LOCATION_REPORTED: {
    when: ({ device }) => device?.lostMode === true, // not the locations you asked for with Locate
    everyMs: 30 * MINUTE,
    priority: "high",
    title: ({ name }) => `${name} sent its location`,
    message: () => "It's in lost mode. Open the dashboard to see it on the map.",
  },
  COMMAND_COMPLETED: {
    when: ({ event }) => event.data?.status === "FAILED",
    priority: "high",
    title: ({ name, event }) => `${commandName(event.data.type)} failed on ${name}`,
    message: () => "Open the device in the dashboard to see why.",
  },
  DEVICE_ENROLLED: {
    title: ({ name }) => `New device added: ${name}`,
    message: () => "If you didn't add it, remove it in the dashboard and change your password.",
  },
  DEVICE_REVOKED: {
    title: ({ name }) => `Device removed: ${name}`,
    message: () => "It can no longer receive commands.",
  },
  LOGIN_FAILED: {
    everyMs: 15 * MINUTE,
    title: () => "Failed sign-in to your account",
    message: ({ event }) => `Wrong password from IP address ${event.ip}. Without your 2FA code nobody gets in.`,
  },
  MFA_VERIFY_FAILED: {
    everyMs: 15 * MINUTE,
    priority: "urgent",
    title: () => "Wrong 2FA code for your account",
    message: ({ event }) =>
      `Someone who knows your password entered a wrong code from IP address ${event.ip}. If it wasn't you, change your password now.`,
  },
  SIGNUP_ATTEMPT_EXISTING_EMAIL: {
    everyMs: 60 * MINUTE,
    title: () => "Someone tried to sign up with your email",
    message: ({ event }) => `From IP address ${event.ip}. Your account is unchanged.`,
  },
  PASSWORD_CHANGED: {
    priority: "high",
    title: () => "Your password was changed",
    message: () => "All other sessions were signed out. If it wasn't you, use a recovery code to get back in.",
  },
  MFA_DISABLED: {
    priority: "urgent",
    title: () => "Two-factor authentication was turned off",
    message: () => "If it wasn't you, sign in and turn it back on, then change your password.",
  },
  REFRESH_TOKEN_REUSED: {
    priority: "urgent",
    title: () => "A dashboard sign-in was ended: its session token was used twice",
    message: ({ event }) =>
      `From IP address ${event.ip}. This can mean someone copied your session. If you didn't just switch browsers, change your password.`,
  },
  RECOVERY_CODE_USED: {
    priority: "high",
    title: () => "A recovery code was used",
    message: ({ event }) => `From IP address ${event.ip}. Each code works once; you can make new ones on the Account page.`,
  },
};

const commandName = (type) =>
  ({ LOCATE: "Locate", ALARM: "Alarm", LOCK: "Lock", WIPE: "Wipe", LOST_MODE_ON: "Lost mode", LOST_MODE_OFF: "Ending lost mode" })[type] ?? type;

// --- Delivery ---

let transport = safePost; // replaced in tests
export const setAlertTransport = (fn) => {
  transport = fn ?? safePost;
};

// HTTP headers are Latin-1 only, so a title like "Zoë's phone …" is sent
// in the RFC 2047 form that ntfy understands.
const headerSafe = (text) => (/^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text).toString("base64")}?=`);

export function buildRequest(channel, alert) {
  if (channel === "NTFY") {
    return {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        Title: headerSafe(alert.title),
        Priority: String(PRIORITY[alert.priority ?? "default"]),
        Tags: alert.priority === "urgent" ? "rotating_light" : "shield",
      },
      body: alert.message,
    };
  }
  const text = `${alert.title}\n${alert.message}`;
  return {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      event: alert.event,
      title: alert.title,
      message: alert.message,
      priority: alert.priority ?? "default",
      device: alert.device,
      at: new Date().toISOString(),
      text, // what Slack-style webhooks show
      content: text, // what Discord-style webhooks show
    }),
  };
}

async function deliver(channel, url, alert) {
  const status = await transport(url, buildRequest(channel, alert));
  if (status < 200 || status > 299) throw new Error(`the alert service answered ${status}`);
}

// --- Turning events into alerts ---

// Throttling: has this kind of alert (per user, event type and device) been
// sent within the last `everyMs`?
//
// With Redis (REDIS_URL), one command answers it for every server process
// at once: SET key 1 NX PX everyMs writes the key only if it doesn't exist
// ("NX") and deletes it after everyMs ("PX"). Whichever process gets "OK"
// sends the alert; the others get nothing back and skip it. Because the
// check and the write are one step, two processes can't both win.
//
// Without Redis, or if Redis doesn't answer, a map in this process's memory
// does the same job. During an outage that can mean one extra copy per
// process, which beats losing an alert.
const lastSent = new Map(); // "user:type:device" → time

function throttledInMemory(key, everyMs) {
  const now = Date.now();
  if (now - (lastSent.get(key) ?? -Infinity) < everyMs) return true;
  if (lastSent.size > 10_000) lastSent.clear(); // a crude cap; it only resets throttling
  lastSent.set(key, now);
  return false;
}

let lastRedisWarning = 0;

export async function throttled(key, everyMs) {
  if (!everyMs) return false;
  const client = redis();
  if (client) {
    try {
      const reply = await client.set(`dg:alert:${key}`, "1", { condition: "NX", expiration: { type: "PX", value: everyMs } });
      return reply !== "OK";
    } catch (err) {
      if (Date.now() - lastRedisWarning > 30_000) {
        lastRedisWarning = Date.now();
        console.warn(`Alert throttling: Redis unavailable (${err.message}); using this process's memory until it's back`);
      }
    }
  }
  return throttledInMemory(key, everyMs);
}

// Called (without waiting) for every logged event. Never throws: a broken
// alert address must not break the request that logged the event.
export async function alertForEvent(event) {
  const rule = RULES[event.type];
  if (!rule || !event.userId) return;
  try {
    const user = await prisma.user.findUnique({ where: { id: event.userId }, select: { alertChannel: true, alertUrl: true } });
    if (!user?.alertUrl) return;
    const device = event.deviceId
      ? await prisma.device.findUnique({ where: { id: event.deviceId }, select: { id: true, name: true, lostMode: true } })
      : null;
    const ctx = { event, device, name: device?.name ?? "A device" };
    if (rule.when && !rule.when(ctx)) return;
    if (await throttled(`${event.userId}:${event.type}:${event.deviceId ?? ""}`, rule.everyMs)) return;

    await deliver(user.alertChannel, decrypt(user.alertUrl), {
      event: event.type,
      title: rule.title(ctx),
      message: rule.message(ctx),
      priority: rule.priority,
      device: device && { id: device.id, name: device.name },
    });
  } catch (err) {
    // Log the reason, never the address: it's a secret.
    console.warn(`alert ${event.type} for user ${event.userId} not sent: ${err.message}`);
  }
}

// --- Settings (the dashboard's Account page) ---

// Enough of the address to recognise it, not enough to use it:
// "ntfy.sh/dg-…" or "hooks.slack.com/…".
function maskUrl(channel, url) {
  const { hostname, pathname } = new URL(url);
  if (channel === "NTFY") return `${hostname}/${pathname.slice(1, 4)}…`;
  return `${hostname}/…`;
}

export async function getAlertSettings(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { alertChannel: true, alertUrl: true } });
  if (!user?.alertUrl) return { channel: null, destination: null };
  return { channel: user.alertChannel, destination: maskUrl(user.alertChannel, decrypt(user.alertUrl)) };
}

export async function setAlertSettings(userId, { channel, url }) {
  try {
    checkAlertUrl(url);
  } catch (err) {
    throw new HttpError(400, err.message);
  }
  if (channel === "NTFY" && new URL(url).pathname.replace(/\//g, "").length < 12) {
    throw new HttpError(400, "Use a long, hard-to-guess ntfy topic (at least 12 characters): anyone who knows it can read your alerts");
  }
  await notifyOldDestination(userId, "Alerts now go somewhere else");
  await prisma.user.update({ where: { id: userId }, data: { alertChannel: channel, alertUrl: encrypt(url) } });
  return getAlertSettings(userId);
}

export async function clearAlertSettings(userId) {
  await notifyOldDestination(userId, "Alerts were turned off");
  await prisma.user.update({ where: { id: userId }, data: { alertChannel: null, alertUrl: null } });
  return { channel: null, destination: null };
}

// If someone gets into your account, silencing your alerts is the first
// thing they'd do, so the old destination always hears about a change.
async function notifyOldDestination(userId, title) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { alertChannel: true, alertUrl: true } });
  if (!user?.alertUrl) return;
  await deliver(user.alertChannel, decrypt(user.alertUrl), {
    event: "ALERTS_CHANGED",
    title,
    message: "Changed on your Device Guardian Account page. If it wasn't you, sign in and change your password.",
    priority: "high",
  }).catch(() => {}); // a dead old address mustn't block the change
}

export async function sendTestAlert(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { alertChannel: true, alertUrl: true } });
  if (!user?.alertUrl) throw new HttpError(409, "Set up alerts first");
  try {
    await deliver(user.alertChannel, decrypt(user.alertUrl), {
      event: "TEST",
      title: "Device Guardian test alert",
      message: "Alerts work. You'll get one when something important happens.",
    });
  } catch (err) {
    throw new HttpError(502, `The test alert wasn't delivered: ${err.message}`);
  }
}
