import { z } from "zod";
import * as authService from "../services/authService.js";
import { normalizeEmail } from "../utils/email.js";

// Normalise before validating so "  Me@Example.COM ", "ｍｅ@example.com" and
// "me@example.com" are all one account. z.email() then rejects anything that
// isn't plain ASCII, which blocks look-alike letters from other alphabets.
const email = z
  .string()
  .max(254)
  .transform(normalizeEmail)
  .pipe(z.email("Invalid email address"));

// bcrypt only looks at the first 72 bytes of a password and silently ignores the
// rest, so longer passwords are rejected instead of being quietly truncated.
const password = z
  .string()
  .min(12, "Password must be at least 12 characters")
  .refine((p) => Buffer.byteLength(p, "utf8") <= 72, "Password must be at most 72 bytes");

const signUpBody = z.object({ email, password });
// Login only checks that a password was sent; strength rules apply at sign-up.
const logInBody = z.object({ email, password: z.string().min(1).max(1024) });

export async function signUp(req, res) {
  const body = signUpBody.parse(req.body); // throws ZodError → 400 via error handler
  const user = await authService.signUp({ ...body, ip: req.ip });
  res.status(201).json({ user });
}

export async function logIn(req, res) {
  const body = logInBody.parse(req.body);
  const result = await authService.logIn({ ...body, ip: req.ip });
  res.json(result);
}

export async function me(req, res) {
  res.json({ user: req.user });
}
