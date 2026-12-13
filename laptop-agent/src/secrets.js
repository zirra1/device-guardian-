import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run, tryRun } from "./exec.js";

const SERVICE = "device-guardian-agent";
const ACCOUNT = "device-token";
const LABEL = "Device Guardian agent token";

const ps = (script, env) =>
  run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { env });

// Where the device token is kept, by operating system:
//  * macOS: your login Keychain
//  * Windows: a file encrypted with DPAPI, which only your Windows account can decrypt
//  * Linux: the desktop keyring (Secret Service, via secret-tool)
//  * otherwise: a file only your user can read (agent prints a warning)
export function secretStore(kind, dir) {
  const stores = {
    keychain: {
      label: "macOS Keychain",
      async set(token) {
        const r = await run("security", ["add-generic-password", "-U", "-a", ACCOUNT, "-s", SERVICE, "-l", LABEL, "-w", token]);
        if (r.code !== 0) throw new Error(`Keychain refused the token: ${r.stderr.trim()}`);
      },
      async get() {
        const r = await run("security", ["find-generic-password", "-a", ACCOUNT, "-s", SERVICE, "-w"]);
        return r.code === 0 ? r.stdout.trim() : null;
      },
      async remove() {
        await tryRun("security", ["delete-generic-password", "-a", ACCOUNT, "-s", SERVICE]);
      },
    },

    dpapi: {
      label: "Windows DPAPI (your account only)",
      file: join(dir, "token.dpapi"),
      async set(token) {
        const r = await ps(
          "Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($env:DG_SECRET), $null, 'CurrentUser'))",
          { DG_SECRET: token },
        );
        if (r.code !== 0 || !r.stdout.trim()) throw new Error(`DPAPI failed: ${r.stderr.trim()}`);
        writeFileSync(this.file, r.stdout.trim(), { mode: 0o600 });
      },
      async get() {
        if (!existsSync(this.file)) return null;
        const r = await ps(
          "Add-Type -AssemblyName System.Security; [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($env:DG_BLOB), $null, 'CurrentUser'))",
          { DG_BLOB: readFileSync(this.file, "utf8").trim() },
        );
        return r.code === 0 ? r.stdout.trim() : null;
      },
      async remove() {
        rmSync(this.file, { force: true });
      },
    },

    "secret-tool": {
      label: "desktop keyring (Secret Service)",
      async set(token) {
        const r = await run("secret-tool", ["store", `--label=${LABEL}`, "service", SERVICE, "account", ACCOUNT], { input: token });
        if (r.code !== 0) throw new Error(`Keyring refused the token: ${r.stderr.trim()}`);
      },
      async get() {
        const r = await run("secret-tool", ["lookup", "service", SERVICE, "account", ACCOUNT]);
        return r.code === 0 ? r.stdout.trim() : null;
      },
      async remove() {
        await tryRun("secret-tool", ["clear", "service", SERVICE, "account", ACCOUNT]);
      },
    },

    file: {
      label: "file readable only by you",
      file: join(dir, "token"),
      async set(token) {
        writeFileSync(this.file, token, { mode: 0o600 });
      },
      async get() {
        return existsSync(this.file) ? readFileSync(this.file, "utf8").trim() : null;
      },
      async remove() {
        rmSync(this.file, { force: true });
      },
    },
  };
  const store = stores[kind];
  if (!store) throw new Error(`Unknown token store: ${kind}`);
  return { kind, ...store };
}

// Saves the token in the best store that works here, falling back to a file.
// Returns the store used, and a warning if it had to fall back.
export async function saveToken(token, dir, platform = process.platform) {
  const preferred = { darwin: "keychain", win32: "dpapi", linux: "secret-tool" }[platform];
  if (preferred) {
    const store = secretStore(preferred, dir);
    try {
      await store.set(token);
      if ((await store.get()) === token) return { store };
      throw new Error("the token couldn't be read back");
    } catch (err) {
      const fallback = secretStore("file", dir);
      await fallback.set(token);
      return { store: fallback, warning: `Couldn't use the ${store.label} (${err.message}); the token is in a file only your user can read.` };
    }
  }
  const store = secretStore("file", dir);
  await store.set(token);
  return { store };
}
