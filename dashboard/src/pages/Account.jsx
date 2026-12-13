import { useState } from "react";
import { usePolling } from "../hooks.js";
import { Link } from "react-router";
import { ApiError } from "../api.js";
import { useAuth } from "../auth.jsx";
import { formatDateTime } from "../format.js";
import {
  Alert,
  ErrorBox,
  Field,
  RecoveryCodes,
  SelectField,
  SecondFactorField,
  emptySecondFactor,
  secondFactorBody,
} from "../components/ui.jsx";

export default function Account() {
  const { user } = useAuth();
  return (
    <>
      <div className="page-header">
        <h1>Account</h1>
      </div>
      <section className="card">
        <dl className="facts">
          <dt>Email</dt>
          <dd>{user.email}</dd>
          <dt>Two-factor authentication</dt>
          <dd>{user.totpEnabled ? "On" : <Link to="/security/setup">Off: set it up</Link>}</dd>
          <dt>Member since</dt>
          <dd>{formatDateTime(user.createdAt)}</dd>
        </dl>
      </section>
      {user.totpEnabled && <Alerts />}
      <ChangePassword />
      {user.totpEnabled && <NewRecoveryCodes />}
      <SignOutEverywhere />
    </>
  );
}

// A long random ntfy topic: whoever knows the name can read the alerts.
function randomTopic() {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return "https://ntfy.sh/dg-" + Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

function Alerts() {
  const { api } = useAuth();
  const { data: settings, error: loadError, reload } = usePolling(() => api("/api/alerts"));
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ channel: "NTFY", url: "" });
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);

  async function run(action, success) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(success);
      return true;
    } catch (err) {
      setError(err);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save(e) {
    e.preventDefault();
    const ok = await run(() => api("/api/alerts", { method: "PUT", body: form }), "Saved. Send a test alert to check it arrives.");
    if (ok) {
      setEditing(false);
      setForm({ channel: "NTFY", url: "" });
      reload();
    }
  }

  async function turnOff() {
    if (!window.confirm("Turn alerts off? You won't hear about failed sign-ins or a lost device going online.")) return;
    if (await run(() => api("/api/alerts", { method: "DELETE" }), "Alerts are off.")) reload();
  }

  const sendTest = () => run(() => api("/api/alerts/test", { method: "POST" }), "Test alert sent. Check your phone or channel.");
  const isNtfy = form.channel === "NTFY";

  return (
    <section className="card">
      <h2>Alerts</h2>
      <p className="muted">
        Get a message when something important happens: a lost device comes online or sends its location, a command
        fails, a device is added, or someone gets your password wrong. Alerts never contain locations or codes.
      </p>
      <ErrorBox error={loadError ?? error} />
      {notice && (
        <Alert type="success" onClose={() => setNotice(null)}>
          {notice}
        </Alert>
      )}

      {settings && !editing && (
        <div className="alert-status">
          {settings.channel ? (
            <>
              <p>
                Sending to <strong>{settings.channel === "NTFY" ? "ntfy" : "webhook"}</strong>{" "}
                <code>{settings.destination}</code>
              </p>
              <div className="button-row">
                <button onClick={sendTest} disabled={busy}>
                  {busy ? "Sending…" : "Send test alert"}
                </button>
                <button className="button-secondary" onClick={() => setEditing(true)} disabled={busy}>
                  Change
                </button>
                <button className="button-danger-outline" onClick={turnOff} disabled={busy}>
                  Turn off
                </button>
              </div>
            </>
          ) : (
            <>
              <p>Alerts are off.</p>
              <button onClick={() => setEditing(true)}>Set up alerts</button>
            </>
          )}
        </div>
      )}

      {editing && (
        <form onSubmit={save} className="narrow-form">
          <SelectField
            label="Send alerts with"
            value={form.channel}
            onChange={(e) => setForm({ ...form, channel: e.target.value })}
            options={[
              ["NTFY", "ntfy: push notifications to the ntfy app (free)"],
              ["WEBHOOK", "Webhook: Slack, Discord, Home Assistant, your own script"],
            ]}
          />
          <Field
            label={isNtfy ? "ntfy topic URL" : "Webhook URL"}
            type="url"
            placeholder={isNtfy ? "https://ntfy.sh/your-secret-topic" : "https://hooks.slack.com/services/…"}
            value={form.url}
            onChange={(e) => setForm({ ...form, url: e.target.value })}
            hint={
              isNtfy
                ? "Anyone who knows the topic name can read it, so use a long random one. Subscribe to the same topic in the ntfy app."
                : "Must be https://. The server posts JSON with title, message, text and content fields."
            }
            autoComplete="off"
            spellCheck={false}
            required
          />
          <div className="button-row">
            {isNtfy && (
              <button type="button" className="button-secondary" onClick={() => setForm({ ...form, url: randomTopic() })}>
                Make a random topic
              </button>
            )}
            <button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </button>
            <button type="button" className="button-secondary" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

function ChangePassword() {
  const { api, user, setToken } = useAuth();
  const [form, setForm] = useState({ currentPassword: "", newPassword: "", confirm: "" });
  const [factor, setFactor] = useState(emptySecondFactor);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    if (form.newPassword !== form.confirm) return setError(new ApiError(400, "The new passwords don't match"));
    setBusy(true);
    setError(null);
    try {
      const { accessToken } = await api("/api/auth/password", {
        method: "POST",
        body: {
          currentPassword: form.currentPassword,
          newPassword: form.newPassword,
          ...(user.totpEnabled && secondFactorBody(factor)),
        },
      });
      setToken(accessToken); // the old token stopped working; this session continues with the new one
      setForm({ currentPassword: "", newPassword: "", confirm: "" });
      setFactor(emptySecondFactor);
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>Change password</h2>
      <p className="muted">Changing your password signs out every other session.</p>
      <ErrorBox error={error} />
      {done && (
        <Alert type="success" onClose={() => setDone(false)}>
          Password changed. Other sessions have been signed out.
        </Alert>
      )}
      <form onSubmit={submit} className="narrow-form">
        <Field label="Current password" type="password" autoComplete="current-password" value={form.currentPassword} onChange={set("currentPassword")} required />
        <Field label="New password" type="password" autoComplete="new-password" minLength={12} hint="At least 12 characters." value={form.newPassword} onChange={set("newPassword")} required />
        <Field label="Confirm new password" type="password" autoComplete="new-password" value={form.confirm} onChange={set("confirm")} required />
        {user.totpEnabled && <SecondFactorField value={factor} onChange={setFactor} />}
        <button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Change password"}
        </button>
      </form>
    </section>
  );
}

function NewRecoveryCodes() {
  const { api } = useAuth();
  const [factor, setFactor] = useState(emptySecondFactor);
  const [codes, setCodes] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { recoveryCodes } = await api("/api/auth/2fa/recovery-codes", { method: "POST", body: secondFactorBody(factor) });
      setCodes(recoveryCodes);
      setFactor(emptySecondFactor);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>Recovery codes</h2>
      {codes ? (
        <RecoveryCodes codes={codes} />
      ) : (
        <>
          <p className="muted">Generate a new set if you've used most of yours or think they were seen. Your old codes stop working.</p>
          <ErrorBox error={error} />
          <form onSubmit={submit} className="narrow-form">
            <SecondFactorField value={factor} onChange={setFactor} allowRecovery={false} />
            <button type="submit" disabled={busy}>
              {busy ? "Generating…" : "Generate new codes"}
            </button>
          </form>
        </>
      )}
    </section>
  );
}

function SignOutEverywhere() {
  const { api, logout } = useAuth();
  const [error, setError] = useState(null);
  async function signOutAll() {
    if (!window.confirm("Sign out of Device Guardian on every browser and device, including this one?")) return;
    try {
      await api("/api/auth/logout-all", { method: "POST" });
      logout("You've been signed out everywhere.");
    } catch (err) {
      setError(err);
    }
  }
  return (
    <section className="card">
      <h2>Sign out everywhere</h2>
      <p className="muted">
        Use this if a computer that was logged in to this dashboard is lost or stolen. Every session ends immediately,
        including this one. (Your enrolled devices stay connected.)
      </p>
      <ErrorBox error={error} />
      <button className="button-danger-outline" onClick={signOutAll}>
        Sign out everywhere
      </button>
    </section>
  );
}
