import express from "express";
import helmet from "helmet";
import { healthRouter } from "./routes/health.js";
import { createAuthRouter } from "./routes/auth.js";
import { createDevicesRouter, createEventsRouter } from "./routes/devices.js";
import { createAgentRouter } from "./routes/agent.js";
import { notFoundHandler } from "./middleware/notFound.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { env } from "./config/env.js";

// Builds the Express app without starting a server, so tests can import it
// and call routes directly with supertest.
export function createApp() {
  const app = express();
  app.set("trust proxy", env.TRUST_PROXY); // so req.ip is the real client behind a proxy

  app.use(helmet()); // secure headers; also removes "X-Powered-By: Express"
  app.use(express.json({ limit: "100kb" })); // parse JSON bodies, reject huge ones

  app.use("/health", healthRouter);
  app.use("/api/auth", createAuthRouter());
  app.use("/api/devices", createDevicesRouter());
  app.use("/api/events", createEventsRouter());
  app.use("/api/agent", createAgentRouter());

  app.use(notFoundHandler); // must come after all routes
  app.use(errorHandler); // must be last
  return app;
}
