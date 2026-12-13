import { verifyAccessToken } from "../utils/tokens.js";
import { getUserById } from "../services/authService.js";
import { unauthorized } from "../utils/httpError.js";

// Protects a route: the request must carry "Authorization: Bearer <accessToken>".
// On success, req.user holds the signed-in user's public fields.
export async function requireUser(req, res, next) {
  const [scheme, token] = (req.get("authorization") ?? "").split(" ");
  if (scheme !== "Bearer" || !token) throw unauthorized("Missing bearer token");

  let userId;
  try {
    userId = verifyAccessToken(token);
  } catch {
    // Expired, tampered with, wrong type... the client doesn't need to know which.
    throw unauthorized("Invalid or expired token");
  }

  // Check the account still exists, so a deleted user's token stops working.
  const user = await getUserById(userId);
  if (!user) throw unauthorized("Invalid or expired token");

  req.user = user;
  next();
}
