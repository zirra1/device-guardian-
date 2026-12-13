# Device Guardian

A consent-based anti-theft system for **devices you own**. A central backend acts
as the hub: a web dashboard and device agents (Android, laptop) all talk to it.
From the dashboard you can locate, lock, sound an alarm on, wipe, and track your
devices, and switch a device into **lost mode** for heavier tracking.

> **Consent model.** A device only joins your account when *you* install the
> agent on it and enroll it while signed in. The backend never targets a device
> that wasn't explicitly enrolled by its owner, and every command is recorded in
> an audit log.

This repository is **Phase 1: the backend and authentication.**

---

## Architecture

```
 ┌──────────────┐        HTTPS + user JWT         ┌──────────────────────┐
 │ Web dashboard│ ──────────────────────────────▶ │                      │
 └──────────────┘                                 │   Device Guardian    │
                                                  │   backend (Express)  │──▶ PostgreSQL
 ┌──────────────┐   HTTPS + device token (poll)   │                      │    (via Prisma)
 │ Device agent │ ──────────────────────────────▶ │                      │
 │ Android/PC   │ ◀── pending commands ────────── │                      │
 └──────────────┘ ─── command results ──────────▶ └──────────────────────┘
```

- **Users** authenticate with email + password + a TOTP code (two-factor).
- **Devices** authenticate with their own per-device secret token, issued once at
  enrollment. A device token can only read/answer *that device's* commands.
  It can never act as the user.
- **Commands** are a queue: the dashboard inserts `PENDING` rows; the agent polls,
  marks them `DELIVERED`, executes them, and posts back `SUCCEEDED`/`FAILED`.
- **Events** are an append-only activity log (logins, enrollments, commands
  sent, results, location reports).

Polling is deliberately simple for Phase 1. Push (FCM for Android, WebSockets
for laptops) can be added later without changing the data model.

## Tech stack

| Concern            | Choice                         | Why |
|--------------------|--------------------------------|-----|
| Runtime            | Node.js 22 (ES modules)        | Built-in `--watch` and `--env-file`, so no nodemon/dotenv needed in dev |
| HTTP framework     | Express 5                      | Minimal, well documented; v5 forwards errors from `async` handlers automatically |
| Database           | PostgreSQL                     | Relational data (users → devices → commands), strong constraints, JSON columns for payloads |
| ORM                | Prisma 7 + `@prisma/adapter-pg`| Typed queries, a readable schema file, versioned migrations |
| Password hashing   | bcrypt (cost 12)               | Slow on purpose, salted per password |
| Session tokens     | JWT (`jsonwebtoken`)           | Stateless, short-lived (15 min) access tokens |
| Two-factor         | TOTP (`otplib`) + `qrcode`     | Works with any authenticator app; no SMS costs or SIM-swap risk |
| Validation         | zod                            | Rejects malformed input at the edge with clear errors |
| Hardening          | helmet, express-rate-limit     | Secure HTTP headers; throttle brute-force on login/2FA |
| Tests              | vitest + supertest             | Fast runner; supertest calls routes without opening a port |

## Data model

Defined in [`prisma/schema.prisma`](prisma/schema.prisma). Tables and columns are snake_case in PostgreSQL.

| Table      | Key fields |
|------------|------------|
| `users`    | id, email (unique, normalised), passwordHash, totpSecret (encrypted), totpEnabled, totpLastUsedStep, tokenVersion, createdAt |
| `recovery_codes` | id, userId → users, codeHash (SHA-256), usedAt, createdAt |
| `devices`  | id, userId → users, name, platform (`ANDROID`/`WINDOWS`/`MACOS`/`LINUX`), tokenHash (unique), lostMode, lastSeenAt, enrolledAt, revokedAt |
| `commands` | id, deviceId → devices, type (`LOCATE`/`LOCK`/`ALARM`/`WIPE`/`LOST_MODE_ON`/`LOST_MODE_OFF`), payload (JSON), status (`PENDING`/`DELIVERED`/`SUCCEEDED`/`FAILED`/`EXPIRED`/`CANCELLED`), result (JSON), createdAt, deliveredAt, completedAt, expiresAt |
| `events`   | id, userId, deviceId?, commandId?, type, data (JSON), ip, createdAt |

