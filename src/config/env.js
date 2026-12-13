import { z } from "zod";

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

  BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),

  // Number of reverse proxies (load balancer, Nginx, Render, etc.) in front of
  // the app. Needed so req.ip is the real client IP, which rate limiting uses.
  // 0 = the app is reached directly.
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
});

const parsed = envSchema.safeParse(process.env);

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
