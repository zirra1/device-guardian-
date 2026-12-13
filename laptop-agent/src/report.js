// Reports sent to POST /api/agent/commands/:id/result.

export const ok = (result = {}, location) => ({ status: "SUCCEEDED", result, ...(location && { location }) });

// `error` is a stable code the dashboard can show; `message` is for people.
export const failed = (error, message, extra = {}) => ({
  status: "FAILED",
  result: { error, ...(message && { message: String(message).slice(0, 500) }), ...extra },
});

// Thrown by platform code when a feature isn't available on this computer.
export class Unavailable extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// A location fix in the server's format.
export function fix({ latitude, longitude, accuracyMeters, capturedAt = new Date() }) {
  return {
    latitude,
    longitude,
    ...(Number.isFinite(accuracyMeters) && { accuracyMeters: Math.min(Math.max(accuracyMeters, 0), 100_000) }),
    capturedAt: new Date(capturedAt).toISOString(),
  };
}
