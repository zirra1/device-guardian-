import { useState } from "react";
import { Link } from "react-router";
import { useAuth } from "../auth.jsx";
import { CopyButton, ErrorBox, Field, RecoveryCodes } from "../components/ui.jsx";

// 1. Start: the server creates a secret and returns a QR code.
// 2. The user scans it and types the first code to prove the app works.
// 3. The server turns 2FA on and returns recovery codes, shown once.
// 4. The user logs in again with a code, which unlocks device management.
export default function Setup2fa() {
  const { api, user, logout } = useAuth();
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  if (user.totpEnabled && !recoveryCodes) {
    return (
      <div className="card narrow">
        <h1>Two-factor authentication is on</h1>
        <p>
          Manage it on the <Link to="/account">Account</Link> page.
        </p>
      </div>
    );
  }

  // Started by a button rather than on page load: each call makes a new
  // secret, so an automatic call (which React may run twice in development)
  // could leave the QR code on screen out of date.
  async function start() {
    setBusy(true);
    setError(null);
    try {
      setSetup(await api("/api/auth/2fa/setup", { method: "POST" }));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function enable(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { recoveryCodes } = await api("/api/auth/2fa/enable", { method: "POST", body: { code: code.trim() } });
      setRecoveryCodes(recoveryCodes);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (recoveryCodes) {
    return (
      <div className="card narrow">
        <h1>Two-factor authentication is on</h1>
        <RecoveryCodes codes={recoveryCodes} />
        <label className="checkbox">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I've saved my recovery
          codes somewhere safe
        </label>
        <button disabled={!saved} onClick={() => logout("Two-factor authentication is on. Log in again with your authenticator code.")}>
          Continue: log in with 2FA
        </button>
      </div>
    );
  }

  return (
    <div className="card narrow">
      <h1>Set up two-factor authentication</h1>
      <p>
        Device Guardian can lock and wipe your devices, so it needs more than a password. You'll need an authenticator
        app such as Google Authenticator, Microsoft Authenticator, Aegis or 1Password.
      </p>
      <ErrorBox error={error} />
      {!setup ? (
        <button onClick={start} disabled={busy}>
          {busy ? "Starting…" : "Start setup"}
        </button>
      ) : (
        <form onSubmit={enable}>
          <ol className="steps">
            <li>
              Scan this QR code with your authenticator app:
              <div className="qr">
                <img src={setup.qrCodeDataUrl} alt="QR code for your authenticator app" width="200" height="200" />
              </div>
              <details>
                <summary>Can't scan? Enter the key by hand</summary>
                <div className="row">
                  <code className="secret">{setup.secret}</code>
                  <CopyButton text={setup.secret} />
                </div>
              </details>
            </li>
            <li>
              <Field
                label="Enter the 6-digit code the app shows"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                placeholder="123456"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
              />
            </li>
          </ol>
          <button type="submit" disabled={busy}>
            {busy ? "Checking…" : "Turn on two-factor authentication"}
          </button>
        </form>
      )}
    </div>
  );
}
