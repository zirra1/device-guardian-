# syntax=docker/dockerfile:1
# Multi-stage build: one image with build tools for generating the Prisma
# client and running migrations, and a small production image without them.

# ── build: all dependencies (incl. the Prisma CLI) + generated client ──
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
COPY prisma.config.js ./
COPY src ./src
# prisma.config.js requires DATABASE_URL to be set, but generating the client
# never connects, so a placeholder is enough here.
RUN DATABASE_URL="postgresql://placeholder/unused" npx prisma generate

# Build the web dashboard into dashboard/dist (static HTML/JS/CSS).
COPY dashboard/package.json dashboard/package-lock.json ./dashboard/
RUN npm --prefix dashboard ci
COPY dashboard ./dashboard
RUN npm --prefix dashboard run build

# ── migrate: one-off job that applies pending migrations, then exits ──
# `migrate deploy` only applies migration files; it never resets or drops data.
FROM build AS migrate
CMD ["npx", "prisma", "migrate", "deploy"]

# ── runtime: production dependencies + app code only ──
FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
# --omit=optional as well as --omit=dev: @prisma/client lists the Prisma CLI
# as an optional peer, so the lockfile marks the CLI "devOptional" and
# --omit=dev alone still installs it. The server only needs the generated
# client, so this keeps ~250 MB of CLI tooling (including the package npm
# audit flags) out of the production image.
RUN npm ci --omit=dev --omit=optional && npm cache clean --force
COPY --from=build /app/src ./src
# Only the built files: the dashboard's own node_modules aren't needed at runtime.
COPY --from=build /app/dashboard/dist ./dashboard/dist
# Run as the unprivileged "node" user that the official image provides, not root.
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
