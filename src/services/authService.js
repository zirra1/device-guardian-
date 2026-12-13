import { prisma } from "../config/database.js";
import { hashPassword, verifyPassword, DUMMY_HASH } from "../utils/password.js";
import { signMfaToken } from "../utils/tokens.js";
import { endAllSessions, startSession } from "./sessionService.js";
import { badRequest, conflict, forbidden, unauthorized } from "../utils/httpError.js";
import { env } from "../config/env.js";
import { logEvent } from "./eventService.js";
import { confirmSecondFactor } from "./mfaService.js";

// Only these fields ever leave the service. passwordHash and totpSecret never do.
const publicUser = (u) => ({ id: u.id, email: u.email, totpEnabled: u.totpEnabled, createdAt: u.createdAt });

// Is this email allowed to register at all? Checked before touching the
// database, so a closed system reveals nothing about which accounts exist.
function assertSignUpAllowed(email) {
  if (!env.SIGNUP_ENABLED) throw forbidden("Sign-up is disabled");
  const allow = env.SIGNUP_ALLOWED_EMAILS;
  if (allow.length > 0 && !allow.includes(email)) throw forbidden("Sign-up is not available for this email");
}

export async function signUp({ email, password, ip }) {
  assertSignUpAllowed(email);

  // Hash first, on every path, so a duplicate email takes as long to answer
  // as a successful sign-up and timing doesn't reveal that the account exists.
  const passwordHash = await hashPassword(password);
  try {
    const user = await prisma.user.create({ data: { email, passwordHash } });
    await logEvent({ userId: user.id, type: "USER_SIGNED_UP", ip });
    return publicUser(user);
  } catch (err) {
    // Rely on the database's unique constraint rather than "check, then insert",
    // which could let two simultaneous sign-ups with the same email both pass.
    if (err?.code !== "P2002") throw err;

    // Record the attempt on the existing account, so its owner can see in the
    // activity log that someone tried to register their email (and from where).
    const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) await logEvent({ userId: existing.id, type: "SIGNUP_ATTEMPT_EXISTING_EMAIL", ip });

    // Deliberately vague: doesn't say "already registered".
    throw conflict("Unable to create an account with this email");
  }
}

export async function logIn({ email, password, ip }) {
  const user = await prisma.user.findUnique({ where: { email } });

  // Always run bcrypt, even when the user doesn't exist (see DUMMY_HASH).
  const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);

  if (!user || !ok) {
    if (user) await logEvent({ userId: user.id, type: "LOGIN_FAILED", ip });
    // Same message for "no such email" and "wrong password".
    throw unauthorized("Invalid email or password");
  }

  // With 2FA on, a correct password only earns a short-lived mfaToken.
  // The access token comes from POST /login/verify once the code checks out.
  if (user.totpEnabled) {
    return { mfaRequired: true, mfaToken: signMfaToken(user) };
  }

  await logEvent({ userId: user.id, type: "LOGIN_SUCCEEDED", ip });
  const session = await startSession(user, { mfa: false, ip });
  return { ...session, tokenType: "Bearer", user: publicUser(user) };
}

// Used by requireUser: the user behind a token, or null if the account is
// gone or the token's version is out of date (signed out everywhere, or the
// password changed since it was issued).
export async function getUserForToken({ userId, ver }) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.tokenVersion !== ver) return null;
  return publicUser(user);
}

// Change the password. Needs the current password, plus a 2FA code if 2FA is
// on. Ends every other session; returns a fresh token for the caller.
export async function changePassword(userId, { currentPassword, newPassword, code, recoveryCode }, { mfa }, ip) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!(await verifyPassword(currentPassword, user.passwordHash))) throw unauthorized("Current password is incorrect");
  if (currentPassword === newPassword) throw badRequest("New password must be different from the current one");

  if (user.totpEnabled) {
    if (!code && !recoveryCode) throw badRequest("A two-factor code is required (code or recoveryCode)");
    await confirmSecondFactor(user.id, { code, recoveryCode }, ip);
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(newPassword), tokenVersion: { increment: 1 } },
  });
  await endAllSessions(user.id);
  await logEvent({ userId: user.id, type: "PASSWORD_CHANGED", ip });
  // A new session for this browser, with the same level of proof as the one
  // that made the change.
  return { ...(await startSession(updated, { mfa, ip })), tokenType: "Bearer" };
}

// "Sign out everywhere": every existing token stops working, this one included.
export async function revokeAllSessions(userId, ip) {
  await prisma.user.update({ where: { id: userId }, data: { tokenVersion: { increment: 1 } } });
  await endAllSessions(userId);
  await logEvent({ userId, type: "SESSIONS_REVOKED", ip });
}
