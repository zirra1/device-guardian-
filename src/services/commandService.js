import { prisma } from "../config/database.js";
import { badRequest, conflict, notFound } from "../utils/httpError.js";
import { wakeDevice } from "./wakeService.js";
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

// If the device fetches a command but doesn't report back within this time
// (it crashed, lost signal, was switched off...), the command is handed out
// again on its next poll, up to MAX_DELIVERY_ATTEMPTS times in total. After
// that it's marked FAILED, so it doesn't sit in DELIVERED forever.
// Agents must therefore be idempotent: running a command twice must be safe,
// and they should use the command id to skip one they already finished.
export const ACK_TIMEOUT_MS = 5 * 60 * 1000;
export const MAX_DELIVERY_ATTEMPTS = 3;
const NO_RESULT = { error: "no_result_from_device", message: "The device fetched this command but never reported a result" };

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
  deliveryAttempts: c.deliveryAttempts,
  completedAt: c.completedAt,
  expiresAt: c.expiresAt,
});

// Housekeeping for one device, run before reading its commands:
//  * PENDING past its expiry               → EXPIRED (never reached the device)
//  * DELIVERED, no result within the
//    timeout, and it can't be re-sent
//    (attempts used up, or expired)        → FAILED with a "no result" reason
// Re-sendable stale DELIVERED commands are left for claimPendingCommands.
async function sweepStale(deviceId) {
  const now = new Date();
  const ackCutoff = new Date(now.getTime() - ACK_TIMEOUT_MS);
  await prisma.command.updateMany({
    where: { deviceId, status: "PENDING", expiresAt: { lte: now } },
    data: { status: "EXPIRED" },
  });
  await prisma.command.updateMany({
    where: {
      deviceId,
      status: "DELIVERED",
      deliveredAt: { lt: ackCutoff },
      OR: [{ deliveryAttempts: { gte: MAX_DELIVERY_ATTEMPTS } }, { expiresAt: { lte: now } }],
    },
    data: { status: "FAILED", result: NO_RESULT, completedAt: now },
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
  wakeDevice(device); // deliver now instead of at the device's next check-in
  return publicCommand(command);
}

export async function listCommands(userId, deviceId, { limit }) {
  await getOwnedDevice(userId, deviceId);
  await sweepStale(deviceId);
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

// Hand the device its commands and mark them DELIVERED in one SQL statement
// (UPDATE ... RETURNING), so two simultaneous polls never get the same one.
// Included: new PENDING commands, plus DELIVERED ones that got no result
// within ACK_TIMEOUT_MS and still have delivery attempts left.
export const LOST_CHECK_IN_EVERY_MS = 15 * 60 * 1000;

// In lost mode, keep a trail of the IP addresses the device checks in from:
// a laptop often can't report GPS, but its IP shows roughly where it is (your
// internet provider or the police can trace it). Logged when the IP changes,
// and otherwise at most every 15 minutes, so the log stays readable.
async function recordLostModeCheckIn(device, ip) {
  if (!device.lostMode) return;
  const last = await prisma.event.findFirst({
    where: { deviceId: device.id, type: "LOST_MODE_CHECK_IN" },
    orderBy: { createdAt: "desc" },
  });
  if (last && last.ip === ip && Date.now() - last.createdAt.getTime() < LOST_CHECK_IN_EVERY_MS) return;
  const newIp = !last || last.ip !== ip;
  await logEvent({ userId: device.userId, deviceId: device.id, type: "LOST_MODE_CHECK_IN", data: { newIp }, ip });
}

export async function hasPendingCommands(deviceId) {
  const count = await prisma.command.count({ where: { deviceId, status: "PENDING", expiresAt: { gt: new Date() } } });
  return count > 0;
}

export async function claimPendingCommands(device, ip) {
  await sweepStale(device.id);
  await recordLostModeCheckIn(device, ip);
  const now = new Date();
  const ackCutoff = new Date(now.getTime() - ACK_TIMEOUT_MS);
  const claimed = await prisma.command.updateManyAndReturn({
    where: {
      deviceId: device.id,
      expiresAt: { gt: now },
      OR: [
        { status: "PENDING" },
        { status: "DELIVERED", deliveredAt: { lt: ackCutoff }, deliveryAttempts: { lt: MAX_DELIVERY_ATTEMPTS } },
      ],
    },
    data: { status: "DELIVERED", deliveredAt: now, deliveryAttempts: { increment: 1 } },
  });
  claimed.sort((a, b) => a.createdAt - b.createdAt); // oldest first, in the order they were sent

  for (const c of claimed) {
    await logEvent({
      userId: device.userId,
      deviceId: device.id,
      commandId: c.id,
      type: "COMMAND_DELIVERED",
      data: { attempt: c.deliveryAttempts },
      ip,
    });
  }
  // The device needs only what to do, not the full record. `attempt` > 1 tells
  // it this is a re-send, so it can check whether it already ran the command.
  return claimed.map((c) => ({ id: c.id, type: c.type, payload: c.payload, expiresAt: c.expiresAt, attempt: c.deliveryAttempts }));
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
  if (location) {
    // A Locate result carries the battery level next to the location; keep
    // it with the location so the dashboard shows both.
    const battery = Number.isInteger(result?.batteryPercent) && result.batteryPercent >= 0 && result.batteryPercent <= 100;
    await logEvent({ ...base, type: "LOCATION_REPORTED", data: { ...location, ...(battery && { batteryPercent: result.batteryPercent }) } });
  }

  return publicCommand(updated);
}

// What the agent needs to know about itself: used at enrollment to check the
// token, and after a reboot or reinstall to restore lost mode. The lost-mode
// settings (message, contact phone, report interval) come from the latest
// LOST_MODE_ON the device carried out.
export async function agentStatus(device) {
  let lostModeSettings = null;
  if (device.lostMode) {
    const last = await prisma.command.findFirst({
      where: { deviceId: device.id, type: "LOST_MODE_ON", status: "SUCCEEDED" },
      orderBy: { completedAt: "desc" },
    });
    lostModeSettings = last?.payload ?? null;
  }
  return {
    device: { id: device.id, name: device.name, platform: device.platform, lostMode: device.lostMode },
    lostModeSettings,
  };
}
