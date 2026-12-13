import { generateSecret, generateURI, verify } from "otplib";
import QRCode from "qrcode";
import { prisma } from "../config/database.js";
import { encrypt, decrypt, sha256, generateRecoveryCode, normalizeRecoveryCode } from "../utils/crypto.js";
import { verifyPassword } from "../utils/password.js";
import { verifyMfaToken } from "../utils/tokens.js";
import { startSession } from "./sessionService.js";
import { HttpError, badRequest, conflict, unauthorized } from "../utils/httpError.js";
import { logEvent } from "./eventService.js";

const ISSUER = "Device Guardian"; // the name shown in the authenticator app
const RECOVERY_CODE_COUNT = 10;

// Per-account lockout: after this many wrong codes in the window, further
// attempts are refused even with the right code. This stops someone who has
// the password from guessing codes from many IP addresses.
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

// Codes from one 30-second window either side of "now" are accepted, to allow
// for a phone clock that is slightly off.
const EPOCH_TOLERANCE_SECONDS = 30;

async function loadUser(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw unauthorized("Invalid or expired token");
  return user;
}

// ── Recovery codes ──────────────────────────────────────────────

// Replaces any existing codes. Returns the plain codes, the only time they exist.
async function issueRecoveryCodes(tx, userId) {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
  await tx.recoveryCode.deleteMany({ where: { userId } });
  await tx.recoveryCode.createMany({
    data: codes.map((c) => ({ userId, codeHash: sha256(normalizeRecoveryCode(c)) })),
  });
  return codes;
}

// ── Checking a code ─────────────────────────────────────────────

// Checks a TOTP code and, if valid, records its time step in the same
// statement that checks it hasn't been used, so two simultaneous requests
// with the same code can't both succeed.
async function consumeTotp(user, code) {
  const result = await verify({
    secret: decrypt(user.totpSecret),
    token: code,
    epochTolerance: EPOCH_TOLERANCE_SECONDS,
    afterTimeStep: user.totpLastUsedStep ?? undefined, // refuse already-used windows
  });
  if (!result.valid) return false;

  const { count } = await prisma.user.updateMany({
    where: {
      id: user.id,
      OR: [{ totpLastUsedStep: null }, { totpLastUsedStep: { lt: result.timeStep } }],
    },
    data: { totpLastUsedStep: result.timeStep },
  });
  return count === 1;
}

// Marks a recovery code used. The "usedAt: null" condition makes it single-use
// even under concurrent requests.
async function consumeRecoveryCode(user, recoveryCode) {
  const { count } = await prisma.recoveryCode.updateMany({
    where: { userId: user.id, codeHash: sha256(normalizeRecoveryCode(recoveryCode)), usedAt: null },
    data: { usedAt: new Date() },
  });
  return count === 1;
}

// The one gate every second-factor check goes through: lockout, then the
// TOTP code or a recovery code, then logging. Returns which method worked.
async function verifySecondFactor(user, { code, recoveryCode }, ip) {
  const recentFailures = await prisma.event.count({
    where: {
      userId: user.id,
      type: "MFA_VERIFY_FAILED",
      createdAt: { gte: new Date(Date.now() - FAILURE_WINDOW_MS) },
    },
  });
  if (recentFailures >= MAX_FAILURES) {
    throw new HttpError(429, "Too many failed codes. Try again in 15 minutes.");
  }

  const ok = code ? await consumeTotp(user, code) : await consumeRecoveryCode(user, recoveryCode);
  if (!ok) {
    await logEvent({ userId: user.id, type: "MFA_VERIFY_FAILED", ip });
    throw unauthorized("Invalid code");
  }

  if (recoveryCode) await logEvent({ userId: user.id, type: "RECOVERY_CODE_USED", ip });
  return code ? "totp" : "recovery_code";
}

// ── Public operations ───────────────────────────────────────────

// Fresh proof for a sensitive action (wipe, revoke a device): a current 2FA
// code or a recovery code, with the same lockout and single-use rules.
export async function confirmSecondFactor(userId, factors, ip) {
  const user = await loadUser(userId);
  if (!user.totpEnabled) throw conflict("Two-factor authentication is not enabled");
  return verifySecondFactor(user, factors, ip);
}

