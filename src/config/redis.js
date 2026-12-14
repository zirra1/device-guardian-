import { createClient } from "redis";
import { env } from "./env.js";

// Optional Redis connection, for state that every server process must share.
// Today that's the rate-limit counters (middleware/rateLimit.js).
//
// Why: with counters in each process's memory, running 3 copies of the
// server behind a load balancer gives an attacker 3× the login attempts,
// and a restart resets every counter. Redis is a small, fast in-memory
// database that all copies can use at once.
//
// Without REDIS_URL, nothing changes: counters stay in memory, which is
// right for a single process (and for tests).

let client = null;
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

export async function disconnectRedis() {
  if (!client) return;
  await client.close().catch(() => client.destroy());
  client = null;
}
