import { z } from "zod";
import * as commands from "../services/commandService.js";
import { logEvent } from "../services/eventService.js";
import { conflict } from "../utils/httpError.js";
import { parseId } from "./validators.js";

const location = z
  .object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    accuracyMeters: z.number().min(0).max(100_000).optional(),
    capturedAt: z.iso.datetime().optional(), // when the device took the fix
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
  res.json(await commands.agentStatus(req.device));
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
