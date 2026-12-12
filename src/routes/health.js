import { Router } from "express";
import { prisma } from "../config/database.js";

export const healthRouter = Router();

// Used by uptime monitors and deploy platforms to check the service is alive
// and can reach its database.
healthRouter.get("/", async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok", database: "ok" });
  } catch {
    res.status(503).json({ status: "degraded", database: "unreachable" });
  }
});
