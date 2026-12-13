import { useEffect, useId, useState } from "react";

export function Field({ label, hint, ...inputProps }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} {...inputProps} />
      {hint && <small className="hint">{hint}</small>}
    </div>
  );
}

export function SelectField({ label, options, ...selectProps }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} {...selectProps}>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}

// Shows an ApiError, including per-field validation problems.
export function ErrorBox({ error }) {
  if (!error) return null;
  return (
    <div className="alert alert-error" role="alert">
      {error.message}
      {error.details?.length > 0 && (
        <ul>
          {error.details.map((d, i) => (
            <li key={i}>
              {d.path && <strong>{d.path}: </strong>}
              {d.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Alert({ type = "info", children, onClose }) {
  return (
    <div className={`alert alert-${type}`} role="status">
      <span>{children}</span>
      {onClose && (
        <button type="button" className="link-button" onClick={onClose} aria-label="Dismiss">
          ×
        </button>
      )}
    </div>
  );
}

export const Spinner = ({ label = "Loading…" }) => <p className="muted">{label}</p>;

export function Badge({ tone = "neutral", children }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

const STATUS_TONES = {
  PENDING: "neutral",
  DELIVERED: "info",
  SUCCEEDED: "success",
  FAILED: "danger",
  EXPIRED: "muted",
  CANCELLED: "muted",
};
export const StatusBadge = ({ status }) => <Badge tone={STATUS_TONES[status]}>{status.toLowerCase()}</Badge>;

// Input for a second factor: a 6-digit code, or (via a toggle) a recovery code.
// `value` is { useRecovery, text }. Use secondFactorBody() to build the request.
export function SecondFactorField({ value, onChange, label = "Two-factor code", allowRecovery = true }) {
  const id = useId();
  const { useRecovery, text } = value;
  return (
    <div className="field">
      <label htmlFor={id}>{useRecovery ? "Recovery code" : label}</label>
      <input
        id={id}
        value={text}
        onChange={(e) => onChange({ useRecovery, text: e.target.value })}
        inputMode={useRecovery ? "text" : "numeric"}
        autoComplete="one-time-code"
        placeholder={useRecovery ? "xxxxx-xxxxx" : "123456"}
        maxLength={useRecovery ? 20 : 6}
        pattern={useRecovery ? undefined : "\\d{6}"}
        required
      />
      {allowRecovery && (
        <button type="button" className="link-button" onClick={() => onChange({ useRecovery: !useRecovery, text: "" })}>
          {useRecovery ? "Use a code from my authenticator app instead" : "Lost your authenticator? Use a recovery code"}
        </button>
      )}
    </div>
  );
}

export const emptySecondFactor = { useRecovery: false, text: "" };
export const secondFactorBody = ({ useRecovery, text }) =>
  useRecovery ? { recoveryCode: text.trim() } : { code: text.trim() };

export function CopyButton({ text, label = "Copy" }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy this:", text); // clipboard blocked (e.g. plain HTTP)
    }
  }
  return (
    <button type="button" className="button-secondary" onClick={copy}>
      {copied ? "Copied" : label}
    </button>
  );
}

// Modal dialog. Clicking the backdrop or pressing Escape closes it.
export function Dialog({ title, onClose, children }) {
  // Listen on the whole document: the backdrop itself never has keyboard focus.
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <h2>{title}</h2>
          <button type="button" className="link-button" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

// Recovery codes, shown once, with copy and download.
export function RecoveryCodes({ codes }) {
  const text = codes.join("\n");
  function download() {
    const blob = new Blob([`Device Guardian recovery codes\nEach code works once.\n\n${text}\n`], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: "device-guardian-recovery-codes.txt" });
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="recovery">
      <p>
        <strong>Save these recovery codes now. They won't be shown again.</strong> Each works once, and lets you log in
        if you lose your authenticator app. Keep them somewhere other than your phone: print them, or store them in a
        password manager on another device.
      </p>
      <ol className="code-list">
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ol>
      <div className="row">
        <CopyButton text={text} label="Copy all" />
        <button type="button" className="button-secondary" onClick={download}>
          Download .txt
        </button>
      </div>
    </div>
  );
}
