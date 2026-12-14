import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { prisma } from "./config/database.js";
import { startPushFromEnv } from "./services/pushService.js";
import { connectRedis, disconnectRedis } from "./config/redis.js";
import { startWakeSharing } from "./services/wakeService.js";

// Optional Android push (FCM). A broken key file stops startup here, with a
// clear message, rather than failing quietly on the first command.
try {
  if (startPushFromEnv()) console.log("Android push (FCM) is on");
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

// Redis must be up before the app is built, because the rate limiters pick
// their store then. If it can't be reached at startup, stop with a clear
// message rather than run with protection you think you have.
try {
  if (await connectRedis()) {
    await startWakeSharing();
    console.log("Rate limits, alert throttling and wake-ups are shared through Redis");
  }
} catch (err) {
  console.error(`Can't connect to Redis (REDIS_URL): ${err.message}`);
  process.exit(1);
}

const app = createApp();

const server = app.listen(env.PORT, () => {
  console.log(`Device Guardian API listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
});

// Graceful shutdown: stop accepting new connections, let in-flight requests
// finish, close the database pool, then exit. Hosting platforms send SIGTERM
// before stopping a container; Ctrl+C sends SIGINT.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down...`);
  const forceExit = setTimeout(() => process.exit(1), 10_000).unref();
  server.close(async () => {
    await Promise.all([prisma.$disconnect(), disconnectRedis()]);
    clearTimeout(forceExit);
    process.exit(0);
  });
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
