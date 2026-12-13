import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useAuth } from "../auth.jsx";
import { usePolling } from "../hooks.js";
import { COMMAND_LABELS, EVENT_LABELS, PLATFORM_LABELS, eventDetail, formatDateTime, isOnline, mapLink, timeAgo, isLaptop } from "../format.js";
import {
  Alert,
  Badge,
  Dialog,
  ErrorBox,
  Field,
  SecondFactorField,
  SelectField,
  Spinner,
  StatusBadge,
  emptySecondFactor,
  secondFactorBody,
} from "../components/ui.jsx";

const ACTIVE = new Set(["PENDING", "DELIVERED"]);

export default function DeviceDetail() {
  const { deviceId } = useParams();
  const { api } = useAuth();
  const [fast, setFast] = useState(false);

  // One poll loads everything on the page. It runs every 5 s while a command
  // is in flight (so results appear quickly), otherwise every 30 s.
  const { data, error, loading, reload } = usePolling(async () => {
    const base = `/api/devices/${deviceId}`;
    const [{ device }, { commands }, { events }] = await Promise.all([
      api(base),
      api(`${base}/commands?limit=20`),
      api(`${base}/events?limit=50`),
    ]);
    setFast(commands.some((c) => ACTIVE.has(c.status)));
    return { device, commands, events };
  }, fast ? 5_000 : 30_000);

  if (loading) return <Spinner />;
  if (!data) {
    return (
      <>
        <ErrorBox error={error} />
        <Link to="/">← Back to devices</Link>
      </>
    );
  }

  const { device, commands, events } = data;
  const lastLocation = events.find((e) => e.type === "LOCATION_REPORTED");
  const revoked = Boolean(device.revokedAt);

  return (
    <>
      <Link to="/" className="muted">
        ← All devices
      </Link>
      <div className="page-header">
        <h1>
          {device.name} {device.lostMode && <Badge tone="danger">Lost mode</Badge>}
        </h1>
        <span>
          <span className={`dot ${isOnline(device.lastSeenAt, device.platform) ? "dot-online" : ""}`} />
          {PLATFORM_LABELS[device.platform]} ·{" "}
          {isOnline(device.lastSeenAt, device.platform) ? "Online" : device.lastSeenAt ? `last seen ${timeAgo(device.lastSeenAt)}` : "never connected"}
        </span>
      </div>
      <ErrorBox error={error} />
      {revoked && <Alert type="warning">This device was revoked on {formatDateTime(device.revokedAt)}. Its token no longer works.</Alert>}

      <div className="two-col">
        <section className="card">
          <h2>Last known location</h2>
          {lastLocation ? (
            <>
              <p className="location">
                {lastLocation.data.latitude.toFixed(5)}, {lastLocation.data.longitude.toFixed(5)}
                {lastLocation.data.accuracyMeters !== undefined && <span className="muted"> ±{Math.round(lastLocation.data.accuracyMeters)} m</span>}
              </p>
              <p className="muted">
                Reported {timeAgo(lastLocation.createdAt)}
                {lastLocation.data.batteryPercent !== undefined && <> · battery {lastLocation.data.batteryPercent}%</>}
              </p>
              <a href={mapLink(lastLocation.data)} target="_blank" rel="noopener noreferrer">
                Open in OpenStreetMap ↗
              </a>
            </>
          ) : (
            <p className="muted">No location yet. Use “Locate” to ask the device for one.</p>
          )}
        </section>

        {!revoked && <Actions device={device} onSent={reload} />}
      </div>

      <section className="card">
        <h2>Recent commands</h2>
        <CommandTable deviceId={device.id} commands={commands} onChange={reload} />
      </section>

      <section className="card">
        <h2>Device activity</h2>
        <EventList events={events} />
      </section>

      {!revoked && <DangerZone device={device} onChange={reload} />}
    </>
  );
}

