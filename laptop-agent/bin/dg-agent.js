#!/usr/bin/env node
// Device Guardian laptop agent. Run `node bin/dg-agent.js help` for the commands.
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { AgentApi, ApiError } from "../src/api.js";
import { runAgent } from "../src/agent.js";
import { agentHome, ensureAgentHome } from "../src/paths.js";
import { currentPlatformModule } from "../src/platform/index.js";
import { currentPlatform, isDeviceToken, normalizeServer } from "../src/rules.js";
import { createExecutor } from "../src/executor.js";
import { checkIn } from "../src/runner.js";
import { saveToken, secretStore } from "../src/secrets.js";
import { installService, uninstallService } from "../src/service.js";
import { State } from "../src/state.js";

const SCRIPT = fileURLToPath(import.meta.url);

const HELP = `Device Guardian laptop agent

Usage: node bin/dg-agent.js <command> [options]

  enroll --server <url> [--allow-http]   Connect this computer to your account.
                                         Asks for the device token from the dashboard.
                                         (--token-stdin reads it from a pipe instead.)
  install-service [--print]              Start the agent automatically when you log in.
  status                                 Show enrollment, last check-in and lost mode.
  check                                  Check in once now and show what happened.
  run                                    Run the agent in this terminal (Ctrl+C stops it).
  uninstall-service                      Stop starting the agent at login.
  unenroll --yes                         Remove the service, the token and all settings.
`;

const log = (msg) => console.log(`${new Date().toISOString()} ${msg}`);

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

// Reads the token without showing it on screen, and without it ending up in
// your shell history (which a command-line argument would).
async function readToken(fromStdin) {
  const { stdin, stdout } = process;
  if (fromStdin || !stdin.isTTY) {
    let data = "";
    for await (const chunk of stdin) data += chunk;
    return data.trim();
  }
  stdout.write("Device token (dg_…, input hidden): ");
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  return new Promise((resolve) => {
    let value = "";
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\u0003") process.exit(130); // Ctrl+C
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.off("data", onData);
          stdin.pause();
          stdout.write("\n");
          return resolve(value.trim());
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
    stdin.resume();
  });
}

async function loadToken(state) {
  const token = await secretStore(state.secretStore, agentHome()).get();
  if (!token) fail(`The device token couldn't be read from the ${secretStore(state.secretStore, agentHome()).label}. Enroll again.`);
  return token;
}

function requireEnrolled(state) {
  if (state.revoked) fail(`${state.deviceName ?? "This computer"} was revoked in the dashboard. Run "unenroll --yes", then enroll again with a new token.`);
  if (!state.enrolled) fail('Not enrolled yet. Run "enroll --server <url>" first.');
}

const commands = {
  async enroll(values) {
    const home = ensureAgentHome();
    const state = new State(home);
    if (state.enrolled) fail(`Already enrolled as ${state.deviceName}. Run "unenroll --yes" first.`);
    if (!values.server) fail("Give the server address: --server https://your-server");
    let server;
    try {
      server = normalizeServer(values.server, { allowHttp: values["allow-http"] });
    } catch (err) {
      fail(err.message);
    }
    const token = await readToken(values["token-stdin"]);
    if (!isDeviceToken(token)) fail("That isn't a device token (it starts with dg_ and is 46 characters long).");

    // Ask the server who this token belongs to before saving anything.
    let status;
    try {
      status = await new AgentApi(server, token).status();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) fail("The server didn't accept this token. It may be mistyped, or the device was revoked.");
      fail(err.message);
    }
    const here = currentPlatform();
    if (status.platform !== here) {
      fail(`This token belongs to "${status.deviceName}", enrolled as ${status.platform}, but this computer runs ${here}. Enroll a ${here} device in the dashboard.`);
    }

    const { store, warning } = await saveToken(token, home);
    state.enroll({ server, deviceId: status.deviceId, deviceName: status.deviceName, platform: status.platform, secretStore: store.kind });
    if (warning) console.warn(`Warning: ${warning}`);
    console.log(`Enrolled as "${status.deviceName}". The token is stored in the ${store.label}.`);
    console.log('Next: run "node bin/dg-agent.js install-service" to start the agent at login.');
  },

  async "install-service"(values) {
    const state = new State(ensureAgentHome());
    if (!values.print) requireEnrolled(state);
    const p = await installService({ script: SCRIPT, home: agentHome(), print: values.print });
    if (values.print) {
      console.log(`Would write ${p.file}:\n\n${p.content}`);
      if (p.register) console.log(`and register it with:\n${p.register}`);
      return;
    }
    console.log(`Installed (${p.file}). The agent is running and will start whenever you log in.`);
  },

  async "uninstall-service"() {
    await uninstallService({ home: agentHome() });
    console.log("The agent will no longer start at login.");
  },

  async status() {
    const state = new State(agentHome());
    if (state.revoked) return console.log(`${state.deviceName ?? "This computer"} was revoked in the dashboard. The agent has stopped.`);
    if (!state.enrolled) return console.log("Not enrolled.");
    const d = state.data;
    console.log(`Device:       ${d.deviceName} (${d.platform})`);
    console.log(`Server:       ${d.server}`);
    console.log(`Token stored: ${secretStore(d.secretStore, agentHome()).label}`);
    console.log(`Last check-in: ${d.lastContactAt ?? "never"}`);
    console.log(`Lost mode:    ${state.lostMode ? `on (every ${state.lostSettings.intervalSeconds} s)` : "off"}`);
    if (d.lastError) console.log(`Last error:   ${d.lastError.message} (${d.lastError.at})`);
  },

  async check() {
    const state = new State(ensureAgentHome());
    requireEnrolled(state);
    const platform = currentPlatformModule();
    const api = new AgentApi(state.server, await loadToken(state));
    const executor = createExecutor({ platform, state });
    try {
      const afterReports = await checkIn({ api, state, executor, platform, fullCheck: true, log });
      for (const work of afterReports) await work();
      log("check-in done");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        state.markRevoked();
        fail("The server refused this device's token: it was revoked in the dashboard.");
      }
      state.recordError(err.message);
      fail(err.message);
    }
  },

  async run() {
    const state = new State(ensureAgentHome());
    if (state.revoked || !state.enrolled) {
      // Exit cleanly: the login service won't restart a clean exit.
      console.log(state.revoked ? "This computer was revoked in the dashboard; not starting." : "Not enrolled; not starting.");
      return;
    }
    const controller = new AbortController();
    for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => controller.abort());
    log(`Device Guardian agent started for "${state.deviceName}" → ${state.server}`);
    const result = await runAgent({ state, token: await loadToken(state), platform: currentPlatformModule(), signal: controller.signal, log });
    log(`agent ${result}`);
  },

  async unenroll(values) {
    if (!values.yes) fail("This removes the agent's settings and token. Run again with --yes to confirm.");
    const home = agentHome();
    const state = new State(home);
    await uninstallService({ home });
    if (state.secretStore) await secretStore(state.secretStore, home).remove();
    state.clear();
    console.log("Unenrolled. Also revoke the device in the dashboard so its token can't be used again.");
  },

  help() {
    console.log(HELP);
  },
};

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    server: { type: "string" },
    "allow-http": { type: "boolean", default: false },
    "token-stdin": { type: "boolean", default: false },
    print: { type: "boolean", default: false },
    yes: { type: "boolean", default: false },
  },
});
const command = commands[positionals[0] ?? "help"];
if (!command) fail(`Unknown command "${positionals[0]}".\n\n${HELP}`);
await command(values);
