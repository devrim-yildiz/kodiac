import { useEffect, useState } from "react";
import { DatabaseBackup, KeyRound, LogOut } from "lucide-react";
import { PasswordInput, PasswordRules } from "./PasswordInput";
import { api, message } from "../api";

/** Password and signed-in devices of the person using this browser. */
export function AccountSettings() {
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [result, setResult] = useState({ text: "", failed: false });
  const [sessions, setSessions] = useState<number | null>(null);
  useEffect(() => {
    const a = new AbortController();
    api<{ count: number }>("/api/v1/me/sessions", { signal: a.signal })
      .then((r) => setSessions(r.count))
      .catch(() => {});
    return () => a.abort();
  }, []);
  const run = async (work: () => Promise<string>, left = 1) => {
    setBusy(true);
    setResult({ text: "", failed: false });
    try {
      setResult({ text: await work(), failed: false });
      setSessions(left);
    } catch (e) {
      setResult({ text: message(e), failed: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p className="settings-lede">
        Your sign-in for this server. Changing the password signs out every
        other device.
      </p>
      <form
        className="settings-group password-form"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const current = new FormData(form).get("current");
          void run(async () => {
            await api("/api/v1/me/password", {
              method: "PUT",
              body: JSON.stringify({ current, new: password }),
            });
            form.reset();
            setPassword("");
            setRepeat("");
            return "Password changed.";
          });
        }}
      >
        <span className="settings-icon" data-tone="account">
          <KeyRound size={20} />
        </span>
        <div className="password-fields">
          <strong>Change password</strong>
          <label>
            Current password
            <PasswordInput
              name="current"
              aria-label="Current password"
              autoComplete="current-password"
              maxLength={1024}
              required
              disabled={busy}
            />
          </label>
          <div>
            <label>
              New password
              <PasswordInput
                aria-label="New password"
                autoComplete="new-password"
                minLength={12}
                maxLength={1024}
                required
                disabled={busy}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <label>
              Repeat new password
              <PasswordInput
                aria-label="Repeat new password"
                autoComplete="new-password"
                maxLength={1024}
                required
                disabled={busy}
                value={repeat}
                onChange={(e) => setRepeat(e.target.value)}
              />
            </label>
          </div>
          <PasswordRules password={password} repeat={repeat} />
          <button
            className="primary-button"
            disabled={busy || [...password].length < 12 || password !== repeat}
          >
            Change password
          </button>
        </div>
      </form>
      <h3>Sign in on a TV</h3>
      <form
        className="settings-group"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const code = String(new FormData(form).get("code"));
          void run(
            async () => {
              const { device } = await api<{ device: string }>(
                "/api/v1/me/devices",
                { method: "POST", body: JSON.stringify({ code }) },
              ).catch(() => {
                throw new Error("No device shows this code. Check the digits.");
              });
              form.reset();
              return `${device} is signed in as you.`;
            },
            (sessions || 1) + 1,
          );
        }}
      >
        <label className="settings-row">
          <span className="settings-row-text">
            <strong>Code on the screen</strong>
            <span className="field-hint">
              Jellyfin apps call it Quick Connect. Kodiac shows it under Use a
              code instead.
            </span>
          </span>
          <span className="settings-row-control code-entry">
            <input
              name="code"
              aria-label="Code on the screen"
              inputMode="numeric"
              autoComplete="off"
              placeholder="000 000"
              pattern="\s*(\d\s*){6}"
              title="Six digits"
              maxLength={9}
              required
              disabled={busy}
            />
            <button className="primary-button" disabled={busy}>
              Sign in
            </button>
          </span>
        </label>
      </form>
      <h3>Signed-in devices</h3>
      <div className="settings-group">
        <div className="settings-row">
          <span className="settings-row-text">
            <strong>
              {sessions == null
                ? "Browsers and apps"
                : sessions === 1
                  ? "Only this browser"
                  : `${sessions} browsers and apps`}
            </strong>
            <span className="field-hint">
              A device stays signed in until it was unused for 30 days.
            </span>
          </span>
          <span className="settings-row-control">
            <button
              className="secondary-button"
              disabled={busy || sessions === 1}
              onClick={() =>
                void run(async () => {
                  await api("/api/v1/me/sessions", { method: "DELETE" });
                  return "All other devices are signed out.";
                })
              }
            >
              <LogOut size={17} /> Sign out others
            </button>
          </span>
        </div>
      </div>
      <p
        role={result.failed ? "alert" : "status"}
        className={result.failed ? "inline-error" : "settings-result"}
      >
        {result.text}
      </p>
    </>
  );
}

type Backup = { name: string; created_at: number; bytes: number };
/** Copies of accounts, watch history and lists that the server makes every day. */
export function Backups() {
  const [items, setItems] = useState<Backup[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = (method: "GET" | "POST") => {
    setBusy(true);
    setError("");
    api<{ items: Backup[] }>("/api/v1/backups", { method })
      .then((r) => setItems(r.items))
      .catch((e) => setError(message(e)))
      .finally(() => setBusy(false));
  };
  useEffect(() => load("GET"), []);
  return (
    <>
      <h3>Backups</h3>
      <div className="settings-group">
        <div className="settings-row">
          <span className="settings-row-text">
            <strong>Accounts, watch history and lists</strong>
            <span className="field-hint">
              Copied every day. The five newest stay in the backups folder
              beside the database. Films are not included.
            </span>
          </span>
          <span className="settings-row-control">
            <button
              className="secondary-button"
              disabled={busy}
              onClick={() => load("POST")}
            >
              <DatabaseBackup size={17} />
              {busy && items ? "Copying…" : "Back up now"}
            </button>
          </span>
        </div>
        {items?.map((b) => (
          <div className="settings-row" key={b.name}>
            <span className="settings-row-text">
              <strong>
                {new Date(b.created_at * 1000).toLocaleString([], {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </strong>
              <span className="field-hint">{b.name}</span>
            </span>
            <span className="settings-row-control">
              {(b.bytes / 1048576).toFixed(1)} MB
            </span>
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
    </>
  );
}