function Actions({ device, onSent }) {
  const { api } = useAuth();
  const [dialog, setDialog] = useState(null); // "ALARM" | "LOCK" | "LOST_MODE_ON"
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(null);

  async function send(type, payload) {
    setError(null);
    try {
      await api(`/api/devices/${device.id}/commands`, { method: "POST", body: { type, ...(payload && { payload }) } });
      setSent(`${COMMAND_LABELS[type]} sent. It runs the next time ${device.name} checks in.`);
      setDialog(null);
      onSent();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <section className="card">
      <h2>Actions</h2>
      <ErrorBox error={error} />
      {sent && (
        <Alert type="success" onClose={() => setSent(null)}>
          {sent}
        </Alert>
      )}
      <div className="actions">
        <button onClick={() => send("LOCATE")}>Locate</button>
        <button className="button-secondary" onClick={() => setDialog("ALARM")}>
          Sound alarm
        </button>
        <button className="button-secondary" onClick={() => setDialog("LOCK")}>
          Lock
        </button>
        {device.lostMode ? (
          <button className="button-secondary" onClick={() => send("LOST_MODE_OFF")}>
            Turn off lost mode
          </button>
        ) : (
          <button className="button-warning" onClick={() => setDialog("LOST_MODE_ON")}>
            Lost mode…
          </button>
        )}
      </div>

      {dialog === "ALARM" && <AlarmDialog onClose={() => setDialog(null)} onSend={(p) => send("ALARM", p)} />}
      {dialog === "LOCK" && (
        <MessageDialog title="Lock device" button="Lock" onClose={() => setDialog(null)} onSend={(p) => send("LOCK", p)} />
      )}
      {dialog === "LOST_MODE_ON" && (
        <MessageDialog
          title="Turn on lost mode"
          button="Turn on lost mode"
          withInterval
          intro="Lost mode locks the device, shows your message, and makes it report its location regularly until you turn it off."
          onClose={() => setDialog(null)}
          onSend={(p) => send("LOST_MODE_ON", p)}
        />
      )}
    </section>
  );
}

function AlarmDialog({ onClose, onSend }) {
  const [seconds, setSeconds] = useState("60");
  return (
    <Dialog title="Sound alarm" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSend({ durationSeconds: Number(seconds) });
        }}
      >
        <SelectField
          label="Ring for"
          value={seconds}
          onChange={(e) => setSeconds(e.target.value)}
          options={[
            ["30", "30 seconds"],
            ["60", "1 minute"],
            ["120", "2 minutes"],
            ["300", "5 minutes"],
          ]}
        />
        <button type="submit">Sound alarm</button>
      </form>
    </Dialog>
  );
}

// Shared by Lock and Lost mode: an optional on-screen message and contact number.
function MessageDialog({ title, button, intro, withInterval, onClose, onSend }) {
  const [message, setMessage] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [interval, setInterval_] = useState("300");
  function submit(e) {
    e.preventDefault();
    onSend({
      ...(message.trim() && { message: message.trim() }),
      ...(contactPhone.trim() && { contactPhone: contactPhone.trim() }),
      ...(withInterval && { locationIntervalSeconds: Number(interval) }),
    });
  }
  return (
    <Dialog title={title} onClose={onClose}>
      {intro && <p className="muted">{intro}</p>}
      <form onSubmit={submit}>
        <Field label="Message on the screen (optional)" maxLength={200} placeholder="This phone is lost. Please call me." value={message} onChange={(e) => setMessage(e.target.value)} />
        <Field label="Contact phone (optional)" maxLength={30} type="tel" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
        {withInterval && (
          <SelectField
            label="Report location every"
            value={interval}
            onChange={(e) => setInterval_(e.target.value)}
            options={[
              ["60", "1 minute (uses more battery)"],
              ["300", "5 minutes"],
              ["900", "15 minutes"],
              ["3600", "1 hour"],
            ]}
          />
        )}
        {withInterval && (
          <p className="muted small">
            The device adapts this: twice as often while it's moving, up to 4 times less often while it stays put or its
            battery is low, so it keeps reporting for longer.
          </p>
        )}
        <button type="submit">{button}</button>
      </form>
    </Dialog>
  );
}

