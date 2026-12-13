import { prisma } from "../config/database.js";
import { sha256 } from "../utils/crypto.js";
import { unauthorized } from "../utils/httpError.js";

// Protects agent routes: "Authorization: Bearer dg_...". The token is hashed
// and looked up; revoked devices are refused. On success req.device is set,
// and the device's lastSeenAt is updated (the dashboard's "online" indicator).
export async function requireDevice(req, res, next) {
  const [scheme, token] = (req.get("authorization") ?? "").split(" ");
  if (scheme !== "Bearer" || !token?.startsWith("dg_")) throw unauthorized("Missing device token");

  const device = await prisma.device.findUnique({ where: { tokenHash: sha256(token) } });
  if (!device || device.revokedAt) throw unauthorized("Invalid device token");

  req.device = await prisma.device.update({ where: { id: device.id }, data: { lastSeenAt: new Date() } });
  next();
}
