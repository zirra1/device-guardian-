// Input checks for enrollment.

const TOKEN = /^dg_[A-Za-z0-9_-]{43}$/;

export const isDeviceToken = (value) => TOKEN.test(value);

// Cleans up a server address: trims it, drops trailing slashes, and refuses
// anything but a plain http(s) address. Plain http:// is allowed only with
// allowHttp (the --allow-http flag), meant for a server on your own network:
// over the internet the device token must travel encrypted.
export function normalizeServer(input, { allowHttp = false } = {}) {
  const trimmed = String(input ?? "").trim().replace(/\/+$/, "");
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("That isn't a valid address, e.g. https://guardian.example.com");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("The address must start with https://");
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Use just the server address, without a user name, ? or #");
  }
  if (url.protocol === "http:" && !allowHttp) {
    throw new Error("Use https://. For a server on your own network, add --allow-http (the token is then sent unencrypted).");
  }
  return trimmed;
}

// The server's platform names for this computer.
export function currentPlatform(platform = process.platform) {
  return { darwin: "MACOS", win32: "WINDOWS", linux: "LINUX" }[platform] ?? null;
}
