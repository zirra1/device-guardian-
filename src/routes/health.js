import { Router } from "express";
import { prisma } from "../config/database.js";
import { redis } from "../config/redis.js";

export const healthRouter = Router();

// Used by uptime monitors and deploy platforms to check the service is alive
// and can reach its database (and Redis, if it uses one).
healthRouter.get("/", async (req, res) => {
  const [database, cache] = await Promise.all([
    prisma.$queryRaw`SELECT 1`.then(() => "ok", () => "unreachable"),
    redis() ? redis().ping().then(() => "ok", () => "unreachable") : null,
  ]);
  const ok = database === "ok" && cache !== "unreachable";
  res.status(ok ? 200 : 503).json({ status: ok ? "ok" : "degraded", database, ...(cache && { redis: cache }) });
});
