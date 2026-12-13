import { z } from "zod";
import * as authService from "../services/authService.js";
import { normalizeEmail } from "../utils/email.js";
import * as sessions from "../services/sessionService.js";
import { clearSessionCookie, readSessionCookie, sendSession } from "../utils/sessionCookie.js";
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
  sendSession(res, await authService.logIn({ ...body, ip: req.ip }));
}

const changePasswordBody = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword,
  code: totpCode.optional(),
  recoveryCode: recoveryCode.optional(),
});

export async function changePassword(req, res) {
  const body = changePasswordBody.parse(req.body);
  sendSession(res, await authService.changePassword(req.user.id, body, req.auth, req.ip));
}

export async function logOutEverywhere(req, res) {
  await authService.revokeAllSessions(req.user.id, req.ip);
  clearSessionCookie(res);
  res.status(204).end();
}

// New access token from the refresh cookie (see sessionService).
export async function refresh(req, res) {
  try {
    sendSession(res, { ...(await sessions.refreshSession(readSessionCookie(req), req.ip)), tokenType: "Bearer" });
  } catch (err) {
    clearSessionCookie(res); // a dead cookie is no use to the browser
    throw err;
  }
}

// Sign out on this browser. Needs no access token: it may have expired.
export async function logOut(req, res) {
  await sessions.endSession(readSessionCookie(req));
  clearSessionCookie(res);
  res.status(204).end();
}

export async function me(req, res) {
  res.json({ user: req.user });
}
