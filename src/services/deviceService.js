import { prisma } from "../config/database.js";
import { generateDeviceToken, sha256 } from "../utils/crypto.js";
import { conflict, notFound } from "../utils/httpError.js";
import { logEvent } from "./eventService.js";
import { confirmSecondFactor } from "./mfaService.js";

// Never expose tokenHash.
export const publicDevice = (d) => ({
  id: d.id,
  name: d.name,
  platform: d.platform,
  lostMode: d.lostMode,
  lastSeenAt: d.lastSeenAt,
  enrolledAt: d.enrolledAt,
  revokedAt: d.revokedAt,
});

// Every lookup is scoped to the owner. Another user's device gives the same
// 404 as a device that doesn't exist, so IDs can't be probed.
export async function getOwnedDevice(userId, deviceId) {
  const device = await prisma.device.findFirst({ where: { id: deviceId, userId } });
  if (!device) throw notFound("Device not found");
  return device;
}

export async function enrollDevice(userId, { name, platform }, ip) {
  const deviceToken = generateDeviceToken();
  const device = await prisma.device.create({
    data: { userId, name, platform, tokenHash: sha256(deviceToken) },
  });
  await logEvent({ userId, deviceId: device.id, type: "DEVICE_ENROLLED", data: { name, platform }, ip });
  // The only time the raw token exists outside the device. It can't be shown again.
  return { device: publicDevice(device), deviceToken };
}

export async function listDevices(userId, { includeRevoked }) {
  const devices = await prisma.device.findMany({
    where: { userId, ...(includeRevoked ? {} : { revokedAt: null }) },
    orderBy: { enrolledAt: "asc" },
  });
  return devices.map(publicDevice);
}

// Revoking stops the device's token working and cancels its unfinished
// commands. It needs a fresh 2FA code: otherwise someone with a stolen session
// could cut a stolen device off from your account.
export async function revokeDevice(userId, deviceId, factors, ip) {
  const device = await getOwnedDevice(userId, deviceId);
  if (device.revokedAt) throw conflict("Device is already revoked");

  await confirmSecondFactor(userId, factors, ip);

  const [updated] = await prisma.$transaction([
    prisma.device.update({ where: { id: device.id }, data: { revokedAt: new Date(), lostMode: false, pushToken: null } }),
    prisma.command.updateMany({
      where: { deviceId: device.id, status: { in: ["PENDING", "DELIVERED"] } },
      data: { status: "CANCELLED", completedAt: new Date() },
    }),
  ]);
  await logEvent({ userId, deviceId: device.id, type: "DEVICE_REVOKED", ip });
  return publicDevice(updated);
}

// Activity log, newest first. `before` is a timestamp cursor for paging.
export async function listEvents(userId, { deviceId, limit, before }) {
  return prisma.event.findMany({
    where: {
      userId,
      ...(deviceId && { deviceId }),
      ...(before && { createdAt: { lt: before } }),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true, deviceId: true, commandId: true, type: true, data: true, ip: true, createdAt: true },
  });
}
