import { failed, fix, ok, Unavailable } from "./report.js";
import { lostModeText, lostSettings } from "./state.js";

export const MAX_ALARM_SECONDS = 600;

const WIPE_MESSAGE =
  "The laptop agent can't erase a computer: that needs administrator rights it deliberately doesn't have. " +
  "Turn on full-disk encryption (FileVault on Mac, BitLocker on Windows, LUKS on Linux) so a stolen laptop's data can't be read.";

// Battery and Wi-Fi name, sent along with Locate. Never fails.
async function deviceInfo(platform) {
  const [battery, network] = await Promise.allSettled([platform.batteryPercent(), platform.networkName()]);
  return {
    ...(Number.isFinite(battery.value) && { batteryPercent: battery.value }),
    ...(network.value && { networkName: String(network.value).slice(0, 100) }),
  };
}

// Carries out commands on this computer. execute() never throws: problems
// become FAILED reports with a code and a message for the dashboard.
export function createExecutor({ platform, state }) {
  let alarm = null; // the AbortController of the alarm that is ringing

  const handlers = {
    async LOCATE() {
      const info = await deviceInfo(platform);
      try {
        return { report: ok(info, fix(await platform.locate())) };
      } catch (err) {
        if (!(err instanceof Unavailable)) throw err;
        return { report: failed(err.code, err.message, info) };
      }
    },

    // Reported straight away; the sound then plays in the background.
    async ALARM(payload) {
      const seconds = Math.min(Math.max(Number.parseInt(payload.durationSeconds, 10) || 60, 5), MAX_ALARM_SECONDS);
      await platform.checkAlarm();
      return {
        report: ok({ durationSeconds: seconds }),
        afterReport: async () => {
          alarm?.abort(); // a new alarm replaces one that is still ringing
          const controller = new AbortController();
          alarm = controller;
          try {
            await platform.alarm(seconds, controller.signal);
          } finally {
            if (alarm === controller) alarm = null;
          }
        },
      };
    },

    async LOCK(payload) {
      const settings = lostSettings(payload);
      if (settings.message || settings.contactPhone) {
        await platform.notify("Message from the owner", lostModeText(settings)).catch(() => {});
      }
      await platform.lock();
      return { report: ok() };
    },

    async LOST_MODE_ON(payload) {
      const settings = lostSettings(payload);
      state.setLostMode(settings);
      await platform.notify("This laptop is lost", lostModeText(settings)).catch(() => {});
      return { report: ok({ intervalSeconds: settings.intervalSeconds }) };
    },

    async LOST_MODE_OFF() {
      state.clearLostMode();
      return { report: ok() };
    },

    async WIPE() {
      return { report: failed("wipe_not_supported", WIPE_MESSAGE) };
    },
  };

  return {
    async execute(command) {
      const handler = handlers[command.type];
      if (!handler) return { report: failed("unsupported_command", `This agent version doesn't support ${command.type}`) };
      try {
        return await handler(command.payload ?? {});
      } catch (err) {
        if (err instanceof Unavailable) return { report: failed(err.code, err.message) };
        return { report: failed("agent_error", err.message) };
      }
    },
    stopAlarm() {
      alarm?.abort();
    },
  };
}
