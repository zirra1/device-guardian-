import express from "express";
import helmet from "helmet";
import { healthRouter } from "./routes/health.js";
import { notFoundHandler } from "./middleware/notFound.js";
import { errorHandler } from "./middleware/errorHandler.js";

// Builds the Express app without starting a server, so tests can import it
// and call routes directly with supertest.
export function createApp() {
  const app = express();

  app.use(helmet()); // secure headers; also removes "X-Powered-By: Express"
  app.use(express.json({ limit: "100kb" })); // parse JSON bodies, reject huge ones

  app.use("/health", healthRouter);
  // Phase 1 routers will be mounted here:
  // app.use("/api/auth", authRouter);
  // app.use("/api/devices", devicesRouter);
  // app.use("/api/agent", agentRouter);

  app.use(notFoundHandler); // must come after all routes
  app.use(errorHandler); // must be last
  return app;
}