function CommandTable({ deviceId, commands, onChange }) {
  const { api } = useAuth();
  const [error, setError] = useState(null);
  if (commands.length === 0) return <p className="muted">No commands sent yet.</p>;

  async function cancel(id) {
    setError(null);
    try {
      await api(`/api/devices/${deviceId}/commands/${id}/cancel`, { method: "POST" });
      onChange();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <>
      <ErrorBox error={error} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Command</th>
              <th>Status</th>
              <th>Sent</th>
              <th>Details</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {commands.map((c) => (
              <tr key={c.id}>
                <td>{COMMAND_LABELS[c.type]}</td>
                <td>
                  <StatusBadge status={c.status} />
                </td>
                <td title={formatDateTime(c.createdAt)}>{timeAgo(c.createdAt)}</td>
                <td className="muted">{commandDetail(c)}</td>
                <td>
                  {c.status === "PENDING" && (
                    <button className="link-button" onClick={() => cancel(c.id)}>
                      Cancel
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function commandDetail(c) {
  if (c.status === "PENDING") return `waiting for the device · expires ${formatDateTime(c.expiresAt)}`;
  if (c.status === "DELIVERED") return c.deliveryAttempts > 1 ? `re-sent (attempt ${c.deliveryAttempts})` : "device is working on it";
  if (c.status === "FAILED") return c.result?.message ?? c.result?.error ?? "failed";
  if (c.status === "SUCCEEDED" && c.result?.location) {
    return `${c.result.location.latitude.toFixed(4)}, ${c.result.location.longitude.toFixed(4)}`;
  }
  return c.completedAt ? `finished ${timeAgo(c.completedAt)}` : "";
}

export function EventList({ events, deviceNames }) {
  if (events.length === 0) return <p className="muted">Nothing yet.</p>;
  return (
    <ul className="events">
      {events.map((e) => (
        <li key={e.id}>
          <span>
            {EVENT_LABELS[e.type] ?? e.type}
            {eventDetail(e) && <span className="muted"> · {eventDetail(e)}</span>}
            {deviceNames && e.deviceId && <span className="muted"> · {deviceNames[e.deviceId] ?? "removed device"}</span>}
          </span>
          <span className="muted" title={formatDateTime(e.createdAt)}>
            {timeAgo(e.createdAt)}
            {e.ip && ` · ${e.ip}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

function DangerZone({ device, onChange }) {
  const [dialog, setDialog] = useState(null); // "WIPE" | "REVOKE"
  const navigate = useNavigate();
  return (
    <section className="card danger-zone">
      <h2>Danger zone</h2>
      {isLaptop(device.platform) ? (
        <div className="danger-row">
          <div>
            <strong>Wipe device</strong>
            <p className="muted">
              Not available for laptops: the laptop agent runs without administrator rights, so it can't erase the computer.
              Turn on full-disk encryption instead (FileVault on Mac, BitLocker on Windows, LUKS on Linux): a stolen laptop's
              data then can't be read without your password.
            </p>
          </div>
        </div>
      ) : (
        <div className="danger-row">
          <div>
            <strong>Wipe device</strong>
            <p className="muted">Erases everything on {device.name}. This can't be undone.</p>
          </div>
          <button className="button-danger" onClick={() => setDialog("WIPE")}>
            Wipe…
          </button>
        </div>
      )}
      <div className="danger-row">
        <div>
          <strong>Revoke device</strong>
          <p className="muted">Disconnects it from your account: its token stops working and unfinished commands are cancelled.</p>
        </div>
        <button className="button-danger-outline" onClick={() => setDialog("REVOKE")}>
          Revoke…
        </button>
      </div>
      {dialog && (
        <ConfirmDialog
          kind={dialog}
          device={device}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            if (dialog === "REVOKE") navigate("/");
            else onChange();
          }}
        />
      )}
    </section>
  );
}

// Both actions need a fresh 2FA code (the server checks it). Wipe also asks the
// user to type the device name, to make a slip of the mouse impossible.
function ConfirmDialog({ kind, device, onClose, onDone }) {
  const { api } = useAuth();
  const [typedName, setTypedName] = useState("");
  const [factor, setFactor] = useState(emptySecondFactor);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const isWipe = kind === "WIPE";
  const nameOk = !isWipe || typedName.trim() === device.name;

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (isWipe) {
        await api(`/api/devices/${device.id}/commands`, { method: "POST", body: { type: "WIPE", ...secondFactorBody(factor) } });
      } else {
        await api(`/api/devices/${device.id}/revoke`, { method: "POST", body: secondFactorBody(factor) });
      }
      onDone();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <Dialog title={isWipe ? `Wipe ${device.name}?` : `Revoke ${device.name}?`} onClose={onClose}>
      <p>
        {isWipe
          ? "The device will erase all its data the next time it checks in. You won't be able to locate it afterwards."
          : "The device will be disconnected from your account. To use it again you'll need to enroll it again."}
      </p>
      <ErrorBox error={error} />
      <form onSubmit={submit}>
        {isWipe && (
          <Field label={`Type “${device.name}” to confirm`} value={typedName} onChange={(e) => setTypedName(e.target.value)} required />
        )}
        <SecondFactorField value={factor} onChange={setFactor} />
        <button type="submit" className="button-danger" disabled={busy || !nameOk}>
          {busy ? "Working…" : isWipe ? "Wipe device" : "Revoke device"}
        </button>
      </form>
    </Dialog>
  );
}
