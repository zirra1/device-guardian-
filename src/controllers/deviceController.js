import { z } from "zod";
import { Platform } from "../generated/prisma/enums.ts";
import * as devices from "../services/deviceService.js";
import * as commands from "../services/commandService.js";
import { listQuery, parseId, recoveryCode, totpCode } from "./validators.js";

const enrollBody = z.object({
  name: z.string().trim().min(1).max(64),
  platform: z.enum(Object.values(Platform)),
});

const freshFactor = z
  .object({ code: totpCode.optional(), recoveryCode: recoveryCode.optional() })
  .refine((b) => Boolean(b.code) !== Boolean(b.recoveryCode), {
    message: "Provide either code or recoveryCode",
    path: ["code"],
  });

// ── Command payloads, one shape per command type ──
// .strict() rejects unknown fields, so typos fail loudly instead of being ignored.
// .prefault({}) fills in inner defaults when no payload is sent.
const message = z.string().trim().max(200).optional(); // shown on the lock screen
const contactPhone = z.string().trim().max(30).optional();
const noPayload = z.object({}).strict().optional();

const common = {
  expiresInMinutes: z.number().int().min(1).max(7 * 24 * 60).optional(),
  code: totpCode.optional(),
  recoveryCode: recoveryCode.optional(),
};

const commandBody = z.discriminatedUnion("type", [
  z.object({ type: z.literal("LOCATE"), payload: noPayload, ...common }),
  z.object({ type: z.literal("LOCK"), payload: z.object({ message, contactPhone }).strict().optional(), ...common }),
  z.object({
    type: z.literal("ALARM"),
    payload: z.object({ durationSeconds: z.number().int().min(5).max(600).default(60) }).strict().prefault({}),
    ...common,
  }),
  z.object({ type: z.literal("WIPE"), payload: noPayload, ...common }),
  z.object({
    type: z.literal("LOST_MODE_ON"),
    payload: z
      .object({
        message,
        contactPhone,
        // How often the device should report its location while lost.
        locationIntervalSeconds: z.number().int().min(60).max(3600).default(300),
      })
      .strict()
      .prefault({}),
    ...common,
  }),
  z.object({ type: z.literal("LOST_MODE_OFF"), payload: noPayload, ...common }),
]);

const listDevicesQuery = z.object({ includeRevoked: z.enum(["true", "false"]).default("false") });

export async function enroll(req, res) {
  const body = enrollBody.parse(req.body);
  res.status(201).json(await devices.enrollDevice(req.user.id, body, req.ip));
}

export async function list(req, res) {
  const { includeRevoked } = listDevicesQuery.parse(req.query);
  res.json({ devices: await devices.listDevices(req.user.id, { includeRevoked: includeRevoked === "true" }) });
}

export async function get(req, res) {
  const device = await devices.getOwnedDevice(req.user.id, parseId(req.params.deviceId, "Device"));
  res.json({ device: devices.publicDevice(device) });
}

export async function revoke(req, res) {
  const factors = freshFactor.parse(req.body ?? {});
  const device = await devices.revokeDevice(req.user.id, parseId(req.params.deviceId, "Device"), factors, req.ip);
  res.json({ device });
}

export async function sendCommand(req, res) {
  const deviceId = parseId(req.params.deviceId, "Device");
  const body = commandBody.parse(req.body);
  res.status(201).json({ command: await commands.queueCommand(req.user.id, deviceId, body, req.ip) });
}

export async function listCommands(req, res) {
  const { limit } = listQuery.parse(req.query);
  const list = await commands.listCommands(req.user.id, parseId(req.params.deviceId, "Device"), { limit });
  res.json({ commands: list });
}

export async function cancelCommand(req, res) {
  const deviceId = parseId(req.params.deviceId, "Device");
  const commandId = parseId(req.params.commandId, "Command");
  res.json({ command: await commands.cancelCommand(req.user.id, deviceId, commandId, req.ip) });
}

export async function deviceEvents(req, res) {
  const deviceId = parseId(req.params.deviceId, "Device");
  await devices.getOwnedDevice(req.user.id, deviceId);
  const query = listQuery.parse(req.query);
  res.json({ events: await devices.listEvents(req.user.id, { deviceId, ...query }) });
}

export async function accountEvents(req, res) {
  const query = listQuery.parse(req.query);
  res.json({ events: await devices.listEvents(req.user.id, query) });
}
