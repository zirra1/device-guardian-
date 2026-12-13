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
// `ver` is the user's tokenVersion when the token was issued.
export function signAccessToken(user, { mfa }) {
  return jwt.sign({ typ: "access", mfa: mfa === true, ver: user.tokenVersion }, env.JWT_SECRET, {
    algorithm: ALGORITHM,
    subject: user.id,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: env.JWT_EXPIRES_IN,
  });
}

// Returns { userId, mfa, ver }, or throws if the token is invalid, expired or the wrong type.
export function verifyAccessToken(token) {
  const payload = jwt.verify(token, env.JWT_SECRET, {
    algorithms: [ALGORITHM],
    issuer: ISSUER,
    audience: AUDIENCE,
  });
  if (payload.typ !== "access" || typeof payload.sub !== "string") {
    throw new Error("Not an access token");
  }
  return { userId: payload.sub, mfa: payload.mfa === true, ver: payload.ver };
}

// Short-lived token proving "password was correct, 2FA still pending".
// It only works on POST /api/auth/login/verify; requireUser refuses it
// because its typ is "mfa", not "access".
export function signMfaToken(user) {
  return jwt.sign({ typ: "mfa", ver: user.tokenVersion }, env.JWT_SECRET, {
    algorithm: ALGORITHM,
    subject: user.id,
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
  return { userId: payload.sub, ver: payload.ver };
}
