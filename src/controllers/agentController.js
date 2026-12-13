import { z } from "zod";
import * as commands from "../services/commandService.js";
import { logEvent } from "../services/eventService.js";
import { badRequest, conflict } from "../utils/httpError.js";
import { encrypt } from "../utils/crypto.js";
import { prisma } from "../config/database.js";
import { pushClientConfig } from "../services/pushService.js";
import { parseId } from "./validators.js";
import { MAX_WAIT_SECONDS, waitForWake } from "../services/wakeService.js";

const location = z
  .object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    accuracyMeters: z.number().min(0).max(100_000).optional(),
    capturedAt: z.iso.datetime().optional(), // when the device took the fix
    batteryPercent: z.number().int().min(0).max(100).optional(), // lets you judge how long it will keep reporting
  })
  .strict();

const resultBody = z.object({
  status: z.enum(["SUCCEEDED", "FAILED"]),
  // Free-form details from the device (error message, battery level, ...),
  // capped so a misbehaving agent can't fill the database.
  result: z
    .record(z.string(), z.unknown())
    .refine((r) => JSON.stringify(r).length <= 4000, "result is too large (max 4000 characters as JSON)")
    .optional(),
  location: location.optional(),
});

export async function status(req, res) {
  res.json({ ...(await commands.agentStatus(req.device)), push: pushClientConfig() });
}

// The Android app sends its Firebase token after start-up and whenever
// Firebase replaces it; null turns push off for this device. Stored
// encrypted: with it, anyone holding the service-account key could wake
// the phone.
const pushTokenBody = z.object({ token: z.string().min(20).max(4096).regex(/^[\x21-\x7e]+$/).nullable() }).strict();

export async function setPushToken(req, res) {
  if (req.device.platform !== "ANDROID") throw badRequest("Push is only for Android devices");
  const { token } = pushTokenBody.parse(req.body);
  await prisma.device.update({ where: { id: req.device.id }, data: { pushToken: token && encrypt(token) } });
  res.json({ push: token !== null });
}

// Long polling: the agent asks "anything for me?" and the server holds the
// request open for up to `timeout` seconds, answering the moment a command
// is queued. So a command reaches the laptop within about a second, without
// the agent asking every second.
const waitQuery = z.object({ timeout: z.coerce.number().int().min(1).max(MAX_WAIT_SECONDS).default(MAX_WAIT_SECONDS) });

export async function wait(req, res) {
  const { timeout } = waitQuery.parse(req.query);
  // A command may have been queued just before this wait started.
  if (await commands.hasPendingCommands(req.device.id)) return res.json({ wake: true });
  const disconnected = new AbortController();
  res.on("close", () => disconnected.abort());
  const wake = await waitForWake(req.device.id, timeout, disconnected.signal);
  if (!res.writableEnded && !disconnected.signal.aborted) res.json({ wake });
}

export async function fetchCommands(req, res) {
  res.json({ commands: await commands.claimPendingCommands(req.device, req.ip) });
}

export async function postResult(req, res) {
  const commandId = parseId(req.params.commandId, "Command");
  const body = resultBody.parse(req.body);
  res.json({ command: await commands.reportResult(req.device, commandId, body, req.ip) });
}

// Periodic location while in lost mode. Refused otherwise: outside lost mode,
// a location is only recorded when the owner asks for it with LOCATE.
export async function postLocation(req, res) {
  if (!req.device.lostMode) throw conflict("Location reports are only accepted in lost mode");
  const data = location.parse(req.body);
  await logEvent({ userId: req.device.userId, deviceId: req.device.id, type: "LOCATION_REPORTED", data, ip: req.ip });
  res.status(204).end();
}
