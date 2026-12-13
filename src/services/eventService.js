import { prisma } from "../config/database.js";
import { alertForEvent } from "./alertService.js";

// Append an entry to the activity log. Never store secrets in `data`.
// Important events also become alerts to the owner (alertService), sent
// in the background so a slow alert service never slows a request down.
export async function logEvent({ userId, deviceId, commandId, type, data, ip }) {
  const event = await prisma.event.create({ data: { userId, deviceId, commandId, type, data, ip } });
  void alertForEvent(event);
  return event;
}
