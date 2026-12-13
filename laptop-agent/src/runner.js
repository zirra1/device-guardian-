import { ApiError } from "./api.js";
import { nextLocationDelay } from "./cadence.js";
import { fix } from "./report.js";
import { lostModeText, lostSettings } from "./state.js";

// Safe to run again if the server re-sends them, so no saved report is used.
const REPEATABLE = new Set(["LOCATE", "LOCK", "LOST_MODE_ON", "LOST_MODE_OFF"]);

// One check-in with the server:
//  1. fetch pending commands, run each one, report the result;
//  2. on a full check, follow the server's lost-mode setting (the server is
//     the source of truth, e.g. after a reinstall);
//  3. in lost mode, show the message again and send a location if one is due.
// Returns the work to do after reporting (the alarm), for the caller to run.
export async function checkIn({ api, state, executor, platform, fullCheck = false, log = () => {} }) {
  const afterReports = [];

  for (const command of await api.fetchCommands()) {
    const saved = REPEATABLE.has(command.type) ? null : state.journal().get(command.id);
    let outcome;
    if (saved) {
      outcome = { report: saved }; // re-sent by the server: report again, don't run again
    } else {
      outcome = await executor.execute(command);
      state.saveReport(command.id, outcome.report);
    }
    log(`${command.type} → ${outcome.report.status}${outcome.report.result?.error ? ` (${outcome.report.result.error})` : ""}`);
    try {
      await api.postResult(command.id, outcome.report);
    } catch (err) {
      // 404/409: cancelled, expired or already recorded. 400: the server rejected
      // the report and will re-send the command (up to 3 times).
      if (!(err instanceof ApiError) || ![400, 404, 409].includes(err.status)) throw err;
    }
    if (outcome.afterReport) afterReports.push(outcome.afterReport);
  }

  if (fullCheck) {
    const status = await api.status();
    state.setDeviceName(status.deviceName);
    if (status.lostMode && !state.lostMode) state.setLostMode(lostSettings(status.lostModeSettings));
    if (!status.lostMode && state.lostMode) state.clearLostMode();
  }

  if (state.lostMode && state.locationDue()) {
    state.recordLocationAttempt();
    await platform.notify("This laptop is lost", lostModeText(state.lostSettings)).catch(() => {});
    let location = null;
    try {
      location = fix(await platform.locate());
    } catch (err) {
      log(`lost mode: no location (${err.message})`); // the server still records the IP of each check-in
    }
    const batteryPercent = await platform.batteryPercent().catch(() => null);
    const schedule = nextLocationDelay({
      intervalSeconds: state.lostSettings.intervalSeconds,
      previous: state.lastFix,
      current: location,
      batteryPercent,
      stillCount: state.stillCount,
    });
    if (location) {
      try {
        await api.postLocation({ ...location, ...(Number.isInteger(batteryPercent) && { batteryPercent }) });
        log(`lost mode: location sent; next in ${Math.round(schedule.delaySeconds / 60)} min`);
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 409) throw err;
        state.clearLostMode(); // 409: the server says lost mode is off
      }
    }
    if (state.lostMode) state.setLocationSchedule({ ...schedule, fix: location });
  }

  state.recordContact();
  return afterReports;
}
