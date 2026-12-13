import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Link } from "react-router";
import { useAuth } from "../auth.jsx";
import { usePolling } from "../hooks.js";
import { PLATFORM_LABELS, isOnline, timeAgo } from "../format.js";
import { Alert, Badge, CopyButton, Dialog, ErrorBox, Field, SelectField, Spinner } from "../components/ui.jsx";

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
                <span className={`dot ${isOnline(d.lastSeenAt, d.platform) ? "dot-online" : ""}`} />
                {isOnline(d.lastSeenAt, d.platform) ? "Online" : d.lastSeenAt ? `Last seen ${timeAgo(d.lastSeenAt)}` : "Never connected"}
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
  const isAndroid = result.device.platform === "ANDROID";
  return (
    <Dialog title={`${result.device.name} enrolled`} onClose={() => copied && onClose()}>
      <p>
        <strong>Save this device token now. It won't be shown again.</strong> Anyone with it can act as{" "}
        {result.device.name}, so don't share it.
      </p>
      {isAndroid ? <EnrollQr token={result.deviceToken} /> : <LaptopSteps />}
      <code className="token">{result.deviceToken}</code>
      <div className="row">
        <CopyButton text={result.deviceToken} label="Copy token" />
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={copied} onChange={(e) => setCopied(e.target.checked)} />{" "}
        {isAndroid ? "I've scanned or copied the token" : "I've copied the token"}
      </label>
      <button disabled={!copied} onClick={onClose}>
        Done
      </button>
    </Dialog>
  );
}

// On the laptop, inside a copy of this project (git clone, or just the
// laptop-agent folder). The agent asks for the token itself, so it never
// lands in the shell history.
function LaptopSteps() {
  const server = window.location.origin;
  const agent = "node laptop-agent/bin/dg-agent.js";
  const enroll = `${agent} enroll --server ${server}${server.startsWith("http://") ? " --allow-http" : ""}`;
  return (
    <div className="laptop-steps">
      <p className="muted">
        On the laptop (Node.js 22 or newer), open a terminal in your copy of the Device Guardian project and run:
      </p>
      <code className="token command">{enroll}</code>
      <div className="row">
        <CopyButton text={enroll} label="Copy command" />
      </div>
      <p className="muted">
        Paste the token below when it asks. Then <code>{agent} install-service</code> starts the agent whenever you log in.
        If the laptop isn't this computer, replace <code>{new URL(server).host}</code> with an address the laptop can reach.
      </p>
    </div>
  );
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// A QR code holding a deviceguardian://enroll link with the server address and
// the token. Scanning it with the phone's camera opens the Android agent with
// both fields filled in. It is drawn here in the browser: the token is never
// sent anywhere else.
function EnrollQr({ token }) {
  const [server, setServer] = useState(window.location.origin);
  const [qr, setQr] = useState(null);

  let host = "";
  try {
    host = new URL(server).hostname;
  } catch {
    // invalid address: no QR until it's fixed
  }
  const valid = host !== "" && /^https?:\/\//.test(server);

  useEffect(() => {
    if (!valid) return setQr(null);
    const link = `deviceguardian://enroll?server=${encodeURIComponent(server.replace(/\/+$/, ""))}&token=${encodeURIComponent(token)}`;
    let cancelled = false;
    QRCode.toDataURL(link, { width: 240, margin: 1, errorCorrectionLevel: "M" })
      .then((url) => !cancelled && setQr(url))
      .catch(() => !cancelled && setQr(null));
    return () => {
      cancelled = true;
    };
  }, [server, token, valid]);

  return (
    <>
      <p className="muted">Scan this with the phone's camera to open the Device Guardian app with everything filled in.</p>
      <Field
        label="Server address, as the phone will reach it"
        value={server}
        onChange={(e) => setServer(e.target.value.trim())}
        spellCheck={false}
      />
      {LOCAL_HOSTS.has(host) && (
        <Alert type="warning">
          The phone can't reach <code>{host}</code>: that name means "this computer" on every device. Use this
          computer's Wi-Fi address instead, e.g. <code>http://192.168.1.20:3000</code> (on a Mac: System Settings → Wi-Fi →
          Details → IP address). The phone must be on the same Wi-Fi.
        </Alert>
      )}
      {qr && (
        <div className="qr">
          <img src={qr} width={240} height={240} alt="Enrollment QR code" />
        </div>
      )}
    </>
  );
}
