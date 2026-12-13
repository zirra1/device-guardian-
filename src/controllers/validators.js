import { z } from "zod";
import { notFound } from "../utils/httpError.js";

// Shared input rules for several controllers.

export const totpCode = z.string().regex(/^\d{6}$/, "Code must be 6 digits");
export const recoveryCode = z.string().min(10).max(20);

// IDs in URLs: anything that isn't a UUID can't exist, so answer 404 (not 400,
// and not a database error from passing garbage to a UUID column).
export function parseId(value, what = "Resource") {
  const r = z.uuid().safeParse(value);
  if (!r.success) throw notFound(`${what} not found`);
  return r.data;
}

export const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.coerce.date().optional(),
});

// bcrypt only looks at the first 72 bytes of a password and silently ignores the
// rest, so longer passwords are rejected instead of being quietly truncated.
export const newPassword = z
  .string()
  .min(12, "Password must be at least 12 characters")
  .refine((p) => Buffer.byteLength(p, "utf8") <= 72, "Password must be at most 72 bytes");
