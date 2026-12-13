import { readFileSync } from "node:fs";
import { createPrivateKey, createSign } from "node:crypto";
import { prisma } from "../config/database.js";
import { env } from "../config/env.js";
import { decrypt } from "../utils/crypto.js";
import { onWake } from "./wakeService.js";

// Wakes Android phones through Firebase Cloud Messaging (FCM), so a command
// arrives in seconds instead of at the phone's next 15-minute check-in.
//
// What the push carries: only "check in now". The phone then fetches its
// commands from this server over HTTPS with its device token, as always.
// So Google never sees what you asked the phone to do, and a forged push
// can't make the phone do anything except ask this server.
//
// No Google SDK: the two HTTP calls are small enough to do by hand, which
// also shows how service-account sign-in works:
//  1. sign a short JWT with the service account's private key (RS256) and
//     swap it at Google's token endpoint for an access token (valid 1 hour);
//  2. POST the message to the FCM v1 API with that access token.

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

export function loadServiceAccount(path) {
  let json;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`Can't read the FCM service-account file (${err.code ?? err.message})`);
  }
  if (json.type !== "service_account" || !json.project_id || !json.client_email || !json.private_key) {
    throw new Error("The FCM service-account file isn't a Google service-account key (JSON)");
  }
  return { projectId: json.project_id, clientEmail: json.client_email, privateKey: createPrivateKey(json.private_key) };
}

const b64url = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

export function signServiceAccountJwt({ clientEmail, privateKey }, nowSeconds) {
  const header = b64url({ alg: "RS256", typ: "JWT" });
  const claims = b64url({ iss: clientEmail, scope: SCOPE, aud: TOKEN_URL, iat: nowSeconds, exp: nowSeconds + 3600 });
  const signature = createSign("RSA-SHA256").update(`${header}.${claims}`).sign(privateKey).toString("base64url");
  return `${header}.${claims}.${signature}`;
}

export function createPushSender(account, { fetchImpl = fetch } = {}) {
  let cached = null; // { token, expiresAt }

  async function accessToken() {
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
    const res = await fetchImpl(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: signServiceAccountJwt(account, Math.floor(Date.now() / 1000)),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) throw new Error(`Google sign-in failed (${res.status} ${data.error ?? ""})`.trim());
    cached = { token: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
    return cached.token;
  }

  // Returns "sent", or "unregistered" when the phone's token is no longer
  // valid (app uninstalled, data cleared); throws on other errors.
  async function wake(pushToken) {
    const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.projectId)}/messages:send`;
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: {
          token: pushToken,
          data: { action: "check_in" },
          // HIGH wakes the phone from Doze; the collapse key keeps only the
          // newest of several waiting wake-ups; after 15 minutes the regular
          // check-in has happened anyway.
          android: { priority: "HIGH", ttl: "900s", collapse_key: "check_in" },
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return "sent";
    const data = await res.json().catch(() => ({}));
    const code = data.error?.details?.find((d) => d.errorCode)?.errorCode;
    if (res.status === 404 || code === "UNREGISTERED") return "unregistered";
    if (res.status === 401) cached = null; // try a fresh access token next time
    throw new Error(`FCM answered ${res.status} ${code ?? data.error?.status ?? ""}`.trim());
  }

  return { wake, projectId: account.projectId };
}

// The Firebase settings the Android app needs to receive pushes, sent to it
// in GET /api/agent/me. These are public values (every Firebase app ships
// them inside its APK); the service-account key never leaves the server.
let clientConfig = null;
export const pushClientConfig = () => clientConfig;

// Called once at startup. Hooks the sender into wakeService so every queued
// command for a phone with a push token also sends a push.
export function startPush(sender, config) {
  clientConfig = config;
  onWake(async (device) => {
    if (device.platform !== "ANDROID" || !device.pushToken) return;
    const result = await sender.wake(decrypt(device.pushToken));
    if (result === "unregistered") {
      // Forget the dead token, unless the phone has sent a new one meanwhile.
      await prisma.device.updateMany({ where: { id: device.id, pushToken: device.pushToken }, data: { pushToken: null } });
    }
  });
}

export function startPushFromEnv() {
  if (!env.FCM_SERVICE_ACCOUNT_FILE) return false;
  const account = loadServiceAccount(env.FCM_SERVICE_ACCOUNT_FILE);
  startPush(createPushSender(account), {
    provider: "fcm",
    projectId: account.projectId,
    applicationId: env.FIREBASE_APP_ID,
    apiKey: env.FIREBASE_API_KEY,
    gcmSenderId: env.FIREBASE_SENDER_ID,
  });
  return true;
}
