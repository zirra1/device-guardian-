import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import helmet from "helmet";
import { healthRouter } from "./routes/health.js";
import { createAuthRouter } from "./routes/auth.js";
import { createDevicesRouter, createEventsRouter } from "./routes/devices.js";
import { createAgentRouter } from "./routes/agent.js";
import { createAlertsRouter } from "./routes/alerts.js";
import { notFoundHandler } from "./middleware/notFound.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { env } from "./config/env.js";

// The built web dashboard (`npm run dashboard:build`). Served by this same
// server, so the dashboard and API share one origin: no CORS needed.
const DEFAULT_DASHBOARD_DIR = fileURLToPath(new URL("../dashboard/dist", import.meta.url));

// Builds the Express app without starting a server, so tests can import it
// and call routes directly with supertest.
export function createApp({ dashboardDir = DEFAULT_DASHBOARD_DIR } = {}) {
  const app = express();
  app.set("trust proxy", env.TRUST_PROXY); // so req.ip is the real client behind a proxy

  // Secure headers; also removes "X-Powered-By: Express". The Content-Security-
  // Policy only lets the page run scripts and styles from this server: even if
  // an attacker got text onto a page, the browser would refuse to run it.
  // (data: images are allowed for the 2FA QR code.)
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          "style-src": ["'self'"],
          // Helmet's default would rewrite http:// asset URLs to https://, which
          // breaks plain-HTTP local use; in production HTTPS comes from the proxy.
          "upgrade-insecure-requests": null,
        },
      },
    }),
  );
  app.use(express.json({ limit: "100kb" })); // parse JSON bodies, reject huge ones

  app.use("/health", healthRouter);
  app.use("/api/auth", createAuthRouter());
  app.use("/api/devices", createDevicesRouter());
  app.use("/api/events", createEventsRouter());
  app.use("/api/agent", createAgentRouter());
  app.use("/api/alerts", createAlertsRouter());

  if (existsSync(dashboardDir)) serveDashboard(app, dashboardDir);

  app.use(notFoundHandler); // must come after all routes
  app.use(errorHandler); // must be last
  return app;
}

function serveDashboard(app, dir) {
  app.use(
    express.static(dir, {
      index: false,
      setHeaders(res, filePath) {
        // Vite puts a content hash in asset file names (index-C19_kfjJ.js), so
        // they can be cached forever; a new build gets new names.
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
      },
    }),
  );
  // Dashboard URLs such as /devices/123 are handled by the browser-side router,
  // so any GET that isn't an API call gets index.html. Never cached, so a new
  // deploy is picked up on the next page load.
  app.get(/^\/(?!api\/|api$|health$).*/, (req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(dir, "index.html"));
  });
}
