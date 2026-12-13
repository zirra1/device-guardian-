import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "../config/database.js";
import { env } from "../config/env.js";
import { sha256 } from "../utils/crypto.js";
import { ErrorCode, unauthorized } from "../utils/httpError.js";
import { signAccessToken } from "../utils/tokens.js";
import { logEvent } from "./eventService.js";

// Dashboard sessions with two tokens:
//  * the access token (a JWT, 15 minutes) goes with every API request. It
//    is short-lived because it can't be withdrawn early: a stolen one works
//    until it expires.
//  * the refresh token (random, days) only ever goes to POST
//    /api/auth/refresh, to get a new access token. It lives in an httpOnly
//    cookie, which page scripts can't read, so even an XSS bug in the
//    dashboard couldn't steal it. And it can be withdrawn: it's a database row.
//
// Rotation: each refresh token works once and is swapped for a new one.
// If a token that was already swapped comes back, two parties hold copies
// (you, and someone who stole it). The server can't tell which is which,
// so it ends the whole sign-in (the "family") and logs it.

const DAY = 24 * 60 * 60 * 1000;
// Two browser tabs can refresh at the same moment with the same cookie. A
// token used less than this long ago is answered with an access token
// instead of being treated as stolen (no new refresh token: the browser
// already has the newer one from the first answer).
export const REUSE_GRACE_MS = 30_000;

const newToken = () => `dgr_${randomBytes(32).toString("base64url")}`;

async function issueRefreshToken({ userId, familyId, mfa, tokenVersion, familyExpiresAt, ip }) {
  const token = newToken();
  const expiresAt = new Date(Math.min(Date.now() + env.REFRESH_TOKEN_IDLE_DAYS * DAY, familyExpiresAt.getTime()));
  await prisma.refreshToken.create({
    data: { userId, familyId, tokenHash: sha256(token), mfa, tokenVersion, expiresAt, familyExpiresAt, ip },
  });
  return { token, expiresAt };
}

// After a successful sign-in: an access token plus a new refresh family.
export async function startSession(user, { mfa, ip }) {
  // Tidy up this user's dead sessions while we're here.
  await prisma.refreshToken.deleteMany({ where: { userId: user.id, familyExpiresAt: { lt: new Date() } } });
  const refresh = await issueRefreshToken({
    userId: user.id,
    familyId: randomUUID(),
    mfa,
    tokenVersion: user.tokenVersion,
    familyExpiresAt: new Date(Date.now() + env.REFRESH_TOKEN_MAX_DAYS * DAY),
    ip,
  });
  return { accessToken: signAccessToken(user, { mfa }), refresh };
}

const ended = () => unauthorized("Your session ended. Please log in again.", ErrorCode.SESSION_INVALID);

const revokeFamily = (familyId) =>
  prisma.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });

// POST /api/auth/refresh. Returns { accessToken, refresh? }: `refresh` is
// the replacement token, absent in the two-tabs grace case.
export async function refreshSession(token, ip) {
  if (typeof token !== "string" || !token.startsWith("dgr_")) throw ended();
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  if (!row || row.revokedAt) throw ended();
  const now = Date.now();

  // The account changed since sign-in (password change, sign out everywhere).
  if (row.user.tokenVersion !== row.tokenVersion) {
    await revokeFamily(row.familyId);
    throw ended();
  }
  // Turning 2FA off downgrades the sessions that used it.
  const mfa = row.mfa && row.user.totpEnabled;

  if (row.usedAt) {
    if (now - row.usedAt.getTime() < REUSE_GRACE_MS) return { accessToken: signAccessToken(row.user, { mfa }) };
    await revokeFamily(row.familyId);
    await logEvent({ userId: row.userId, type: "REFRESH_TOKEN_REUSED", data: { session: row.familyId.slice(0, 8) }, ip });
    throw ended();
  }
  if (row.expiresAt.getTime() <= now) throw ended();

  // Claim the token in one statement, so two simultaneous refreshes can't
  // both rotate it. The loser takes the grace path above on a re-read.
  const { count } = await prisma.refreshToken.updateMany({
    where: { id: row.id, usedAt: null, revokedAt: null },
    data: { usedAt: new Date(now) },
  });
  if (count === 0) return refreshSession(token, ip);

  const refresh = await issueRefreshToken({
    userId: row.userId,
    familyId: row.familyId,
    mfa: row.mfa,
    tokenVersion: row.tokenVersion,
    familyExpiresAt: row.familyExpiresAt,
    ip,
  });
  return { accessToken: signAccessToken(row.user, { mfa }), refresh };
}

// Sign out on this browser: its family stops working.
export async function endSession(token) {
  if (typeof token !== "string" || !token.startsWith("dgr_")) return;
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: sha256(token) } });
  if (row) await revokeFamily(row.familyId);
}

// Password change and "sign out everywhere". (The tokenVersion check above
// would refuse these tokens anyway; this also marks them in the database.)
export const endAllSessions = (userId) =>
  prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
