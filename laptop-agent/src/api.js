// Client for the server's agent API. Every request carries the device token.

export class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// The server couldn't be reached at all (offline, wrong address, timeout).
export class NetworkError extends Error {}

export class AgentApi {
  constructor(baseUrl, token, { fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
    this.baseUrl = baseUrl;
    this.token = token;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async status() {
    const { device, lostModeSettings } = await this.request("GET", "/api/agent/me");
    return {
      deviceId: device.id,
      deviceName: device.name,
      platform: device.platform,
      lostMode: device.lostMode,
      lostModeSettings: lostModeSettings ?? null,
    };
  }

  // The server marks the commands DELIVERED as it hands them out.
  async fetchCommands() {
    return (await this.request("GET", "/api/agent/commands")).commands;
  }

  postResult(commandId, report) {
    return this.request("POST", `/api/agent/commands/${encodeURIComponent(commandId)}/result`, report);
  }

  // Periodic location in lost mode; the server answers 409 if lost mode is off.
  postLocation(location) {
    return this.request("POST", "/api/agent/location", location);
  }

  // Long polling: the server holds this request open for up to `seconds`
  // and answers { wake: true } the moment a command is queued for this
  // device. `signal` lets the agent stop waiting when it shuts down.
  async waitForWake(seconds, signal) {
    const timeout = AbortSignal.timeout((seconds + 15) * 1000);
    const { wake } = await this.request("GET", `/api/agent/wait?timeout=${seconds}`, undefined, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return wake === true;
  }

  async request(method, path, body, { signal = AbortSignal.timeout(this.timeoutMs) } = {}) {
    let res;
    try {
      res = await this.fetch(this.baseUrl + path, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: "application/json",
          ...(body && { "Content-Type": "application/json" }),
        },
        body: body && JSON.stringify(body),
        // Never follow a redirect: it could carry the token to another server.
        redirect: "manual",
        signal,
      });
    } catch (err) {
      throw new NetworkError(`Can't reach ${this.baseUrl} (${err.cause?.code ?? err.name ?? err.message})`);
    }

    if (res.status >= 300 && res.status < 400) {
      throw new ApiError(res.status, "The server redirected to another address. Check the server address.");
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // not JSON: handled below
    }
    if (!res.ok) throw new ApiError(res.status, data?.error?.message ?? `Server answered ${res.status}`, data?.error?.code);
    return data;
  }
}
