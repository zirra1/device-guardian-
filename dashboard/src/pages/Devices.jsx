import { useState } from "react";
import { Link } from "react-router";
import { useAuth } from "../auth.jsx";
import { usePolling } from "../hooks.js";
import { PLATFORM_LABELS, isOnline, timeAgo } from "../format.js";
import { Badge, CopyButton, Dialog, ErrorBox, Field, SelectField, Spinner } from "../components/ui.jsx";

export default function Devices() {
  const { api } = useAuth();
  const { data, error, loading, reload } = usePolling(() => api("/api/devices"), 30_000);
  const [enrolling, setEnrolling] = useState(false);
  const [newDevice, setNewDevice] = useState(null);

  return (
    <>
      <div className="page-header">
        <h1>Your devices</h1>
        <button onClick={() => setEnrolling(true)}>Enroll a device</button>
      </div>
      <ErrorBox error={error} />
      {loading ? (
        <Spinner />
      ) : data.devices.length === 0 ? (
        <div className="card empty">
          <p>No devices yet. Enroll your phone or laptop, then paste its device token into the Device Guardian agent on it.</p>
        </div>
      ) : (
        <div className="device-grid">
          {data.devices.map((d) => (
            <Link key={d.id} to={`/devices/${d.id}`} className="card device-card">
              <div className="device-card-top">
                <strong>{d.name}</strong>
                {d.lostMode && <Badge tone="danger">Lost mode</Badge>}
              </div>
              <span className="muted">{PLATFORM_LABELS[d.platform]}</span>
              <span>
                <span className={`dot ${isOnline(d.lastSeenAt) ? "dot-online" : ""}`} />
                {isOnline(d.lastSeenAt) ? "Online" : d.lastSeenAt ? `Last seen ${timeAgo(d.lastSeenAt)}` : "Never connected"}
              </span>
            </Link>
          ))}
        </div>
      )}

      {enrolling && (
        <EnrollDialog
          onClose={() => setEnrolling(false)}
          onEnrolled={(result) => {
            setEnrolling(false);
            setNewDevice(result);
            reload();
          }}
        />
      )}
      {newDevice && <TokenDialog result={newDevice} onClose={() => setNewDevice(null)} />}
    </>
  );
}

function EnrollDialog({ onClose, onEnrolled }) {
  const { api } = useAuth();
  const [name, setName] = useState("");
  const [platform, setPlatform] = useState("ANDROID");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onEnrolled(await api("/api/devices", { method: "POST", body: { name, platform } }));
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <Dialog title="Enroll a device" onClose={onClose}>
      <p className="muted">Only enroll devices you own. Each device gets its own secret token.</p>
      <ErrorBox error={error} />
      <form onSubmit={submit}>
        <Field label="Name" placeholder="e.g. My Pixel 9" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} required />
        <SelectField
          label="Platform"
          value={platform}
          onChange={(e) => setPlatform(e.target.value)}
          options={Object.entries(PLATFORM_LABELS)}
        />
        <button type="submit" disabled={busy}>
          {busy ? "Enrolling…" : "Enroll"}
        </button>
      </form>
    </Dialog>
  );
}

// The device token exists only in this response: the server keeps just a hash.
function TokenDialog({ result, onClose }) {
  const [copied, setCopied] = useState(false);
  return (
    <Dialog title={`${result.device.name} enrolled`} onClose={() => copied && onClose()}>
      <p>
        <strong>Copy this device token now. It won't be shown again.</strong> Paste it into the Device Guardian agent on{" "}
        {result.device.name}. Anyone with this token can act as the device, so don't share it.
      </p>
      <code className="token">{result.deviceToken}</code>
      <div className="row">
        <CopyButton text={result.deviceToken} label="Copy token" />
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={copied} onChange={(e) => setCopied(e.target.checked)} /> I've copied the token
      </label>
      <button disabled={!copied} onClick={onClose}>
        Done
      </button>
    </Dialog>
  );
}
