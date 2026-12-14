import { z } from "zod";
import { normalizeEmail } from "../utils/email.js";

// z.coerce.boolean() would turn the string "false" into true, so parse explicitly.
const bool = z.enum(["true", "false"]).transform((v) => v === "true");

// Every environment variable the app needs, with its type and rules.
// Parsing happens once at startup: a missing or malformed value stops the
// process immediately instead of failing later in the middle of a request.
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\//, "must be a postgresql:// connection string"),

  JWT_SECRET: z.string().min(32, "must be at least 32 characters"),
  JWT_EXPIRES_IN: z.string().default("15m"),
  MFA_TOKEN_EXPIRES_IN: z.string().default("5m"),

  TOTP_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, "must be 64 hex characters (32 bytes)"),

  // Dashboard sessions: a refresh token (in a cookie) keeps you signed in
  // while you use the dashboard at least once every IDLE days, for at most
  // MAX days after you signed in.
  REFRESH_TOKEN_IDLE_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  REFRESH_TOKEN_MAX_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  // Send the cookie only over HTTPS. Defaults to true in production. Set it
  // to false only if you serve the dashboard over plain http on a private
  // network (browsers allow Secure cookies on http://localhost anyway).
  COOKIE_SECURE: bool.optional(),

  // Optional: lets several server processes share rate limits (kept across
  // restarts too), alert throttling and long-poll wake-ups. Example:
  // redis://localhost:6379. Use rediss:// for TLS. Empty = all in memory.
  REDIS_URL: z.string().regex(/^rediss?:\/\//, "must start with redis:// or rediss://").optional(),

  BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),

  // Number of reverse proxies (load balancer, Nginx, Render, etc.) in front of
  // the app. Needed so req.ip is the real client IP, which rate limiting uses.
  // 0 = the app is reached directly.
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),

  // Sign-up controls. This is a personal system: once your account exists,
  // set SIGNUP_ENABLED=false, or list the only emails allowed to register.
  SIGNUP_ENABLED: bool.default("true"),
  SIGNUP_ALLOWED_EMAILS: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(",").map(normalizeEmail).filter(Boolean) : [])),

  // Optional: instant commands for Android through Firebase Cloud Messaging.
  // Leave all four empty to skip it (phones then check in every 15 minutes).
  // The service-account file is a secret; the three FIREBASE_* values are
  // the Android app's public Firebase settings. See the README.
  FCM_SERVICE_ACCOUNT_FILE: z.string().optional(),
  FIREBASE_APP_ID: z.string().regex(/^1:\d+:android:[0-9a-f]+$/, "looks like 1:1234567890:android:abc123").optional(),
  FIREBASE_API_KEY: z.string().regex(/^[A-Za-z0-9_-]{30,60}$/, "looks like AIza...").optional(),
  FIREBASE_SENDER_ID: z.string().regex(/^\d+$/, "is a number").optional(),
}).refine(
  (e) => {
    const set = [e.FCM_SERVICE_ACCOUNT_FILE, e.FIREBASE_APP_ID, e.FIREBASE_API_KEY, e.FIREBASE_SENDER_ID].filter(Boolean).length;
    return set === 0 || set === 4;
  },
  { path: ["FCM_SERVICE_ACCOUNT_FILE"], message: "set all four FCM/FIREBASE variables, or none" },
);

// An empty line like `FIREBASE_APP_ID=` in .env means "not set".
const parsed = envSchema.safeParse(
  Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== "")),
);

if (!parsed.success) {
  // Report which variables are wrong, never their values (they may be secrets).
  console.error("Invalid environment configuration:");
  for (const issue of parsed.error.issues) {
    console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
  }
  console.error("See .env.example for the required variables.");
  process.exit(1);
}

export const env = Object.freeze(parsed.data);
