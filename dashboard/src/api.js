// Thin wrapper around fetch for the Device Guardian API.
// Every error becomes an ApiError with the server's message, so components
// can simply show `error.message`.

export class ApiError extends Error {
  constructor(status, message, { code, details } = {}) {
    super(message);
    this.status = status;
    this.code = code; // e.g. "SESSION_INVALID" (see the backend's ErrorCode)
    this.details = details; // field-level validation problems, if any
  }
}

export async function request(path, { method = "GET", body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection and try again.");
  }

  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, data?.error?.message ?? `Request failed (${res.status})`, {
      code: data?.error?.code,
      details: data?.error?.details,
    });
  }
  return data;
}
