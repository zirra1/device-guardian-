import { rateLimit } from "express-rate-limit";

const tooMany = (req, res, next, options) =>
  res.status(options.statusCode).json({ error: { message: "Too many attempts, try again later" } });

// Factories, not shared instances: each app gets its own counters, which keeps
// tests independent. In production with several server instances, swap the
// default in-memory store for a shared one (e.g. Redis).

// Login: 10 *failed* attempts per IP per 15 minutes. Successful logins don't count.
export const createLoginLimiter = () =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: tooMany,
  });

// Sign-up: 5 accounts per IP per hour, to slow down mass account creation.
export const createSignUpLimiter = () =>
  rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: tooMany,
  });

// 2FA code entry: 10 failed attempts per IP per 15 minutes. (There is also a
// per-account lockout in mfaService, which holds even if the attacker
// switches IP addresses.)
export const createMfaLimiter = () =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: tooMany,
  });

// Agent traffic, counted per device (not per IP: phones change networks).
// 120 requests per 15 minutes is plenty for polling every 30 s plus lost-mode
// location reports, and caps damage from a leaked device token.
export const createAgentLimiter = () =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 120,
    keyGenerator: (req) => `device:${req.device.id}`,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: tooMany,
  });

// "Send test alert": 5 per user per 15 minutes. Each one makes this server
// send a request to an address the user chose, so it mustn't be usable as
// a free request cannon.
export const createAlertTestLimiter = () =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    keyGenerator: (req) => req.user.id,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: tooMany,
  });

// Session refresh: 60 per IP per 15 minutes. A dashboard tab refreshes about
// every 15 minutes; this leaves room for many tabs and reloads.
export const createRefreshLimiter = () =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: tooMany,
  });
