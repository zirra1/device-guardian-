# Device Guardian

A consent-based anti-theft system for **devices you own**. A central backend acts
as the hub: a web dashboard and device agents (Android, laptop) all talk to it.
From the dashboard you can locate, lock, sound an alarm on, wipe, and track your
devices, and switch a device into **lost mode** for heavier tracking.

> **Consent model.** A device only joins your account when *you* install the
> agent on it and enroll it while signed in. The backend never targets a device
> that wasn't explicitly enrolled by its owner, and every command is recorded in
> an audit log.

This repository contains **Phase 1 (backend and authentication)**,
**Phase 2 (the web dashboard)**, **Phase 3 (the Android agent)** and
**Phase 4 (the laptop agent for macOS, Windows and Linux)**.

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
| Dashboard          | React 19 + Vite + React Router | Small, well-known UI library; Vite gives instant reloads in development and a static build for production |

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
- **Rate-limit counters live in Redis** when `REDIS_URL` is set (Docker Compose
  sets it), and in the server's memory otherwise. In memory, every server
  process counts on its own and a restart resets the counts: three copies
  behind a load balancer would give an attacker three times the attempts, and
  restarting the server would wipe them. Redis is one shared, fast in-memory
  store, so the limits hold across processes and restarts. Keys look like
  `dg:rl:login:<ip>` and expire with their window.
  - If Redis is unreachable **at startup**, the server stops with a message,
    rather than run without the protection you configured.
  - If it goes away **while running**, requests are allowed without limits
    (logged every 30 seconds) instead of refused, so a Redis outage can't lock
    you out of your own dashboard. Login stays protected by bcrypt's slowness
    and by the per-account 2FA lockout, which is stored in PostgreSQL. The
    client reconnects by itself and `/health` reports `redis: unreachable`
    meanwhile.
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
- **The dashboard** is served by the API itself (same origin), so there is no
  CORS to configure and the browser sends tokens only to your server. A strict
  Content-Security-Policy allows scripts and styles only from that origin (no
  inline code), which blunts cross-site scripting. The access token is kept
  only in the page's memory, never in `localStorage`/`sessionStorage`.
- **Access tokens** are HS256 JWTs with fixed issuer/audience and a `typ` claim,
  valid 15 minutes. Each carries the user's `tokenVersion`; changing the
  password or "sign out everywhere" increments it, which instantly invalidates
  every existing token (and any half-finished 2FA login). Useful if a laptop
  that was logged in to the dashboard is stolen.
