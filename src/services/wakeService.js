import { randomUUID } from "node:crypto";
import { redis, subscribe } from "../config/redis.js";

// Tells a device that it has new commands, so it checks in now instead of at
// its next scheduled time:
//  * agents waiting on GET /api/agent/wait (the laptop agent) get an answer
//    straight away;
//  * other wake-up channels (Android push) register here with onWake().
//
// The waiting list lives in this server process's memory: a laptop's open
// request is held by whichever process it reached. With several processes
// and REDIS_URL set, a wake-up is also published on the Redis channel
// "dg:wake", and every process wakes its own waiting laptop for that device
// (publish/subscribe: the publisher doesn't need to know who's listening).

const waiters = new Map(); // deviceId → function that ends that device's wait
const channels = [];

const CHANNEL = "dg:wake";
// Tags this process's messages: it already woke its own waiters directly,
// so it ignores its own messages coming back from Redis.
const PROCESS_ID = randomUUID();
let sharing = false;
let lastPublishWarning = 0;

// Called once at startup when Redis is configured.
export async function startWakeSharing() {
  await subscribe(CHANNEL, (message) => {
    let parsed;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (parsed?.from === PROCESS_ID || typeof parsed?.deviceId !== "string") return;
    waiters.get(parsed.deviceId)?.(true);
  });
  sharing = true;
}

export const stopWakeSharing = () => {
  sharing = false;
};

function publish(deviceId) {
  if (!sharing || !redis()) return;
  redis()
    .publish(CHANNEL, JSON.stringify({ deviceId, from: PROCESS_ID }))
    .catch((err) => {
      // A laptop on another process then gets the command at its next
      // check-in (within a minute) instead of at once.
      if (Date.now() - lastPublishWarning < 30_000) return;
      lastPublishWarning = Date.now();
      console.warn(`Wake-ups: Redis unavailable (${err.message}); other server processes' laptops get commands at their next check-in`);
    });
}

export const MAX_WAIT_SECONDS = 50; // stays under the 60-second limit of most proxies

export function onWake(channel) {
  channels.push(channel);
}

export function wakeDevice(device) {
  waiters.get(device.id)?.(true); // a laptop waiting on this process
  publish(device.id); // ...or on another one
  // Push and other channels run only here, in the process that queued the
  // command, so a phone gets one push, not one per process.
  for (const channel of channels) {
    Promise.resolve()
      .then(() => channel(device))
      .catch((err) => console.error(`wake-up channel failed for device ${device.id}: ${err.message}`));
  }
}

// Resolves true when the device is woken, false after `seconds` or when
// `signal` fires (the agent disconnected). One wait per device: a new wait
// ends the previous one, so a leaked token can't pile up open connections.
export function waitForWake(deviceId, seconds, signal) {
  waiters.get(deviceId)?.(false);
  return new Promise((resolve) => {
    let timer;
    const finish = (woken) => {
      if (waiters.get(deviceId) === finish) waiters.delete(deviceId);
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(woken);
    };
    const onAbort = () => finish(false);
    waiters.set(deviceId, finish);
    timer = setTimeout(() => finish(false), seconds * 1000);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export const waitingDeviceCount = () => waiters.size;