Deleting a user cascades to their devices, commands and events. Devices are normally
*revoked* (`revokedAt`) rather than deleted, so their history stays.

## Security decisions

- **Device tokens are stored hashed** (SHA-256), like passwords. A database leak
  doesn't let anyone impersonate your devices.
- **TOTP secrets are encrypted at rest** (AES-256-GCM, key from `TOTP_ENCRYPTION_KEY`).
- **Login is two-step**: a correct password returns a short-lived `mfaToken`
  that is only valid for the 2FA endpoint. The real access token is issued
  only after a valid TOTP code.
- **2FA codes are single-use**: the last accepted TOTP time step is stored and
  checked atomically, so a code (or a stolen one) can't be replayed, even by two
  simultaneous requests. Codes are accepted ±30 s for clock drift.
- **Recovery codes** (10, single-use, stored as SHA-256 hashes) let you log in if
  the phone with your authenticator app is the one that was stolen. Print them
  or keep them in a password manager, not on the phone.
- **2FA lockout**: 5 wrong codes in 15 minutes locks code entry for that account,
  whichever IP the attempts come from (plus a per-IP limit).
- **Weakening 2FA needs more proof**: disabling needs the password and a code, so
  a stolen access token alone can't turn 2FA off.
- **Device control requires 2FA**: device routes refuse accounts without 2FA,
  and refuse access tokens that weren't issued by a 2FA login (each token
  carries an `mfa` claim). Revoking a device or sending `WIPE` additionally
  needs a fresh code.
- **Location is collected only when you ask**: a `LOCATE` command, or periodic
  reports while you have turned on lost mode. The server refuses periodic
  locations from a device that isn't in lost mode.
- **Devices are isolated**: a device token can only fetch and answer that
  device's commands, revoked devices' tokens stop working immediately, and agent
  traffic is rate-limited per device (120 requests / 15 min).
- **Commands are handed out exactly once**: fetching uses a single
  `UPDATE ... RETURNING` statement, so simultaneous polls can't both receive a
  command, and a result can only be reported once.
- **Every query is scoped to the authenticated owner**, so user A can never see
  or command user B's device, even by guessing IDs.
- **`WIPE` requires re-confirmation** (a fresh TOTP code in the request) because
  it's irreversible.
- **Commands expire** so a stale command doesn't fire weeks later.
- Login and 2FA endpoints are **rate-limited** (login: 10 failed attempts per IP
  per 15 min; sign-up: 5 per IP per hour). Behind a reverse proxy, set
  `TRUST_PROXY` so limits apply to the real client IP.
- **Duplicate emails** are blocked at three levels: the app normalises every
  email (Unicode NFKC, trim, lowercase) and only accepts plain ASCII, so
  `Me@X.com`, `ｍｅ@x.com` and look-alike letters from other alphabets can't
  create a second account; the `UNIQUE` index rejects exact repeats, including
  two simultaneous sign-ups; and a `CHECK` constraint makes PostgreSQL itself
  refuse any email that isn't normalised. A repeat sign-up gets a vague `409`,
  takes the same time as a real one, and logs `SIGNUP_ATTEMPT_EXISTING_EMAIL`
  on the existing account.
- **Sign-up can be closed**: `SIGNUP_ENABLED=false`, or `SIGNUP_ALLOWED_EMAILS`
  to list the only emails allowed to register. For a personal system, close it
  once your account exists: that also stops anyone probing which emails are
  registered.
- **Login doesn't reveal which emails exist**: unknown email and wrong password
  return the same `401`, and take the same time (a dummy bcrypt compare runs
  for unknown emails).
- **Passwords**: minimum 12 characters, maximum 72 bytes (bcrypt silently
  ignores anything past 72 bytes, so longer input is rejected, not truncated).
