import darwin from "./darwin.js";
import linux from "./linux.js";
import win32 from "./win32.js";

// The commands each operating system uses for lock, alarm, notifications and location.
export function currentPlatformModule(platform = process.platform) {
  const mod = { darwin, win32, linux }[platform];
  if (!mod) throw new Error(`Unsupported operating system: ${platform}`);
  return mod;
}
