import { notFound } from "../utils/httpError.js";

// Reached only when no route matched the request.
export function notFoundHandler(req, res, next) {
  next(notFound(`No route for ${req.method} ${req.path}`));
}