- **Access tokens** are HS256 JWTs with fixed issuer/audience and a `typ` claim,
  valid 15 minutes. Each carries the user's `tokenVersion`; changing the
  password or "sign out everywhere" increments it, which instantly invalidates
  every existing token (and any half-finished 2FA login). Useful if a laptop
  that was logged in to the dashboard is stolen.

## Project structure

```
device-guardian/
├── prisma/
│   ├── schema.prisma        # Database schema: tables, enums, relations
│   └── migrations/          # Generated SQL migrations (committed)
├── prisma.config.js         # Prisma CLI config: schema path, DB URL from .env
├── src/
│   ├── server.js            # Entry point: starts the HTTP server
│   ├── app.js               # Builds the Express app (separate so tests can import it)
│   ├── config/              # env.js (validated env vars), database.js (shared Prisma client)
│   ├── middleware/          # error handler, 404 handler; later requireUser, requireDevice, rate limits
│   ├── routes/              # URL → controller mapping (auth, devices, agent)
│   ├── controllers/         # Parse request, call service, shape response
│   ├── services/            # Business logic + database access (no Express here)
│   ├── utils/               # Crypto helpers, token helpers
│   └── generated/prisma/    # Generated Prisma client (git-ignored; `npm run db:generate`)
├── tests/                   # vitest + supertest API tests
├── .env.example             # Template for required environment variables
└── package.json
```

The **routes → controllers → services** split keeps HTTP concerns separate from
business rules, so the same service functions can later back a WebSocket or job
queue without rewriting them.

## API

All bodies are JSON. Errors are always `{ "error": { "message", "details"? } }`.

**Auth** (`/api/auth`)
| Method | Path              | Auth          | Purpose |
|--------|-------------------|---------------|---------|
| POST   | `/signup`         | none          | Create account |
| POST   | `/login`          | none          | Check password → `mfaToken` if 2FA is on, otherwise an access token |
| POST   | `/login/verify`   | mfaToken      | `code` (6 digits) or `recoveryCode` → access token |
| GET    | `/me`             | user JWT      | Current user's profile |
| POST   | `/password`       | user JWT      | `{ currentPassword, newPassword, code? }`; code required if 2FA is on. Ends all other sessions, returns a new token |
| POST   | `/logout-all`     | user JWT      | Sign out everywhere: every existing token stops working |
| POST   | `/2fa/setup`      | user JWT      | Generate TOTP secret + QR code |
| POST   | `/2fa/enable`     | user JWT      | Confirm first code → 2FA on, returns 10 recovery codes **once** |
| POST   | `/2fa/disable`    | user JWT      | Needs password **and** a code |
| POST   | `/2fa/recovery-codes` | user JWT  | Needs a code; replaces all recovery codes |

**Devices** (`/api/devices`, used by the dashboard). Every route needs a user JWT
from a **2FA login** (2FA must be enabled on the account).
| Method | Path                                  | Purpose |
|--------|---------------------------------------|---------|
| POST   | `/`                                   | Enroll `{ name, platform }` → device + device token **once** |
| GET    | `/` (`?includeRevoked=true`)          | List my devices |
| GET    | `/:deviceId`                          | One device |
| POST   | `/:deviceId/revoke`                   | Revoke; needs `code` or `recoveryCode` |
| POST   | `/:deviceId/commands`                 | Queue a command (see below) |
| GET    | `/:deviceId/commands` (`?limit=`)     | Command history, newest first |
| POST   | `/:deviceId/commands/:commandId/cancel` | Withdraw a command the device hasn't fetched |
| GET    | `/:deviceId/events` (`?limit=&before=`) | Device activity log |

`GET /api/events` (same auth) returns the whole account's activity log.

