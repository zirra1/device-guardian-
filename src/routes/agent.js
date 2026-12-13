import { Router } from "express";
import * as agent from "../controllers/agentController.js";
import { requireDevice } from "../middleware/requireDevice.js";
import { createAgentLimiter } from "../middleware/rateLimit.js";

// Routes the device agent calls, authenticated by its device token.
// A device can only see and answer its own commands.
export function createAgentRouter() {
  const router = Router();
  router.use(requireDevice, createAgentLimiter());

  router.get("/me", agent.status);
  router.get("/wait", agent.wait);
  router.post("/push-token", agent.setPushToken);
  router.get("/commands", agent.fetchCommands);
  router.post("/commands/:commandId/result", agent.postResult);
  router.post("/location", agent.postLocation);
  return router;
}
