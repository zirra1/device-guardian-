import { createClient } from "redis";
import { env } from "./env.js";

// Optional Redis connection, for state that every server process must share:
// rate-limit counters (middleware/rateLimit.js), alert throttling
// (services/alertService.js) and long-poll wake-ups (services/wakeService.js).
//
// Why: with counters in each process's memory, running 3 copies of the
// server behind a load balancer gives an attacker 3× the login attempts,
// and a restart resets every counter. Redis is a small, fast in-memory
// database that all copies can use at once.
//
// Without REDIS_URL, nothing changes: counters stay in memory, which is
// right for a single process (and for tests).

let client = null;
let subscriber = null;
export const redis = () => client;

export async function connectRedis(url = env.REDIS_URL) {
  if (!url) return null;
  let lastLogged = 0;
  let everConnected = false;
  client = createClient({
    url,
    // Fail commands at once while disconnected, instead of queueing them:
    // a queued command would hold the HTTP request until Redis came back.
    disableOfflineQueue: true,
    socket: {
      connectTimeout: 5000,
      // Once connected, keep reconnecting forever: 0.25 s, 0.5 s, 1 s … 10 s.
      // At startup, give up after 3 tries, so a wrong REDIS_URL stops the
      // server with a message instead of hanging.
      reconnectStrategy: (retries, cause) => {
        if (!everConnected && retries >= 3) return new Error(cause?.message ?? "no answer");
        return Math.min(250 * 2 ** retries, 10_000);
      },
    },
  });
  client.on("error", (err) => {
    // node-redis reports every failed reconnect; log at most every 30 s.
    if (Date.now() - lastLogged < 30_000) return;
    lastLogged = Date.now();
    console.error(`Redis: ${err.message}`);
  });
  client.on("ready", () => {
    everConnected = true;
  });
  try {
    await client.connect();
  } catch (err) {
    client = null;
    throw err;
  }
  return client;
}

// Listening on a pub/sub channel needs a connection of its own: while
// subscribed, a Redis connection can't run other commands. The second
// connection is a copy of the first (same address and settings) and, like
// it, reconnects and re-subscribes by itself after an outage.
export async function subscribe(channel, onMessage) {
  if (!client) throw new Error("Redis isn't connected");
  if (!subscriber) {
    subscriber = client.duplicate();
    subscriber.on("error", () => {}); // the main connection already logs Redis trouble
    await subscriber.connect();
  }
  await subscriber.subscribe(channel, onMessage);
}

export async function disconnectRedis() {
  for (const c of [subscriber, client]) if (c) await c.close().catch(() => c.destroy());
  subscriber = null;
  client = null;
}