// Step 1 of turning 2FA on: create a secret and show it as a QR code.
// 2FA isn't active until the user proves their app works (enable2fa).
export async function setup2fa(userId) {
  const user = await loadUser(userId);
  if (user.totpEnabled) throw conflict("Two-factor authentication is already enabled");

  const secret = generateSecret(); // random, base32, 160 bits
  await prisma.user.update({
    where: { id: user.id },
    data: { totpSecret: encrypt(secret), totpLastUsedStep: null },
  });

  const otpauthUri = generateURI({ issuer: ISSUER, label: user.email, secret });
  return {
    otpauthUri,
    qrCodeDataUrl: await QRCode.toDataURL(otpauthUri), // a PNG the dashboard can show in an <img>
    secret, // for typing in by hand if scanning isn't possible
  };
}

// Step 2: the first valid code turns 2FA on and issues recovery codes.
export async function enable2fa(userId, code, ip) {
  const user = await loadUser(userId);
  if (user.totpEnabled) throw conflict("Two-factor authentication is already enabled");
  if (!user.totpSecret) throw badRequest("Call /api/auth/2fa/setup first");

  if (!(await consumeTotp(user, code))) {
    await logEvent({ userId: user.id, type: "MFA_VERIFY_FAILED", ip });
    throw unauthorized("Invalid code");
  }

  const recoveryCodes = await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { totpEnabled: true } });
    return issueRecoveryCodes(tx, user.id);
  });
  await logEvent({ userId: user.id, type: "MFA_ENABLED", ip });
  return { recoveryCodes };
}

// Second half of login: mfaToken + code → access token.
export async function completeLogin({ mfaToken, code, recoveryCode, ip }) {
  let claims;
  try {
    claims = verifyMfaToken(mfaToken);
  } catch {
    throw unauthorized("Login session expired. Please log in again.");
  }

  const user = await loadUser(claims.userId);
  // Version check: a half-finished login from before a password change or
  // "sign out everywhere" can't be completed.
  if (!user.totpEnabled || user.tokenVersion !== claims.ver) {
    throw unauthorized("Login session expired. Please log in again.");
  }

  const method = await verifySecondFactor(user, { code, recoveryCode }, ip);
  await logEvent({ userId: user.id, type: "LOGIN_SUCCEEDED", data: { method }, ip });

  const recoveryCodesRemaining = await prisma.recoveryCode.count({ where: { userId: user.id, usedAt: null } });
  const session = await startSession(user, { mfa: true, ip });
  return { ...session, tokenType: "Bearer", recoveryCodesRemaining };
}

// Turning 2FA off needs the password AND a current code, so a stolen access
// token alone can't weaken the account.
export async function disable2fa(userId, { password, code, recoveryCode }, ip) {
  const user = await loadUser(userId);
  if (!user.totpEnabled) throw conflict("Two-factor authentication is not enabled");
  if (!(await verifyPassword(password, user.passwordHash))) throw unauthorized("Invalid password");

  await verifySecondFactor(user, { code, recoveryCode }, ip);

  await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id },
      data: { totpEnabled: false, totpSecret: null, totpLastUsedStep: null },
    }),
    prisma.recoveryCode.deleteMany({ where: { userId: user.id } }),
  ]);
  await logEvent({ userId: user.id, type: "MFA_DISABLED", ip });
}

// New set of recovery codes (old ones stop working). Needs a current code.
export async function regenerateRecoveryCodes(userId, { code, recoveryCode }, ip) {
  const user = await loadUser(userId);
  if (!user.totpEnabled) throw conflict("Two-factor authentication is not enabled");

  await verifySecondFactor(user, { code, recoveryCode }, ip);
  const recoveryCodes = await prisma.$transaction((tx) => issueRecoveryCodes(tx, user.id));
  await logEvent({ userId: user.id, type: "RECOVERY_CODES_REGENERATED", ip });
  return { recoveryCodes };
}
