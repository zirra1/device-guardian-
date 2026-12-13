import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { request } from "../api.js";
import { useAuth } from "../auth.jsx";
import { Alert, ErrorBox, Field, SecondFactorField, emptySecondFactor, secondFactorBody } from "../components/ui.jsx";

// Two steps: password, then (if 2FA is on) a code from the authenticator app
// or a recovery code.
export default function Login() {
  const { setToken, flash, setFlash } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mfaToken, setMfaToken] = useState(null);
  const [factor, setFactor] = useState(emptySecondFactor);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  function finish({ accessToken, recoveryCodesRemaining }) {
    if (recoveryCodesRemaining !== undefined && recoveryCodesRemaining <= 3) {
      setFlash({
        type: "warning",
        text: `You have ${recoveryCodesRemaining} recovery codes left. Generate new ones on the Account page.`,
      });
    } else {
      setFlash(null);
    }
    setToken(accessToken);
    navigate("/", { replace: true });
  }

  async function submitPassword(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const data = await request("/api/auth/login", { method: "POST", body: { email, password } });
      setPassword(""); // don't keep it in memory longer than needed
      if (data.mfaRequired) setMfaToken(data.mfaToken);
      else finish(data);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      finish(await request("/api/auth/login/verify", { method: "POST", body: { mfaToken, ...secondFactorBody(factor) } }));
    } catch (err) {
      if (err.status === 401 && /expired/i.test(err.message)) {
        setMfaToken(null); // the 5-minute login window ran out: start again
      }
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="card narrow">
        <h1>
          <img src="/favicon.svg" alt="" width="28" height="28" /> Device Guardian
        </h1>
        {flash && (
          <Alert type={flash.type} onClose={() => setFlash(null)}>
            {flash.text}
          </Alert>
        )}
        <ErrorBox error={error} />

        {!mfaToken ? (
          <form onSubmit={submitPassword}>
            <Field label="Email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
            <Field
              label="Password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <button type="submit" disabled={busy}>
              {busy ? "Checking…" : "Log in"}
            </button>
            <p className="muted">
              No account yet? <Link to="/signup">Sign up</Link>
            </p>
          </form>
        ) : (
          <form onSubmit={submitCode}>
            <p>Enter the 6-digit code from your authenticator app.</p>
            <SecondFactorField value={factor} onChange={setFactor} />
            <button type="submit" disabled={busy}>
              {busy ? "Verifying…" : "Verify"}
            </button>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setMfaToken(null);
                setFactor(emptySecondFactor);
                setError(null);
              }}
            >
              Back
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
