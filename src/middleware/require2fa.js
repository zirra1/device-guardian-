import { ErrorCode, forbidden } from "../utils/httpError.js";

// Use after requireUser. Device routes can lock and wipe real hardware, so a
// password alone isn't enough: the account must have 2FA on, and this session
// must have been created by a login that checked a 2FA or recovery code.
export function require2fa(req, res, next) {
  if (!req.user.totpEnabled) {
    throw forbidden("Enable two-factor authentication to manage devices", ErrorCode.MFA_NOT_ENABLED);
  }
  if (!req.auth?.mfa) {
    // E.g. a token from before 2FA was switched on.
    throw forbidden("Log in again with your two-factor code to manage devices", ErrorCode.MFA_SESSION_REQUIRED);
  }
  next();
}
