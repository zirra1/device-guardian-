// An error that carries an HTTP status and a message that is safe to show
// to the client. Throw it from anywhere; the error handler turns it into JSON.
// `code` is an optional machine-readable reason, for cases where clients must
// react differently to errors with the same status (e.g. "your session ended"
// vs "that 2FA code was wrong", both 401).
export class HttpError extends Error {
  constructor(status, message, details, code) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.details = details;
    this.code = code;
  }
}

// Error codes clients can rely on.
export const ErrorCode = Object.freeze({
  SESSION_INVALID: "SESSION_INVALID", // token missing/expired/revoked: log in again
  MFA_NOT_ENABLED: "MFA_NOT_ENABLED", // account must turn on 2FA first
  MFA_SESSION_REQUIRED: "MFA_SESSION_REQUIRED", // log in again using a 2FA code
});

export const badRequest = (msg = "Bad request", details) => new HttpError(400, msg, details);
export const unauthorized = (msg = "Unauthorized", code) => new HttpError(401, msg, undefined, code);
export const forbidden = (msg = "Forbidden", code) => new HttpError(403, msg, undefined, code);
export const notFound = (msg = "Not found") => new HttpError(404, msg);
export const conflict = (msg = "Conflict") => new HttpError(409, msg);
