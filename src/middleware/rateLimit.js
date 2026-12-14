import { rateLimit } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { redis } from "../config/redis.js";

const tooMany = (req, res, next, options) =>
  res.status(options.statusCode).json({ error: { message: "Too many attempts, try again later" } });

// Where the counters live. With REDIS_URL set, in Redis, shared by every
// server process and kept across restarts; each limiter gets its own key
// prefix ("dg:rl:login:<ip>" ...). Otherwise in this process's memory.
//
// If Redis stops answering, requests are let through (passOnStoreError)
// rather than refused: refusing would lock you out of your own dashboard
// during a Redis outage. Login stays protected by the per-account 2FA
// lockout, which lives in PostgreSQL, and by bcrypt being slow.
// During an outage every request fails to reach Redis; log one short line
// every 30 seconds instead of a stack trace per request.
let lastStoreError = 0;
const quietLog = (err) => {
  if (Date.now() - lastStoreError < 30_000) return;
  lastStoreError = Date.now();
  console.error(`Rate limits: Redis unavailable (${err?.message ?? err}); requests are allowed without limits until it's back`);
};
const storeLogger = { error: quietLog, warn: quietLog };

function limiter(name, options) {
  const client = redis();
  return rateLimit({
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: tooMany,
    ...options,
    ...(client && {
      store: new RedisStore({ prefix: `dg:rl:${name}:`, sendCommand: (...args) => client.sendCommand(args) }),
      passOnStoreError: true,
      logger: storeLogger,
    }),
  });
}

// Factories, not shared instances: in memory, each app gets its own
// counters, which keeps tests independent.

// Login: 10 *failed* attempts per IP per 15 minutes. Successful logins don't count.
export const createLoginLimiter = () =>
  limiter("login", {
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
  });

// Sign-up: 5 accounts per IP per hour, to slow down mass account creation.
export const createSignUpLimiter = () =>
  limiter("signup", {
    windowMs: 60 * 60 * 1000,
    limit: 5,
  });

// 2FA code entry: 10 failed attempts per IP per 15 minutes. (There is also a
// per-account lockout in mfaService, which holds even if the attacker
// switches IP addresses.)
export const createMfaLimiter = () =>
  limiter("mfa", {
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
  });

// Agent traffic, counted per device (not per IP: phones change networks).
// 120 requests per 15 minutes is plenty for polling every 30 s plus lost-mode
// location reports, and caps damage from a leaked device token.
export const createAgentLimiter = () =>
  limiter("agent", {
    windowMs: 15 * 60 * 1000,
    limit: 120,
    keyGenerator: (req) => `device:${req.device.id}`,
  });

// "Send test alert": 5 per user per 15 minutes. Each one makes this server
// send a request to an address the user chose, so it mustn't be usable as
// a free request cannon.
export const createAlertTestLimiter = () =>
  limiter("alert-test", {
    windowMs: 15 * 60 * 1000,
    limit: 5,
    keyGenerator: (req) => req.user.id,
  });

// Session refresh: 60 per IP per 15 minutes. A dashboard tab refreshes about
// every 15 minutes; this leaves room for many tabs and reloads.
export const createRefreshLimiter = () =>
  limiter("refresh", {
    windowMs: 15 * 60 * 1000,
    limit: 60,
  });
