import { Router } from "express";
import * as devices from "../controllers/deviceController.js";
import { requireUser } from "../middleware/requireUser.js";
import { require2fa } from "../middleware/require2fa.js";

// Dashboard routes. Every one needs a signed-in user whose session used 2FA.
export function createDevicesRouter() {
  const router = Router();
  router.use(requireUser, require2fa);

  router.post("/", devices.enroll);
  router.get("/", devices.list);
  router.get("/:deviceId", devices.get);
  // POST, not DELETE: it carries a 2FA code in the body, and it revokes rather than deletes.
  router.post("/:deviceId/revoke", devices.revoke);

  router.post("/:deviceId/commands", devices.sendCommand);
  router.get("/:deviceId/commands", devices.listCommands);
  router.post("/:deviceId/commands/:commandId/cancel", devices.cancelCommand);

  router.get("/:deviceId/events", devices.deviceEvents);
  return router;
}

export function createEventsRouter() {
  const router = Router();
  router.get("/", requireUser, require2fa, devices.accountEvents);
  return router;
}
