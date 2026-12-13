import { EventEmitter } from "node:events";

// Tells a device that it has new commands, so it checks in now instead of at
// its next scheduled time:
//  * agents waiting on GET /api/agent/wait (the laptop agent) get an answer
//    straight away;
//  * other wake-up channels (Android push) register here with onWake().
//
// The waiting list lives in this server process's memory. That's fine for
// one server; with several, you'd pass wake-ups between them with
// PostgreSQL LISTEN/NOTIFY or Redis.

const waiters = new Map(); // deviceId → function that ends that device's wait
const channels = [];

export const MAX_WAIT_SECONDS = 50; // stays under the 60-second limit of most proxies

export function onWake(channel) {
  channels.push(channel);
}

export function wakeDevice(device) {
  waiters.get(device.id)?.(true);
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
