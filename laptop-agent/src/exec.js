import { execFile } from "node:child_process";

// Runs a program and resolves with { code, stdout, stderr }. Arguments are
// passed as a list, never through a shell, so text such as a lost-mode
// message can't be interpreted as a command. Rejects with code "ENOENT" if
// the program isn't installed, or with an AbortError if `signal` fires.
export function run(cmd, args = [], { timeout = 30_000, env, input, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      cmd,
      args,
      { timeout, signal, windowsHide: true, maxBuffer: 1 << 20, env: env ? { ...process.env, ...env } : process.env },
      (err, stdout, stderr) => {
        if (err?.code === "ENOENT") return reject(Object.assign(new Error(`${cmd} isn't installed`), { code: "ENOENT" }));
        if (err?.name === "AbortError") return reject(err);
        resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) });
      },
    );
    if (input != null) child.stdin.end(input);
  });
}

// Like run(), but returns null instead of rejecting when the program is missing.
export async function tryRun(cmd, args, options) {
  try {
    return await run(cmd, args, options);
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

// Repeats a short sound until `seconds` have passed or `signal` fires.
export async function loopSound(play, seconds, signal) {
  const until = Date.now() + seconds * 1000;
  while (!signal.aborted && Date.now() < until) {
    try {
      const r = await play();
      if (r && r.code !== 0) break; // the player failed: don't spin
    } catch (err) {
      if (err.name === "AbortError") return;
      throw err;
    }
  }
}
