// Display helpers: dates, labels, links.

export function timeAgo(value) {
  if (!value) return "never";
  const seconds = Math.round((Date.now() - new Date(value).getTime()) / 1000);
  if (seconds < 45) return "just now";
  const units = [
    ["year", 31_536_000],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) {
      const n = Math.round(seconds / size);
      return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
    }
  }
  return `${seconds} seconds ago`;
}

export const formatDateTime = (value) =>
  value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";

// A device counts as online if it checked in recently. Laptop agents check in
// every minute; the Android agent every 15 minutes (Android's minimum for
// background work), so phones get a longer window.
export const isOnline = (lastSeenAt, platform) =>
  Boolean(lastSeenAt) && Date.now() - new Date(lastSeenAt).getTime() < (platform === "ANDROID" ? 20 : 3) * 60_000;

export const isLaptop = (platform) => platform !== "ANDROID";

export const PLATFORM_LABELS = { ANDROID: "Android", WINDOWS: "Windows", MACOS: "macOS", LINUX: "Linux" };

export const COMMAND_LABELS = {
  LOCATE: "Locate",
  ALARM: "Sound alarm",
  LOCK: "Lock",
  WIPE: "Wipe",
  LOST_MODE_ON: "Lost mode on",
  LOST_MODE_OFF: "Lost mode off",
};

export const EVENT_LABELS = {
  USER_SIGNED_UP: "Account created",
  SIGNUP_ATTEMPT_EXISTING_EMAIL: "Someone tried to sign up with your email",
  LOGIN_SUCCEEDED: "Logged in",
  LOGIN_FAILED: "Failed login (wrong password)",
  PASSWORD_CHANGED: "Password changed",
  SESSIONS_REVOKED: "Signed out everywhere",
  MFA_ENABLED: "Two-factor authentication turned on",
  MFA_DISABLED: "Two-factor authentication turned off",
  MFA_VERIFY_FAILED: "Wrong two-factor code entered",
  RECOVERY_CODE_USED: "Recovery code used",
  RECOVERY_CODES_REGENERATED: "New recovery codes generated",
  DEVICE_ENROLLED: "Device enrolled",
  DEVICE_REVOKED: "Device revoked",
  COMMAND_QUEUED: "Command sent",
  COMMAND_CANCELLED: "Command cancelled",
  COMMAND_DELIVERED: "Command delivered to device",
  COMMAND_COMPLETED: "Command finished",
  LOCATION_REPORTED: "Location reported",
  LOST_MODE_CHECK_IN: "Checked in while lost",
};

// Events worth drawing attention to in the activity log.
export const WARNING_EVENTS = new Set([
  "SIGNUP_ATTEMPT_EXISTING_EMAIL",
  "LOGIN_FAILED",
  "MFA_VERIFY_FAILED",
  "MFA_DISABLED",
  "RECOVERY_CODE_USED",
]);

// Short description of an event's data, e.g. "LOCATE · SUCCEEDED".
export function eventDetail(event) {
  const d = event.data;
  if (!d) return "";
  if (event.type === "LOCATION_REPORTED") return `${d.latitude.toFixed(5)}, ${d.longitude.toFixed(5)}`;
  if (event.type === "COMMAND_QUEUED") return COMMAND_LABELS[d.type] ?? d.type;
  if (event.type === "COMMAND_COMPLETED") return `${COMMAND_LABELS[d.type] ?? d.type} · ${d.status.toLowerCase()}`;
  if (event.type === "COMMAND_DELIVERED" && d.attempt > 1) return `attempt ${d.attempt}`;
  if (event.type === "LOGIN_SUCCEEDED" && d.method === "recovery_code") return "with a recovery code";
  if (event.type === "DEVICE_ENROLLED") return PLATFORM_LABELS[d.platform] ?? d.platform; // the name is shown separately
  return "";
}

// Link that opens OpenStreetMap only when clicked (nothing is loaded from
// third parties until then).
export const mapLink = ({ latitude, longitude }) =>
  `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=17/${latitude}/${longitude}`;
