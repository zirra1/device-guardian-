import { prisma } from "../config/database.js";
import { hashPassword, verifyPassword, DUMMY_HASH } from "../utils/password.js";
import { signAccessToken, signMfaToken } from "../utils/tokens.js";
import { conflict, forbidden, unauthorized } from "../utils/httpError.js";
import { env } from "../config/env.js";
import { logEvent } from "./eventService.js";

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
    return { mfaRequired: true, mfaToken: signMfaToken(user.id) };
  }

  await logEvent({ userId: user.id, type: "LOGIN_SUCCEEDED", ip });
  return { accessToken: signAccessToken(user.id, { mfa: false }), tokenType: "Bearer", user: publicUser(user) };
}

export async function getUserById(id) {
  const user = await prisma.user.findUnique({ where: { id } });
  return user && publicUser(user);
}