- **Refresh tokens** keep a dashboard session going past those 15 minutes
  without logging in again. A refresh token is a random value (only its
  SHA-256 hash is stored) in a cookie that is:
  `HttpOnly` (page scripts, and so XSS, can't read it), `SameSite=Strict` (never
  sent on requests started by other sites, which stops CSRF), limited to
  `Path=/api/auth`, and `Secure` (HTTPS only) in production.
  - **Rotation**: each one works once; using it returns a new one.
  - **Reuse detection**: if an already-used token comes back, someone has a
    copy. The server can't tell the copy from the original, so it ends that
    whole sign-in, logs `REFRESH_TOKEN_REUSED` and sends an urgent alert. Two
    tabs refreshing at the same moment get a 30-second grace (an access token,
    no new refresh token) instead of being treated as theft.
  - **Lifetime**: a session ends after 7 days without use or 30 days after
    sign-in (`REFRESH_TOKEN_IDLE_DAYS`, `REFRESH_TOKEN_MAX_DAYS`), and at once
    on log out, "sign out everywhere" and password changes. Turning 2FA off
    downgrades sessions that used it.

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
│   ├── middleware/          # requireUser, require2fa, requireDevice, rate limits, error + 404 handlers
│   ├── routes/              # URL → controller mapping (auth, devices, agent, alerts)
│   ├── controllers/         # Parse request, call service, shape response
│   ├── services/            # Business logic + database access (no Express here)
│   ├── utils/               # Crypto and token helpers, SSRF-safe HTTP client (safeHttp.js)
│   └── generated/prisma/    # Generated Prisma client (git-ignored; `npm run db:generate`)
├── android/                 # Phase 3: Android agent (Kotlin, built with Gradle)
│   ├── app/src/main/        # The app: manifest, Kotlin code, layouts
│   ├── app/src/test/        # Unit tests, plus a test against a live server
│   └── scripts/live-test.mjs # Sets up that live test and checks what the server recorded
├── laptop-agent/            # Phase 4: laptop agent (Node.js, no dependencies)
│   ├── bin/dg-agent.js      # Command line: enroll, install-service, status, check, run, unenroll
│   ├── src/platform/        # macOS, Windows and Linux commands for lock, alarm, location
│   └── test/                # node:test unit tests (npm run agent:test)
├── dashboard/               # Phase 2: React web dashboard (its own package.json)
│   ├── src/api.js           # fetch wrapper: adds the token, turns errors into ApiError
│   ├── src/auth.jsx         # Login state: access token in memory, renewed with the refresh cookie
│   ├── src/pages/           # Login, Signup, Setup2fa, Devices, DeviceDetail, Activity, Account
│   ├── src/components/      # Layout + small shared UI pieces (dialogs, badges, fields)
│   └── dist/                # Production build (git-ignored; `npm run dashboard:build`)
├── tests/                   # vitest + supertest API tests
├── .env.example             # Template for required environment variables
└── package.json
```

The **routes → controllers → services** split keeps HTTP concerns separate from
business rules, so the same service functions can later back a WebSocket or job
queue without rewriting them.

## API

All bodies are JSON. Errors are always `{ "error": { "message", "code"?, "details"? } }`.
`code` is a stable machine-readable value where a client must react to the
error: `SESSION_INVALID` (token expired or revoked; log in again),
`MFA_NOT_ENABLED` (set up 2FA first), `MFA_SESSION_REQUIRED` (log in again
with 2FA).

**Auth** (`/api/auth`)
| Method | Path              | Auth          | Purpose |
|--------|-------------------|---------------|---------|
| POST   | `/signup`         | none          | Create account |
| POST   | `/login`          | none          | Check password → `mfaToken` if 2FA is on, otherwise an access token |
| POST   | `/login/verify`   | mfaToken      | `code` (6 digits) or `recoveryCode` → access token |
| GET    | `/me`             | user JWT      | Current user's profile |
| POST   | `/refresh`        | refresh cookie | New access token, and a new refresh cookie (rotation) |
| POST   | `/logout`         | refresh cookie | Ends this browser's session and clears the cookie |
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
| GET    | `/me`                           | `{ device: { id, name, platform, lostMode }, lostModeSettings, push }`: checks the token at enrollment and restores lost mode after a reinstall. `push` holds the Android Firebase settings, or `null` |
| GET    | `/wait` (`?timeout=1–50`)       | Long poll: answers `{ wake: true }` as soon as a command is queued, or `{ wake: false }` after `timeout` seconds |
| POST   | `/push-token`                   | `{ token }` (Android only): the phone's Firebase token, stored encrypted; `null` turns push off |
| GET    | `/commands`                     | Fetch pending (and timed-out) commands; marks them `DELIVERED`, oldest first |
| POST   | `/commands/:commandId/result`   | `{ status: SUCCEEDED/FAILED, result?, location? }` |
| POST   | `/location`                     | `{ latitude, longitude, accuracyMeters?, capturedAt?, batteryPercent? }`; **lost mode only** |

While a device is in lost mode, its check-ins are also logged as
`LOST_MODE_CHECK_IN` events with the IP address it used (when the address
changes, otherwise at most every 15 minutes): a trail of where it has been
online, even without GPS.

**Alerts** (`/api/alerts`, dashboard; user JWT from a 2FA login)
| Method | Path    | Purpose |
|--------|---------|---------|
| GET    | `/`     | `{ channel, destination }`: `NTFY`/`WEBHOOK` and a masked address, or nulls |
| PUT    | `/`     | `{ channel: "NTFY" or "WEBHOOK", url }`: HTTPS, public address, port 443 |
| DELETE | `/`     | Turn alerts off |
| POST   | `/test` | Send a test alert (5 per 15 minutes); `502` with the reason if it fails |

## Getting started

Prerequisites: Node.js 22+, PostgreSQL 14+.

```bash
npm install
cp .env.example .env        # then edit the values
npm run db:migrate          # apply migrations + generate the Prisma client
npm run dev                 # start with auto-reload on http://localhost:3000
npm test                    # needs PostgreSQL running (tests hit the real DB)
TEST_REDIS_URL=redis://127.0.0.1:6379/15 npm test   # also runs the Redis tests (uses database 15)
```

If a required variable is missing or malformed, the server refuses to start and
lists which ones are wrong. `GET /health` returns `200` when the API and
database are up, `503` if the database is unreachable.

### Working on the dashboard

```bash
npm run dashboard:install   # once: installs the dashboard's own dependencies
npm run dev                 # terminal 1: the API on :3000
npm run dashboard:dev       # terminal 2: the dashboard on http://localhost:5173
```

In development Vite serves the dashboard and forwards `/api` and `/health` to
the API, so changes to the UI show up instantly. For production,
`npm run dashboard:build` writes `dashboard/dist/`, and the API serves it at
`http://localhost:3000/` (any path that isn't `/api` or `/health` gets the
dashboard's `index.html`, so links like `/devices/3` work on reload).