**Commands**: `{ "type": ..., "payload"?: ..., "expiresInMinutes"?: 1–10080 }`
| Type | Payload | Default expiry | Notes |
|------|---------|----------------|-------|
| `LOCATE` | none | 1 h | Result must include `location` |
| `ALARM` | `{ durationSeconds: 5–600 = 60 }` | 1 h | |
| `LOCK` | `{ message?, contactPhone? }` | 24 h | Shown on the lock screen |
| `LOST_MODE_ON` | `{ message?, contactPhone?, locationIntervalSeconds: 60–3600 = 300 }` | 7 days | Enables periodic location reports |
| `LOST_MODE_OFF` | none | 7 days | |
| `WIPE` | none | 7 days | Needs `code` or `recoveryCode` in the body |

Command lifecycle: `PENDING` → `DELIVERED` (device fetched it) → `SUCCEEDED` /
`FAILED`; or `EXPIRED` (not fetched in time) / `CANCELLED` (owner withdrew it or
revoked the device).

**Re-delivery**: if a device fetches a command but reports no result within
5 minutes (crash, lost signal), the command is handed out again on its next
poll, up to 3 attempts. After that, or once it expires, it becomes `FAILED`
with `result.error = "no_result_from_device"`. Each delivered command carries
`attempt`; agents must be idempotent and skip a command id they already
finished. For `WIPE`, the agent should report `SUCCEEDED` just before wiping.

**Agent** (`/api/agent`, used by the device itself, `Authorization: Bearer dg_...`)
| Method | Path                            | Purpose |
|--------|---------------------------------|---------|
| GET    | `/commands`                     | Fetch pending (and timed-out) commands; marks them `DELIVERED`, oldest first |
| POST   | `/commands/:commandId/result`   | `{ status: SUCCEEDED/FAILED, result?, location? }` |
| POST   | `/location`                     | `{ latitude, longitude, accuracyMeters?, capturedAt? }`; **lost mode only** |

## Getting started

Prerequisites: Node.js 22+, PostgreSQL 14+.

```bash
npm install
cp .env.example .env        # then edit the values
npm run db:migrate          # apply migrations + generate the Prisma client
npm run dev                 # start with auto-reload on http://localhost:3000
npm test                    # needs PostgreSQL running (tests hit the real DB)
```

If a required variable is missing or malformed, the server refuses to start and
lists which ones are wrong. `GET /health` returns `200` when the API and
database are up, `503` if the database is unreachable.

## Deployment (Docker)

`docker-compose.yml` runs three containers:

| Service   | What it does |
|-----------|--------------|
| `db`      | PostgreSQL 16, data in the `pgdata` volume, not exposed outside Docker |
| `migrate` | Runs `prisma migrate deploy` once (applies pending migrations, never resets), then exits |
| `api`     | The server, started only after `migrate` succeeds; runs as a non-root user with a health check |

```bash
cp .env.example .env        # fill in every value, including POSTGRES_PASSWORD
docker compose up -d --build
curl http://127.0.0.1:3000/health
```

The API listens on `127.0.0.1:3000` only. Expose it through a reverse proxy
that terminates HTTPS (e.g. Caddy or Nginx) and set `TRUST_PROXY=1`. Never
serve the API over plain HTTP on the internet: tokens and passwords travel in
every request.

The production image installs with `npm ci --omit=dev --omit=optional`, which
leaves the Prisma CLI out (the server only needs the generated client), so the
image is ~460 MB instead of ~840 MB.

## Roadmap

- **Phase 1:** backend, auth, 2FA, device enrollment, command queue *(done)*
- **Phase 2:** web dashboard
- **Phase 3:** Android agent
- **Phase 4:** laptop agent (Windows/macOS/Linux)
- **Phase 5:** push delivery, lost-mode tracking cadence, notifications

## Known notes

- Rate-limit counters are in memory, which is fine for one server process. With
  several instances, move them to a shared store such as Redis.

- The Prisma 7 client is generated as TypeScript. Node 22 runs it directly via
  built-in type stripping, so no build step is needed.

- `npm audit` flags a high-severity ReDoS in `effect`, a dependency of the
  **Prisma CLI's** config loader (dev-time only; not present in the production
  Docker image). The
  suggested fix downgrades Prisma to v6, so it's tracked rather than forced.
