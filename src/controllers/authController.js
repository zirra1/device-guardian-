import { z } from "zod";
import * as authService from "../services/authService.js";
import { normalizeEmail } from "../utils/email.js";
import { newPassword, recoveryCode, totpCode } from "./validators.js";

// Normalise before validating so "  Me@Example.COM ", "ｍｅ@example.com" and
// "me@example.com" are all one account. z.email() then rejects anything that
// isn't plain ASCII, which blocks look-alike letters from other alphabets.
const email = z
  .string()
  .max(254)
  .transform(normalizeEmail)
  .pipe(z.email("Invalid email address"));

const signUpBody = z.object({ email, password: newPassword });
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

const changePasswordBody = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword,
  code: totpCode.optional(),
  recoveryCode: recoveryCode.optional(),
});

export async function changePassword(req, res) {
  const body = changePasswordBody.parse(req.body);
  res.json(await authService.changePassword(req.user.id, body, req.auth, req.ip));
}

export async function logOutEverywhere(req, res) {
  await authService.revokeAllSessions(req.user.id, req.ip);
  res.status(204).end();
}

export async function me(req, res) {
  res.json({ user: req.user });
}
