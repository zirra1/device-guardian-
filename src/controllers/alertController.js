import { z } from "zod";
import * as alerts from "../services/alertService.js";

const settingsBody = z
  .object({
    channel: z.enum(["NTFY", "WEBHOOK"]),
    url: z.string().trim().min(1).max(2000),
  })
  .strict();

export async function get(req, res) {
  res.json(await alerts.getAlertSettings(req.user.id));
}

export async function set(req, res) {
  res.json(await alerts.setAlertSettings(req.user.id, settingsBody.parse(req.body)));
}

export async function clear(req, res) {
  res.json(await alerts.clearAlertSettings(req.user.id));
}

export async function test(req, res) {
  await alerts.sendTestAlert(req.user.id);
  res.json({ sent: true });
}