**What the dashboard does**

- Sign up, then set up 2FA (QR code, then 10 recovery codes to save) before
  any device page opens. Log in in two steps: password, then code.
- **Devices**: enroll a device (its token is shown once, to paste into the
  agent), see which are online (seen in the last 2 minutes) and in lost mode.
- **Device page**: last known location with a map link, buttons for Locate,
  Alarm, Lock and Lost mode, the command history with Cancel for commands
  not yet fetched, and the device's activity. It refreshes every 5 seconds
  while a command is in progress, every 30 seconds otherwise, and pauses
  while the tab is hidden.
- **Danger zone**: Wipe needs you to type the device name and a 2FA code;
  Revoke needs a 2FA code.
- **Activity**: the whole account's log, with warnings (failed logins, wrong
  2FA codes, sign-up attempts with your email) highlighted.
- **Account**: change password, new recovery codes, sign out everywhere.

You stay signed in while you use the dashboard, also after a reload or in a
new tab, for up to 30 days (7 days if you don't use it). When an access token
expires, the dashboard quietly gets a new one with the refresh cookie and
repeats the request. **Log out** ends the session on that browser.

The cookie is `Secure` (HTTPS only) when `NODE_ENV=production`. Browsers make
an exception for `http://localhost` and `http://127.0.0.1`, so the Docker setup
works as is. If you open a production server over plain http from another
machine on your network, set `COOKIE_SECURE=false`, or better, put HTTPS in
front of it.

## Android agent

The app in `android/` runs on the phone you want to protect (Android 8.0 or
newer). It has one screen: enroll, see the status, and allow permissions.

**What each command does on the phone**

| Command | On the phone | Needs |
|---------|--------------|-------|
| `LOCATE` | Takes a fresh location fix (best of GPS and network, 30 s limit) and reports it with the battery level | Location, "Allow all the time" |
| `ALARM` | Plays the alarm tone at full alarm volume, even on silent, with a Stop button in a notification. Reported straight away, then rings (at most 9 minutes) | — |
| `LOCK` | Locks the screen at once; the message and phone number appear as a notification on the lock screen | Device admin |
| `LOST_MODE_ON` | Shows "This phone is lost" with your message and number on the lock screen, and reports its location every `locationIntervalSeconds` | Location, notifications |
| `LOST_MODE_OFF` | Removes the message and stops the reports | — |
| `WIPE` | Factory reset | Device admin |

If a feature's permission is missing, the command comes back `FAILED` with a
clear code, such as `device_admin_not_active` or `background_location_not_allowed`,
so the dashboard shows why.

**How it works**

- **Polling, every 15 minutes** (the shortest regular interval Android allows),
  plus a quicker loop at the lost-mode interval while lost mode is on, and
  "Check now" in the app. It uses Android's WorkManager, which survives
  reboots and app updates and only runs when there is a network. A command
  can therefore take up to about 15 minutes to arrive, unless you turn on
  **instant commands** with Firebase push (see "Instant commands on Android"
  below): then it arrives within seconds.
- **Android may delay background work** on an idle phone (Doze). Setting the
  app's battery use to "Unrestricted" helps. A stolen phone that is moving
  isn't idle, so lost-mode reports keep coming.
- **No Google Play services needed**: location comes from Android's own
  LocationManager.
- **Re-sent commands**: the app saves each report before sending it. If the
  server re-sends a command whose report got lost, commands that are safe to
  repeat (Locate, Lock, Lost mode) run again; the alarm doesn't ring a second
  time, and the saved report is sent instead.
- **The server decides lost mode**: on each 15-minute check the app asks
  `GET /api/agent/me` and follows it, so a reinstalled app picks lost mode
  back up.

**Security decisions**

- The device token is **encrypted with a key in the Android Keystore**
  (generated in the phone's secure hardware where available, and impossible
  to read out), and **excluded from backups and phone-to-phone transfers**.
- **Release builds use HTTPS only** (enforced by Android's network security
  config and by the app). Debug builds also allow `http://` so you can test
  against your computer on your home Wi-Fi.
- The app **never follows a redirect**, which could carry the token to
  another server.
- The QR code only **fills in the form**. You still check the server address
  and tap Enroll, so a malicious link can't enroll the phone with someone
  else's server. The app checks the token with the server before saving it.
- **Unenrolling asks for the phone's own PIN, pattern or password.**
- **Device admin** asks only for the two powers it uses: lock and wipe.

**Build and install** (on your Mac)

1. Install [Android Studio](https://developer.android.com/studio). It includes
   the Android SDK and Java.
2. **File → Open** and choose the `android` folder.
3. On the phone: **Settings → About phone**, tap **Build number** 7 times,
   then turn on **Developer options → USB debugging**. Connect it with a
   cable and accept the prompt.
4. Press **Run ▶**. Android Studio builds the debug app and installs it.

From the command line instead (needs the Android SDK; `adb` comes with it):

```bash
cd android && ./gradlew assembleDebug
adb install app/build/outputs/apk/debug/app-debug.apk
```

**Enroll the phone**

1. Start the server on your Mac (`npm run dev`). The phone must be on the same
   Wi-Fi. If macOS asks whether to accept incoming connections for `node`,
   choose Allow.
2. In the dashboard, enroll a device with platform **Android**. In the
   dialog, replace `localhost` with your Mac's Wi-Fi address (System
   Settings → Wi-Fi → Details), e.g. `http://192.168.1.20:3000`.
3. Scan the QR code with the phone's camera, check the address, tap **Enroll**,
   then allow the permissions on the app's screen.

**Tests**

```bash
cd android && ./gradlew testDebugUnitTest   # unit tests (input rules, report format, journal)
node android/scripts/live-test.mjs http://localhost:3000   # the app's API client against a running server
```

The live test creates a throwaway account with 2FA, enrolls a device, queues
commands, runs the app's real API client against the server, and prints what
the server recorded. Delete the test account afterwards.

**Known limits**

- Anyone who can unlock the phone can turn off device admin and uninstall the
  app. Without a device-owner setup (meant for company phones), no app can
  prevent that. Your screen lock is the real protection.
- The lock-screen message is a notification: Android lets only device-owner
  apps put text on the lock screen itself.
- A wipe is reported `SUCCEEDED` if Android accepted it. That report can be
  lost if the phone resets faster than the network; the dashboard then shows
  the command as unanswered.
- Locations aren't queued while the phone is offline; lost mode resumes
  reporting once a network is back.
- So far the app has been tested by unit tests, Android Lint, and its API
  client against the real server. It hasn't yet been tried on a physical
  phone; test Locate, Alarm, Lock and lost mode there before relying on it,
  and **test Wipe only on a phone you're prepared to erase**.

## Laptop agent

`laptop-agent/` is a small Node.js program (Node 22 or newer, **no
dependencies**) that runs in the background on your Mac, Windows or Linux
laptop, as your own user: it never needs administrator rights.

**Set it up** (on the laptop, in a copy of this project)

1. In the dashboard, enroll a device with platform macOS, Windows or Linux.
   The dialog shows the exact command, for example:

   ```bash
   node laptop-agent/bin/dg-agent.js enroll --server https://guardian.example.com
   ```

   It asks for the token with the input hidden, instead of taking it as an
   argument, so the token doesn't end up in your shell history. It checks
   the token with the server, and refuses a token enrolled for another
   platform. For a server on your own network over plain `http://` (like
   `http://localhost:3000` while you develop), add `--allow-http`.

2. Start it at every login:

   ```bash
   node laptop-agent/bin/dg-agent.js install-service
   ```

   This creates a **LaunchAgent** on macOS, a **systemd user service** on
   Linux, or a **Task Scheduler task** ("at log on") on Windows. `--print`
   shows what it would create, without changing anything.

Other commands: `status`, `check` (one check-in now), `run` (in the
terminal, Ctrl+C stops), `uninstall-service`, `unenroll --yes`.

**What each command does on a laptop**

| Command | macOS | Windows | Linux |
|---------|-------|---------|-------|
| `LOCATE` | Not available: macOS doesn't give location to background command-line programs | Windows location service ("Let desktop apps access your location") | GeoClue (`geoclue-2` package) |
| `ALARM` | Full volume, unmuted; your volume is restored afterwards | Volume up, plays the Windows alarm sound | Full volume via `pactl`, plays a freedesktop sound |
| `LOCK` | Puts the display to sleep (locks if "Require password … Immediately" is set) | Locks the session | Tries `loginctl`, `xdg-screensaver` and others |
| `LOST_MODE_ON` | Shows the message as a notification, repeats it at the interval, reports location where available | same | same |
| `WIPE` | Refused, with advice: turn on **FileVault / BitLocker / LUKS** | same | same |

`LOCATE` also reports the battery level and, where the system allows it, the
Wi-Fi name. Even without location, **lost mode records the IP address** of
each check-in, shown in the device's activity log.

**How it works**

- Checks in **every minute** (more often in lost mode if its interval is
  shorter), with a full check every 15 minutes. In between it **long-polls**
  the server, so a command you send arrives within a second or two (see
  "Instant commands on laptops" below). After errors it waits longer each
  time (1, 2, 4, 8 … up to 15 minutes).
- It uses the same check-in design as the Android agent: reports are saved
  before sending, the alarm doesn't ring twice for a re-sent command, and the
  server decides lost mode.
- When the device is revoked in the dashboard, it shows a notification and
  stops for good. The login service doesn't restart a clean exit.
- It works only while you're logged in (also with the screen locked). That
  covers a laptop stolen while asleep or locked, not one that has been
  switched off and wiped.

**Security decisions**

- The token is kept in the **system's secret storage**: the macOS Keychain,
  Windows DPAPI (encrypted for your Windows account), or the Linux desktop
  keyring. Where none is available, it goes in a file only your user can
  read, and the agent warns you. Settings live in `agent.json` (permissions
  `600`).
- `https://` is required unless you pass `--allow-http`, and the agent never
  follows redirects.
- System commands get their arguments as a list, never through a shell, and
  messages reach PowerShell and AppleScript as variables or arguments, never
  pasted into the script. So a lost-mode message can't run commands.
- No wipe: erasing a computer needs administrator rights the agent
  deliberately doesn't have. Disk encryption protects a stolen laptop's data
  better than a remote wipe that may never arrive.

**Tests**

```bash
npm run agent:test     # the agent's own unit tests (node:test)
npm test               # includes tests/laptop-agent.test.js: the agent's real
                       # check-in code against the real API and database
```

The macOS and Windows commands haven't been run on those systems yet (the
development machine is Linux). Try `node laptop-agent/bin/dg-agent.js check`
with a Lock and an Alarm queued to check them on your own laptop.

