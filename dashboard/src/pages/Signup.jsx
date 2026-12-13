import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError, request } from "../api.js";
import { useAuth } from "../auth.jsx";
import { ErrorBox, Field } from "../components/ui.jsx";

export default function Signup() {
  const { setFlash } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (password !== confirm) {
      setError(new ApiError(400, "The passwords don't match"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await request("/api/auth/signup", { method: "POST", body: { email, password } });
      setFlash({ type: "success", text: "Account created. Log in to continue." });
      navigate("/login");
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="card narrow">
        <h1>Create your account</h1>
        <ErrorBox error={error} />
        <form onSubmit={submit}>
          <Field label="Email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <Field
            label="Password"
            type="password"
            autoComplete="new-password"
            hint="At least 12 characters. A few random words make a strong, memorable password."
            minLength={12}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <Field
            label="Confirm password"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            required
          />
          <button type="submit" disabled={busy}>
            {busy ? "Creating…" : "Create account"}
          </button>
          <p className="muted">
            Already have an account? <Link to="/login">Log in</Link>
          </p>
        </form>
      </div>
    </div>
  );
}
