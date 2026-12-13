import { prisma } from "../config/database.js";
import { badRequest, conflict, notFound } from "../utils/httpError.js";
import { logEvent } from "./eventService.js";
import { getOwnedDevice } from "./deviceService.js";
import { confirmSecondFactor } from "./mfaService.js";

// How long a command waits for the device before it expires, if the request
// doesn't say. Short for things that are only useful now; longer for actions
// you want to happen whenever a stolen device next comes online.
const DEFAULT_TTL_MINUTES = {
  LOCATE: 60,
  ALARM: 60,
  LOCK: 24 * 60,
  LOST_MODE_ON: 7 * 24 * 60,
  LOST_MODE_OFF: 7 * 24 * 60,
  WIPE: 7 * 24 * 60,
};

// Commands that need a fresh 2FA code in the request, because they can't be undone.
const NEEDS_FRESH_2FA = new Set(["WIPE"]);

export const publicCommand = (c) => ({
  id: c.id,
  deviceId: c.deviceId,
  type: c.type,
  payload: c.payload,
  status: c.status,
  result: c.result,
  createdAt: c.createdAt,
  deliveredAt: c.deliveredAt,
  completedAt: c.completedAt,
  expiresAt: c.expiresAt,
});

// Mark this device's overdue PENDING commands as EXPIRED.
function expireStale(deviceId) {
  return prisma.command.updateMany({
    where: { deviceId, status: "PENDING", expiresAt: { lte: new Date() } },
    data: { status: "EXPIRED" },
  });
}

// ── Dashboard side (owner) ──────────────────────────────────────

export async function queueCommand(userId, deviceId, { type, payload, expiresInMinutes, code, recoveryCode }, ip) {
  const device = await getOwnedDevice(userId, deviceId);
  if (device.revokedAt) throw conflict("Device is revoked");

  if (NEEDS_FRESH_2FA.has(type)) {
    if (!code && !recoveryCode) throw badRequest(`${type} needs a current two-factor code (code or recoveryCode)`);
    await confirmSecondFactor(userId, { code, recoveryCode }, ip);
  }

  const ttl = expiresInMinutes ?? DEFAULT_TTL_MINUTES[type];
  const command = await prisma.command.create({
    data: { deviceId, type, payload, expiresAt: new Date(Date.now() + ttl * 60_000) },
  });
  await logEvent({ userId, deviceId, commandId: command.id, type: "COMMAND_QUEUED", data: { type }, ip });
  return publicCommand(command);
}

export async function listCommands(userId, deviceId, { limit }) {
  await getOwnedDevice(userId, deviceId);
  await expireStale(deviceId);
  const commands = await prisma.command.findMany({
    where: { deviceId },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  return commands.map(publicCommand);
}

// Only a command the device hasn't fetched yet can be withdrawn.
export async function cancelCommand(userId, deviceId, commandId, ip) {
  await getOwnedDevice(userId, deviceId);
  const [command] = await prisma.command.updateManyAndReturn({
    where: { id: commandId, deviceId, status: "PENDING" },
    data: { status: "CANCELLED", completedAt: new Date() },
  });
  if (!command) {
    const exists = await prisma.command.findFirst({ where: { id: commandId, deviceId } });
    if (!exists) throw notFound("Command not found");
    throw conflict(`Command is ${exists.status} and can no longer be cancelled`);
  }
  await logEvent({ userId, deviceId, commandId, type: "COMMAND_CANCELLED", ip });
  return publicCommand(command);
}

// ── Agent side (the device itself) ──────────────────────────────

// Hand the device its pending commands and mark them DELIVERED in one SQL
// statement (UPDATE ... RETURNING). If the device polls twice at the same
// moment, each command is still handed out exactly once.
export async function claimPendingCommands(device) {
  await expireStale(device.id);
  const now = new Date();
  const claimed = await prisma.command.updateManyAndReturn({
    where: { deviceId: device.id, status: "PENDING", expiresAt: { gt: now } },
    data: { status: "DELIVERED", deliveredAt: now },
  });
  claimed.sort((a, b) => a.createdAt - b.createdAt); // oldest first, in the order they were sent

  for (const c of claimed) {
    await logEvent({ userId: device.userId, deviceId: device.id, commandId: c.id, type: "COMMAND_DELIVERED" });
  }
  // The device needs only what to do, not the full record.
  return claimed.map((c) => ({ id: c.id, type: c.type, payload: c.payload, expiresAt: c.expiresAt }));
}

// The device reports how a command went. Only its own DELIVERED commands
// can be completed, and only once.
export async function reportResult(device, commandId, { status, result, location }, ip) {
  const command = await prisma.command.findFirst({ where: { id: commandId, deviceId: device.id } });
  if (!command) throw notFound("Command not found");
  if (command.status !== "DELIVERED") throw conflict(`Command is ${command.status}, not DELIVERED`);

  if (command.type === "LOCATE" && status === "SUCCEEDED" && !location) {
    throw badRequest("A successful LOCATE must include a location");
  }

  const completedAt = new Date();
  const [updated] = await prisma.command.updateManyAndReturn({
    where: { id: command.id, status: "DELIVERED" }, // guards against a double report
    data: { status, result: { ...result, ...(location && { location }) }, completedAt },
  });
  if (!updated) throw conflict("Command was already completed");

  // Side effects of successful commands.
  if (status === "SUCCEEDED" && (command.type === "LOST_MODE_ON" || command.type === "LOST_MODE_OFF")) {
    await prisma.device.update({ where: { id: device.id }, data: { lostMode: command.type === "LOST_MODE_ON" } });
  }

  const base = { userId: device.userId, deviceId: device.id, commandId: command.id, ip };
  await logEvent({ ...base, type: "COMMAND_COMPLETED", data: { type: command.type, status } });
  if (location) await logEvent({ ...base, type: "LOCATION_REPORTED", data: location });

  return publicCommand(updated);
}