## Faster commands, alerts and lost-mode schedule (Phase 5)

### Instant commands on laptops (long polling)

Between check-ins, the laptop agent calls `GET /api/agent/wait`. The server
keeps that request open for up to 50 seconds and answers the moment you queue
a command, so a laptop gets a command within a second or two instead of up to
a minute later. This is called **long polling**: it gives most of the speed of
a permanent connection (like a WebSocket) using plain HTTP requests, which
work through every proxy and firewall, and the agent code barely changes.

50 seconds stays under the 60-second idle limit of most reverse proxies (Nginx,
Caddy, cloud load balancers).

A laptop's open request is held by whichever server process it reached. With
several processes and `REDIS_URL` set, the process that queues a command also
**publishes** the device ID on the Redis channel `dg:wake`; every process is
**subscribed** to it and answers its own waiting laptop for that device
(publish/subscribe: the sender doesn't need to know who's listening). In
testing, a laptop waiting on one process heard about a command queued through
another in about 15 ms. Each process ignores its own messages, since it already
woke its own laptops directly. Android pushes are sent only by the process that
queued the command, so a phone gets one push, not one per process. If Redis is
down, laptops on other processes get the command at their next check-in
(within a minute), and listening resumes by itself when Redis is back. Against an older server without
`/wait`, the agent falls back to checking in every minute.

