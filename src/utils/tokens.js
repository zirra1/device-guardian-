import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

// Fixed algorithm, issuer and audience. Verifying with an explicit algorithm
// list blocks "alg: none" and algorithm-confusion attacks.
const ALGORITHM = "HS256";
const ISSUER = "device-guardian";
const AUDIENCE = "device-guardian-api";

// Access token for a signed-in user. `typ` stops a different kind of token
// (e.g. the 2FA step token) from being accepted as an access token.
// `mfa` records whether a second factor was checked to get this token; device
// routes only accept tokens where it is true.
export function signAccessToken(userId, { mfa }) {
  return jwt.sign({ typ: "access", mfa: mfa === true }, env.JWT_SECRET, {
    algorithm: ALGORITHM,
    subject: userId,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: env.JWT_EXPIRES_IN,
  });
}

// Returns { userId, mfa }, or throws if the token is invalid, expired or the wrong type.
export function verifyAccessToken(token) {
  const payload = jwt.verify(token, env.JWT_SECRET, {
    algorithms: [ALGORITHM],
    issuer: ISSUER,
    audience: AUDIENCE,
  });
  if (payload.typ !== "access" || typeof payload.sub !== "string") {
    throw new Error("Not an access token");
  }
  return { userId: payload.sub, mfa: payload.mfa === true };
}

// Short-lived token proving "password was correct, 2FA still pending".
// It only works on POST /api/auth/login/verify; requireUser refuses it
// because its typ is "mfa", not "access".
export function signMfaToken(userId) {
  return jwt.sign({ typ: "mfa" }, env.JWT_SECRET, {
    algorithm: ALGORITHM,
    subject: userId,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: env.MFA_TOKEN_EXPIRES_IN,
  });
}

export function verifyMfaToken(token) {
  const payload = jwt.verify(token, env.JWT_SECRET, {
    algorithms: [ALGORITHM],
    issuer: ISSUER,
    audience: AUDIENCE,
  });
  if (payload.typ !== "mfa" || typeof payload.sub !== "string") {
    throw new Error("Not an MFA token");
  }
  return payload.sub;
}
