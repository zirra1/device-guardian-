import { ZodError } from "zod";
import { HttpError } from "../utils/httpError.js";
import { env } from "../config/env.js";

// Express recognises an error handler by its four arguments.
// Every thrown or rejected error ends up here and leaves as a consistent
// JSON shape: { error: { message, details? } }.
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  // Errors we raised on purpose.
  if (err instanceof HttpError) {
    return res.status(err.status).json({
      error: {
        message: err.message,
        ...(err.code && { code: err.code }),
        ...(err.details && { details: err.details }),
      },
    });
  }

  // Request body/query failed zod validation.
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: {
        message: "Validation failed",
        details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
    });
  }

  // Unique-constraint violation from Prisma (e.g. duplicate email).
  if (err?.code === "P2002") {
    return res.status(409).json({ error: { message: "Resource already exists" } });
  }

  // Malformed JSON, oversized body, etc. from express.json().
  if (err?.type && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ error: { message: err.expose ? err.message : "Bad request" } });
  }

  // Anything else is a bug: log it in full, but don't leak internals to the client.
  console.error(err);
  res.status(500).json({
    error: { message: "Internal server error", ...(env.NODE_ENV === "development" && { debug: String(err) }) },
  });
}
