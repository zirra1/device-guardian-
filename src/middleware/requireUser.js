import { verifyAccessToken } from "../utils/tokens.js";
import { getUserForToken } from "../services/authService.js";
import { ErrorCode, unauthorized } from "../utils/httpError.js";

// Protects a route: the request must carry "Authorization: Bearer <accessToken>".
// On success, req.user holds the signed-in user's public fields and req.auth
// says how this session was authenticated ({ mfa: true } after a 2FA login).
export async function requireUser(req, res, next) {
  const [scheme, token] = (req.get("authorization") ?? "").split(" ");
  if (scheme !== "Bearer" || !token) throw unauthorized("Missing bearer token", ErrorCode.SESSION_INVALID);

  let claims;
  try {
    claims = verifyAccessToken(token);
  } catch {
    // Expired, tampered with, wrong type... the client doesn't need to know which.
    throw unauthorized("Invalid or expired token", ErrorCode.SESSION_INVALID);
  }

  // The account must still exist and the token must be from its current
  // session version (not from before a password change / sign-out-everywhere).
  const user = await getUserForToken(claims);
  if (!user) throw unauthorized("Invalid or expired token", ErrorCode.SESSION_INVALID);

  req.user = user;
  req.auth = { mfa: claims.mfa };
  next();
}
