import { env } from "../config/env.js";

// The refresh-token cookie.
//  * httpOnly: page scripts can't read it, so XSS can't steal it;
//  * SameSite=Strict: the browser never sends it on requests started by
//    another site, which stops cross-site request forgery (CSRF);
//  * Path=/api/auth: it only travels to the auth routes, not with every
//    request;
//  * Secure: HTTPS only (see COOKIE_SECURE).
export const COOKIE_NAME = "dg_refresh";
const PATH = "/api/auth";
const secure = () => env.COOKIE_SECURE ?? env.NODE_ENV === "production";

export function setSessionCookie(res, { token, expiresAt }) {
  res.cookie(COOKIE_NAME, token, { httpOnly: true, sameSite: "strict", secure: secure(), path: PATH, expires: expiresAt });
}

export function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: "strict", secure: secure(), path: PATH });
}

// Reads one cookie from the Cookie header (no cookie-parser needed for one value).
export function readSessionCookie(req) {
  for (const part of (req.get("cookie") ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE_NAME) return decodeURIComponent(rest.join("="));
  }
  return null;
}

// Every response that signs someone in: the refresh token goes into the
// cookie, never into the JSON body.
export function sendSession(res, { refresh, ...body }) {
  if (refresh) setSessionCookie(res, refresh);
  res.json(body);
}
