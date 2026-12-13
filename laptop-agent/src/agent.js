import { setTimeout as sleep } from "node:timers/promises";
import { AgentApi, ApiError } from "./api.js";
import { createExecutor } from "./executor.js";
import { checkIn } from "./runner.js";

export const POLL_SECONDS = 60;
const FULL_CHECK_MS = 15 * 60 * 1000;
const MAX_BACKOFF_SECONDS = 15 * 60;

// The background loop: a check-in every minute (more often in lost mode if its
// interval is shorter), a full check every 15 minutes, and a growing pause
// after errors (1, 2, 4, 8 … up to 15 minutes) so a server outage doesn't
// mean a request every minute. Returns "revoked" if the server refuses the
// token, or "stopped" when `signal` fires.
export async function runAgent({ state, token, platform, signal, log = console.log, pollSeconds = POLL_SECONDS, api }) {
  api ??= new AgentApi(state.server, token);
  const executor = createExecutor({ platform, state });
  signal?.addEventListener("abort", () => executor.stopAlarm());
  let lastFullCheck = 0;
  let failures = 0;

  while (!signal?.aborted) {
    const fullCheck = Date.now() - lastFullCheck >= FULL_CHECK_MS;
    try {
      const afterReports = await checkIn({ api, state, executor, platform, fullCheck, log });
      if (fullCheck) lastFullCheck = Date.now();
      failures = 0;
      for (const work of afterReports) work().catch((err) => log(`alarm failed: ${err.message}`)); // in the background
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        log("The server refused this device's token: it was revoked in the dashboard. Stopping.");
        state.markRevoked();
        await platform.notify("Device Guardian stopped", "This laptop was removed from your account in the dashboard.").catch(() => {});
        return "revoked";
      }
      failures += 1;
      state.recordError(err.message);
      log(`check-in failed: ${err.message}`);
    }

    const base = state.lostMode ? Math.min(pollSeconds, state.lostSettings.intervalSeconds) : pollSeconds;
    const delay = failures ? Math.min(base * 2 ** Math.min(failures - 1, 4), MAX_BACKOFF_SECONDS) : base;
    await sleep(delay * 1000, undefined, { signal }).catch(() => {});
  }
  return "stopped";
}
