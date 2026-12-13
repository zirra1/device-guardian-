import { prisma } from "../config/database.js";

// Append an entry to the activity log. Never store secrets in `data`.
export function logEvent({ userId, deviceId, commandId, type, data, ip }) {
  return prisma.event.create({ data: { userId, deviceId, commandId, type, data, ip } });
}
