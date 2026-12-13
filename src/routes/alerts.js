import { Router } from "express";
import * as alerts from "../controllers/alertController.js";
import { requireUser } from "../middleware/requireUser.js";
import { require2fa } from "../middleware/require2fa.js";
import { createAlertTestLimiter } from "../middleware/rateLimit.js";

// Alert settings, on the dashboard's Account page.
export function createAlertsRouter() {
  const router = Router();
  router.use(requireUser, require2fa);
  router.get("/", alerts.get);
  router.put("/", alerts.set);
  router.delete("/", alerts.clear);
  router.post("/test", createAlertTestLimiter(), alerts.test);
  return router;
}