### Instant commands on Android (optional push)

Android doesn't let an app keep a connection open in the background, so phones
check in every 15 minutes. To make them faster, the server can send a **push
message** through Firebase Cloud Messaging (FCM), Google's push service, which
Android keeps connected for every app. The push contains only "check in now";
the phone then fetches the command from *your* server as usual. Google never
sees your commands, and a forged push can only make the phone ask your server.

It's optional: without it, everything works, just slower. To turn it on:

1. Create a project in the [Firebase console](https://console.firebase.google.com)
   (Analytics isn't needed).
2. Add an **Android app** to it with package name `com.deviceguardian.agent`.
   Skip the `google-services.json` download: the app gets its settings from
   your server instead, so one APK works with any server.
3. In **Project settings → General → Your apps**, note the **App ID**
   (`1:…:android:…`) and the **Web API key**; in **Project settings → Cloud
   Messaging**, the **Sender ID**.
4. In **Project settings → Service accounts**, click **Generate new private
   key**. Save the JSON file as `secrets/fcm-service-account.json` (the
   `secrets/` folder is git-ignored). **This key is a secret**: it lets anyone
   send pushes as your project.
5. In `.env`:
   ```
   FCM_SERVICE_ACCOUNT_FILE=./secrets/fcm-service-account.json
   FIREBASE_APP_ID=1:1234567890:android:abc123def456
   FIREBASE_API_KEY=AIza...
   FIREBASE_SENDER_ID=1234567890
   ```
   With Docker, the `secrets/` folder is mounted read-only into the container:
   use `FCM_SERVICE_ACCOUNT_FILE=/run/secrets/dg/fcm-service-account.json`.
6. Restart the server; it prints `Android push (FCM) is on`. Each phone picks
   up the settings at its next full check (within 15 minutes, or tap **Check
   now**), and its screen then says "Instant commands are on".

How the server talks to Google without a Google SDK (`src/services/pushService.js`):
it signs a short token (a JWT) with the service account's private key, swaps it
at `oauth2.googleapis.com` for an access token valid for an hour, and posts the
message to the FCM v1 API. Messages are high priority (they wake the phone from
Doze), collapse into one if several are waiting, and expire after 15 minutes,
when the regular check-in has happened anyway. Tokens of uninstalled apps are
forgotten automatically, and revoking a device deletes its token.

### Alerts to you (ntfy or a webhook)

On the dashboard's **Account** page, choose where alerts go:

- **ntfy**: free push notifications. Install the ntfy app
  ([ntfy.sh](https://ntfy.sh)), click **Make a random topic** in the dashboard,
  save, and subscribe to the same topic in the app. A topic works like a
  password: anyone who knows its name can read it, so the dashboard insists on
  a long one. You can also run your own ntfy server.
- **Webhook**: any HTTPS address that takes JSON. The body has `event`,
  `title`, `message`, `priority`, `device` and `at`, plus `text` and `content`
  so Slack and Discord webhooks show it as-is.

You get an alert when:

| Event | Priority | Repeats at most |
|-------|----------|-----------------|
| A device in lost mode comes online from a new IP address | urgent | once per new address |
| A device in lost mode sends its location | high | every 30 min per device |
| A command fails (e.g. wipe) | high | each time |
| A device is added or removed | normal | each time |
| A wrong password for your account | normal | every 15 min |
| A wrong 2FA code (someone knows your password) | urgent | every 15 min |
| Someone tries to sign up with your email | normal | every hour |
| Password changed, 2FA turned off, recovery code used | high/urgent | each time |

With `REDIS_URL` set, the "repeats at most" limits are shared by every server
process: each alert first runs `SET dg:alert:<user>:<event>:<device> 1 NX PX
<window>`, which only succeeds if the key doesn't exist yet and deletes the
key when the window ends, so exactly one process sends. Without Redis (or
during a Redis outage) each process keeps its own list, which at worst means
one extra copy per process, never a lost alert.

Alerts never contain coordinates, codes or tokens: they say what happened and
send you to the dashboard. If alerts are moved or turned off, the **old**
destination gets a final message, so someone who got into your account can't
silence them unnoticed.

The address is stored encrypted (AES-256-GCM, like 2FA secrets). And because
this server sends requests to an address a user typed in, it guards against
**SSRF** (server-side request forgery: tricking a server into calling its own
private network, such as `localhost` or a cloud metadata service): HTTPS on
port 443 only, every resolved IP address must be public (checked at connect
time, so DNS can't switch it afterwards; IPv4-in-IPv6 spellings included), no
redirects, an 8-second timeout, and the test button is rate limited
(`src/utils/safeHttp.js`).

### Smarter lost-mode schedule

The interval you choose for lost mode is a starting point. Both agents adapt it
(`laptop-agent/src/cadence.js`, `android/.../Cadence.kt`):

- **moving** (more than 200 m, or more than the fix's accuracy, since the last
  report): twice as often, never more than once a minute;
- **staying put**: the interval, then 2×, then 4×;
- **battery at or below 20%**: half as often; **at or below 10%**: a quarter;
- never more than 4× the interval.

Each report includes the battery level, shown in the dashboard's location card,
so you can tell how long a device is likely to keep reporting.

## Deployment (Docker)

`docker-compose.yml` runs four containers:

| Service   | What it does |
|-----------|--------------|
| `db`      | PostgreSQL 16, data in the `pgdata` volume, not exposed outside Docker |
| `redis`   | Redis 7 for rate limits, alert throttling and long-poll wake-ups; keeps nothing on disk, not exposed outside Docker |
| `migrate` | Runs `prisma migrate deploy` once (applies pending migrations, never resets), then exits |
| `api`     | The server, started only after `migrate` succeeds and `redis` is healthy; runs as a non-root user with a health check |

```bash
cp .env.example .env        # fill in every value, including POSTGRES_PASSWORD
docker compose up -d --build
curl http://127.0.0.1:3000/health
# {"status":"ok","database":"ok","redis":"ok"}
docker compose logs api     # "Rate limits, alert throttling and wake-ups are shared through Redis"
```

**Redis in this setup**

- Compose sets `REDIS_URL=redis://redis:6379` for the `api` container, which
  overrides any `REDIS_URL` in `.env`. You don't need to configure anything.
- Redis has no password here because only the other containers can reach it
  (there is no `ports:` entry). If you use a Redis outside Docker instead, put
  its password in the URL and prefer TLS:
  `rediss://:password@host:6380`.
- Nothing is saved to disk on purpose: the data is short-lived (rate-limit
  counts, "alert already sent" markers, wake-up messages). Restarting the
  `redis` container just resets the rate limits and alert throttling early;
  no accounts, devices or commands live there.
- If Redis stops while the API runs, the API keeps serving requests: rate limits
  are skipped and alert throttling falls back to memory until Redis is back,
  then everything resumes by itself. Meanwhile `/health` answers `503` with
  `"redis": "unreachable"`, so `docker compose ps` shows the `api` container as
  **unhealthy**. That's your cue to check `docker compose logs redis`.
- If Redis can't be reached when the API **starts**, the API exits with
  `Can't connect to Redis (REDIS_URL)` and Docker restarts it until Redis is up.
- To run without Redis (one API container is fine that way), delete the
  `redis` service, plus the `REDIS_URL` line and the `redis:` entry under
  `depends_on` in the `api` service. Everything then stays in the API's memory.
- Redis is what makes **several API containers** safe: they share the same
  limits, send each alert once, and wake each other's waiting laptops. To run
  more than one, put a load balancer in front of them (the single
  `127.0.0.1:3000` port mapping fits only one container).

The API listens on `127.0.0.1:3000` only. Expose it through a reverse proxy
that terminates HTTPS (e.g. Caddy or Nginx) and set `TRUST_PROXY=1`. Never
serve the API over plain HTTP on the internet: tokens and passwords travel in
every request.

The image builds the dashboard in the build stage and copies only the finished
`dashboard/dist/` into the runtime image, so the dashboard is at
`http://127.0.0.1:3000/` with no extra container.

The production image installs with `npm ci --omit=dev --omit=optional`, which
leaves the Prisma CLI out (the server only needs the generated client), so the
image is ~460 MB instead of ~840 MB.

## Roadmap

- **Phase 1:** backend, auth, 2FA, device enrollment, command queue *(done)*
- **Phase 2:** web dashboard *(done)*
- **Phase 3:** Android agent *(done)*
- **Phase 4:** laptop agent (Windows/macOS/Linux) *(done)*
- **Phase 5:** instant commands (long polling, optional FCM push), alerts, adaptive lost-mode schedule *(done)*

## Known notes

- With `REDIS_URL` set, everything several server processes need to agree on
  goes through Redis: rate limits, alert throttling and long-poll wake-ups.
  Without it, a single process works the same with everything in memory.

- FCM push was tested against a stand-in for Google's API, not real Firebase:
  that needs your own Firebase project (see "Instant commands on Android").

- The Prisma 7 client is generated as TypeScript. Node 22 runs it directly via
  built-in type stripping, so no build step is needed.

- `npm audit` flags a high-severity ReDoS in `effect`, a dependency of the
  **Prisma CLI's** config loader (dev-time only; not present in the production
  Docker image). The
  suggested fix downgrades Prisma to v6, so it's tracked rather than forced.
