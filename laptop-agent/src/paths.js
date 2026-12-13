import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Where the agent keeps its settings, in your user account's usual place.
// DG_AGENT_HOME overrides it (used by the tests).
export function agentHome(platform = process.platform, env = process.env) {
  if (env.DG_AGENT_HOME) return env.DG_AGENT_HOME;
  if (platform === "darwin") return join(homedir(), "Library", "Application Support", "DeviceGuardian");
  if (platform === "win32") return join(env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "DeviceGuardian");
  return join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "device-guardian");
}

// Created readable by you only (on Windows your profile folder already is).
export function ensureAgentHome() {
  const dir = agentHome();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
