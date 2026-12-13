import { prisma } from "../config/database.js";
import { hashPassword, verifyPassword, DUMMY_HASH } from "../utils/password.js";
import { signAccessToken } from "../utils/tokens.js";
import { conflict, unauthorized } from "../utils/httpError.js";
import { logEvent } from "./eventService.js";

// Only these fields ever leave the service. passwordHash and totpSecret never do.
const publicUser = (u) => ({ id: u.id, email: u.email, totpEnabled: u.totpEnabled, createdAt: u.createdAt });

export async function signUp({ email, password, ip }) {
  const passwordHash = await hashPassword(password);
  try {
    const user = await prisma.user.create({ data: { email, passwordHash } });
    await logEvent({ userId: user.id, type: "USER_SIGNED_UP", ip });
    return publicUser(user);
  } catch (err) {
    // Rely on the database's unique constraint rather than "check, then insert",
    // which could let two simultaneous sign-ups with the same email both pass.
    if (err?.code === "P2002") throw conflict("An account with this email already exists");
    throw err;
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

  // Step 4 adds the 2FA branch here: if user.totpEnabled, return a short-lived
  // mfaToken instead of an access token.
  await logEvent({ userId: user.id, type: "LOGIN_SUCCEEDED", ip });
  return { accessToken: signAccessToken(user.id), tokenType: "Bearer", user: publicUser(user) };
}

export async function getUserById(id) {
  const user = await prisma.user.findUnique({ where: { id } });
  return user && publicUser(user);
}
