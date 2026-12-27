import { Select } from "./Select";
import { PasswordInput } from "./PasswordInput";
import { ProfileFace } from "./Profiles";
import { AccountSettings, Backups } from "./AccountSettings";
import { useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronRight,
  Cpu,
  House,
  Library,
  LayoutGrid,
  LoaderCircle,
  Palette,
  Play,
  Plus,
  RefreshCw,
  Stethoscope,
  Tag,
  Users,
  type LucideIcon,
  KeyRound,
  Trash2,
} from "lucide-react";
import { api, message } from "../api";
import { AutopilotSettings, LibraryHints } from "../aether/AutopilotSettings";
import { useSession } from "../store";
import type { Preferences, Title, User } from "../types";
import { UnknownTitles } from "./FixMatch";
import { TranscodingSettings } from "./TranscodingSettings";
import { LookSettings, WatchingSettings } from "./DeviceSettings";

/** "1798348202 · WARN · message=… status=500" as time, colour and plain words. */
function EventLog({ lines }: { lines?: string[] }) {
  if (!lines?.length)
    return (
      <p className="settings-empty">
        {lines ? "Nothing went wrong lately." : "Loading events…"}
      </p>
    );
  return (
    <ol className="server-logs" tabIndex={0} aria-label="Recent server events">
      {[...lines].reverse().map((line, n) => {
        const [time, level = "", ...rest] = line.split(" · ");
        const text = (rest.join(" · ") || level)
          .replace(/^message=/, "")
          .replace(/ request_id=\w+/, "")
          .replace(/ elapsed_ms=(\d+)/, ", $1 ms")
          .replace(/ (worker|status|error_kind|error_code)=/g, ", $1 ")
          .replaceAll("error_", "")
          .replaceAll('"', "");
        return (
          <li key={n} data-level={level}>
            <time>
              {new Date(Number(time) * 1000).toLocaleString([], {
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </time>
            <span>{text}</span>
          </li>
        );
      })}
    </ol>
  );
}
type Config = {
  values: Record<string, string>;
  encoders?: string[];
  tmdb_configured: boolean;
  metadata_path: string;
  library_paths: string[];
};
type Stats = {
  version: string;
  architecture: string;
  ffmpeg: string;
  uptime_seconds: number;
  db_bytes: number;
  artwork_bytes: number | null;
  workers?: { name: string; status: string; updated_at: number }[];
  media_count: number;
  metadata_pending: number;
  scan: { running: boolean; indexed: number; phase: string; failed?: number };
  active_streams: {
    title: string;
    profile: string;
    item_id: string;
    series: string | null;
    position_ticks: number;
    runtime_seconds: number | null;
    is_paused: boolean;
  }[];
  logs: string[];
};
// Only these keys are accepted by POST /api/v1/settings.
const serverKeys = [
  "hw_accel",
  "transcode_preset",
  "transcode_max_height",
  "transcode_bitrate",
  "transcode_audio_bitrate",
  "thumbnail_fallback",
  "tone_mapping",
  "preview_clips",
];
const icons: Record<string, LucideIcon> = {
  "": LayoutGrid,
  home: House,
  look: Palette,
  playback: Play,
  server: Activity,
  library: Library,
  metadata: Tag,
  encoding: Cpu,
  users: Users,
  account: KeyRound,
  system: Stethoscope,
};
function SettingsIcon({ id }: { id: string }) {
  const Icon = icons[id];
  return (
    <span className="settings-icon" data-tone={id}>
      <Icon size={18} />
    </span>
  );
}
const bytes = (n?: number | null) =>
  n == null
    ? "Unavailable"
    : n < 1048576
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1048576).toFixed(1)} MB`;
export const homeLabels: Record<string, string> = {
  continue: "Continue watching",
  mylist: "My List",
  topten: "Top 10 at home",
  collections: "Collections",
  recommended: "Recommended for you",
  top: "Top rated",
  series: "Unwatched series",
  recent: "Recently added",
};
const roles = [
  ["user", "User"],
  ["admin", "Administrator"],
] as const;
const languages: [string, string][] = [
  ["eng", "English"],
  ["deu", "German"],
  ["fra", "French"],
  ["spa", "Spanish"],
  ["jpn", "Japanese"],
  ["ita", "Italian"],
];

function Row({
  title,
  help,
  children,
}: {
  title: string;
  help?: string;
  children: ReactNode;
}) {
  return (
    <label className="settings-row">
      <span className="settings-row-text">
        <strong>{title}</strong>
        {help && <span className="field-hint">{help}</span>}
      </span>
      <span className="settings-row-control">{children}</span>
    </label>
  );
}

export function Settings({
  onClose,
  onPreferences,
  onDirtyChange,
  titles,
}: {
  onClose: () => void;
  onPreferences: (p: Preferences) => void;
  onDirtyChange: (dirty: boolean) => void;
  titles: Title[];
}) {
  const user = useSession((s) => s.user)!;
  const profile = useSession((s) =>
    s.profiles.find((p) => p.id === s.profileId),
  );
  const [tab, setTab] = useState("");
  const [statsRevision, setStatsRevision] = useState(0);
  const [statsError, setStatsError] = useState("");
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [usersLoaded, setUsersLoaded] = useState(false);
  const [p, setP] = useState<Preferences | null>(null);
  const [c, setC] = useState<Config | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [key, setKey] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [newRole, setNewRole] = useState<"user" | "admin">("user");
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    const a = new AbortController();
    api<Preferences>("/api/v1/preferences", { signal: a.signal })
      .then(setP)
      .catch((e) => {
        if (!a.signal.aborted) setError(message(e));
      });
    if (user.is_admin)
      api<Config>("/api/v1/settings", { signal: a.signal })
        .then(setC)
        .catch((e) => {
          if (!a.signal.aborted) setError(message(e));
        });
    return () => a.abort();
  }, [user.id, user.is_admin]);
  useEffect(() => {
    if (
      !user.is_admin ||
      !["", "server", "system", "library", "users"].includes(tab)
    )
      return;
    const a = new AbortController();
    const refresh = () => {
      if (tab === "users")
        return api<{ items: User[] }>("/api/v1/users", {
          signal: a.signal,
        }).then((r) => {
          setUsers(r.items);
          setUsersLoaded(true);
          setStatsError("");
        });
      return api<Stats>("/api/v1/settings/stats", { signal: a.signal }).then(
        (value) => {
          setStats(value);
          setUpdatedAt(Date.now());
          setStatsError("");
        },
      );
    };
    const run = () =>
      void refresh().catch((e) => {
        if (!a.signal.aborted) setStatsError(message(e));
      });
    run();
    const timer = tab === "users" ? undefined : setInterval(run, 10000);
    return () => {
      a.abort();
      clearInterval(timer);
    };
  }, [tab, user.is_admin, statsRevision]);
  const action = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const updateP = (values: Partial<Preferences>) => {
    setP((p) => (p ? { ...p, ...values } : p));
    setDirty(true);
    setStatus("");
  };
  const update = (k: string, v: string) => {
    setC((c) => (c ? { ...c, values: { ...c.values, [k]: v } } : c));
    setDirty(true);
    setStatus("");
  };
  const save = () =>
    action(async () => {
      if (tab === "home" || tab === "playback") {
        if (!p) return;
        const saved = await api<Preferences>("/api/v1/preferences", {
          method: "PUT",
          body: JSON.stringify(p),
        });
        setP(saved);
        onPreferences(saved);
      } else {
        if (!c) return;
        setC(
          await api<Config>("/api/v1/settings", {
            method: "POST",
            body: JSON.stringify({
              ...Object.fromEntries(
                serverKeys
                  .filter((k) => k in c.values)
                  .map((k) => [k, c.values[k]]),
              ),
              ...(key ? { tmdb_api_key: key } : {}),
            }),
          }),
        );
        setKey("");
      }
      setDirty(false);
      setStatus("Changes saved.");
    });
  const go = (next: string) => {
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    // Reload discarded edits so switching back never resurrects unsaved values.
    if (dirty) {
      void api<Preferences>("/api/v1/preferences")
        .then(setP)
        .catch((e) => setError(message(e)));
      if (user.is_admin)
        void api<Config>("/api/v1/settings")
          .then(setC)
          .catch((e) => setError(message(e)));
    }
    setTab(next);
    setDirty(false);
    setError("");
    setStatus("");
    setKey("");
    window.scrollTo({ top: 0 });
  };
  const ordered = p
    ? [
        ...p.home_sections,
        ...Object.keys(homeLabels).filter((k) => !p.home_sections.includes(k)),
      ]
    : [];
  const move = (id: string, delta: number) => {
    if (!p) return;
    const sections = [...p.home_sections];
    const i = sections.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= sections.length) return;
    [sections[i], sections[j]] = [sections[j], sections[i]];
    updateP({ home_sections: sections });
  };
  const sections = [
    [
      "Personal",
      [
        ["home", "Home screen"],
        ["look", "Appearance"],
        ["playback", "Playback"],
        ["account", "Account"],
      ],
    ],
    ...(user.is_admin
      ? [
          [
            "Server",
            [
              ["server", "Server overview"],
              ["library", "Libraries"],
              ["metadata", "Metadata"],
              ["encoding", "Transcoding"],
              ["users", "Users"],
              ["system", "Diagnostics"],
            ],
          ],
        ]
      : []),
  ] as [string, string[][]][];
  const names: Record<string, string> = {
    "": "Overview",
    server: "Server overview",
    home: "Home screen",
    look: "Appearance",
    playback: "Playback",
    account: "Account",
    library: "Libraries",
    metadata: "Metadata",
    encoding: "Transcoding",
    users: "Users",
    system: "Diagnostics",
  };
  const descriptions: Record<string, string> = {
    playback: p
      ? `${languages.find(([id]) => id === p.audio_language_preference)?.[1] || p.audio_language_preference} audio`
      : "Audio and subtitles",
    look: "Colour and motion",
    account: "Password and signed-in devices",
    home: p ? `${p.home_sections.length} enabled rows` : "Rows and order",
    server: stats
      ? `${stats.active_streams.length} active streams`
      : "Status and activity",
    library: "Media folders and scans",
    metadata: c?.tmdb_configured ? "TMDB connected" : "Information and artwork",
    encoding: "Hardware and encoding",
    users: "Accounts and access",
    system: "Version and server events",
  };
  const workerState = (w: NonNullable<Stats["workers"]>[number]) =>
    !["paused", "stopped"].includes(w.status) &&
    Date.now() / 1000 - w.updated_at > 30
      ? "Not responding"
      : w.status.replaceAll("_", " ");
  return (
    <main
      className={`settings-page content-width ${tab ? "is-detail" : "is-overview"}`}
    >
      <header className="settings-page-header">
        <button
          className="back-link settings-exit"
          onClick={() => {
            if (!dirty || window.confirm("Discard unsaved changes?")) onClose();
          }}
        >
          <ArrowLeft size={17} /> Back to library
        </button>
        {tab && (
          <button
            className="back-link settings-mobile-back"
            onClick={() => go("")}
          >
            <ArrowLeft size={17} /> Settings
          </button>
        )}
        <h1>Settings</h1>
      </header>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          <button
            aria-current={!tab ? "page" : undefined}
            onClick={() => go("")}
          >
            <SettingsIcon id="" />
            Overview
          </button>
          {sections.map(([group, tabs]) => (
            <div key={group}>
              <h2>{group}</h2>
              {tabs.map(([id, label]) => {
                return (
                  <button
                    key={id}
                    aria-current={tab === id ? "page" : undefined}
                    onClick={() => go(id)}
                  >
                    <SettingsIcon id={id} />
                    {label}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <section className="settings-body" aria-label={names[tab]}>
          {tab && (
            <h2 tabIndex={-1}>
              <SettingsIcon id={tab} />
              {names[tab]}
            </h2>
          )}
          {statsError && (
            <div className="settings-alert" role="alert">
              <span>Server data could not refresh. {statsError}</span>
              <button
                className="text-button"
                onClick={() => setStatsRevision((n) => n + 1)}
              >
                Retry
              </button>
            </div>
          )}
          {!tab && (
            <div className="settings-overview">
              <div className="settings-account">
                <span className="profile-tile tone-0">
                  <ProfileFace profile={profile} />
                </span>
                <div>
                  <strong>{profile?.name || user.username}</strong>
                  <p>
                    Signed in as {user.username} ·{" "}
                    {user.is_admin
                      ? "Administrator account"
                      : "Personal account"}
                  </p>
                </div>
              </div>
              {sections.map(([group, tabs]) => (
                <section className="settings-category" key={group}>
                  <h2>
                    {group === "Server" ? "Server administration" : "Personal"}
                  </h2>
                  <div className="settings-tiles">
                    {tabs.map(([id, label]) => {
                      return (
                        <button
                          className="settings-destination"
                          aria-label={`Open ${label.toLowerCase()}`}
                          key={id}
                          onClick={() => go(id)}
                        >
                          <SettingsIcon id={id} />
                          <span className="settings-destination-text">
                            <strong>{label}</strong>
                            <small>{descriptions[id]}</small>
                          </span>
                          <ChevronRight size={18} />
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
          {tab === "server" && (
            <>
              <p className="settings-lede">
                Live numbers from this server, refreshed every 10 seconds.
              </p>
              <div className="server-refresh">
                <span>
                  {updatedAt
                    ? `Updated ${new Date(updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                    : "Loading server status…"}
                </span>
                <button
                  className="icon-button"
                  aria-label="Refresh server stats"
                  onClick={() => setStatsRevision((n) => n + 1)}
                >
                  <RefreshCw size={17} />
                </button>
              </div>
              <dl className="server-facts settings-group">
                <div>
                  <dt>Titles</dt>
                  <dd>{stats?.media_count?.toLocaleString() ?? "—"}</dd>
                </div>
                <div>
                  <dt>Active streams</dt>
                  <dd>{stats?.active_streams.length ?? "—"}</dd>
                </div>
                <div>
                  <dt>Database</dt>
                  <dd>{stats ? bytes(stats.db_bytes) : "—"}</dd>
                  <small>
                    Artwork cache {stats ? bytes(stats.artwork_bytes) : "—"}
                  </small>
                </div>
                <div>
                  <dt>Uptime</dt>
                  <dd>
                    {stats
                      ? `${Math.floor(stats.uptime_seconds / 86400)}d ${Math.floor((stats.uptime_seconds % 86400) / 3600)}h ${Math.floor((stats.uptime_seconds % 3600) / 60)}m`
                      : "—"}
                  </dd>
                </div>
              </dl>
              <h3>Background workers</h3>
              <div className="settings-group worker-list">
                {stats?.workers?.length ? (
                  stats.workers.map((w) => (
                    <div className="settings-row" key={w.name}>
                      <span className="settings-row-text">
                        <strong>{w.name}</strong>
                      </span>
                      <span
                        className={`worker-state ${workerState(w) === "Not responding" ? "is-warning" : ""}`}
                      >
                        {workerState(w)}
                      </span>
                    </div>
                  ))
                ) : (
                  <p className="settings-empty">
                    {stats ? "No worker status reported." : "Loading workers…"}
                  </p>
                )}
              </div>
              <h3>Streaming now</h3>
              <div className="settings-group">
                {stats?.active_streams.length ? (
                  stats.active_streams.map((stream, i) => (
                    <div className="stream-row" key={i}>
                      <img
                        src={`/api/v1/items/${encodeURIComponent(stream.item_id)}/frame?t=${Math.floor(stream.position_ticks / 1e8) * 10}`}
                        alt=""
                        onError={(e) => {
                          e.currentTarget.style.visibility = "hidden";
                        }}
                      />
                      <div>
                        <strong>{stream.title}</strong>
                        <span>
                          {[
                            stream.series,
                            stream.profile,
                            stream.is_paused && "Paused",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                        {stream.runtime_seconds ? (
                          <progress
                            aria-label={`Progress of ${stream.title}`}
                            max={stream.runtime_seconds}
                            value={stream.position_ticks / 1e7}
                          />
                        ) : null}
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="settings-empty">
                    {stats ? "No active streams." : "Loading streams…"}
                  </p>
                )}
              </div>
            </>
          )}
          {tab === "home" && (
            <>
              <p className="settings-lede">
                Choose and reorder the rows shown on Home.
              </p>
              {!p ? (
                <p className="settings-empty">Loading preferences…</p>
              ) : (
                <div className="settings-group">
                  {ordered.map((id) => {
                    const i = p.home_sections.indexOf(id);
                    return (
                      <div className="settings-row" key={id}>
                        <label className="settings-row-toggle">
                          <span>{homeLabels[id]}</span>
                          <input
                            type="checkbox"
                            className="switch"
                            disabled={busy}
                            checked={i >= 0}
                            onChange={(e) =>
                              updateP({
                                home_sections: e.target.checked
                                  ? [...p.home_sections, id]
                                  : p.home_sections.filter((k) => k !== id),
                              })
                            }
                          />
                        </label>
                        <div className="reorder-actions">
                          <button
                            className="icon-button"
                            disabled={busy || i <= 0}
                            aria-label={`Move ${homeLabels[id]} up`}
                            onClick={() => move(id, -1)}
                          >
                            <ArrowUp size={17} />
                          </button>
                          <button
                            className="icon-button"
                            disabled={
                              busy || i < 0 || i === p.home_sections.length - 1
                            }
                            aria-label={`Move ${homeLabels[id]} down`}
                            onClick={() => move(id, 1)}
                          >
                            <ArrowDown size={17} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
          {tab === "look" && <LookSettings />}
          {tab === "playback" && (
            <>
              <p className="settings-lede">
                Your defaults apply when you start a video.
              </p>
              <div className="settings-group">
                <Row
                  title="Preferred audio language"
                  help="Kodiac picks the audio track in this language when a title has one."
                >
                  <Select
                    label="Preferred audio language"
                    disabled={!p || busy}
                    value={p?.audio_language_preference || "eng"}
                    options={languages}
                    onChange={(value) =>
                      updateP({ audio_language_preference: value })
                    }
                  />
                </Row>
              </div>
              <AutopilotSettings />
              <WatchingSettings titles={titles} />
            </>
          )}
          {tab === "metadata" && (
            <>
              <p className="settings-lede">
                Connect TMDB for movie and series information, artwork and
                collections.
              </p>
              <div className="settings-group">
                <label className="settings-row settings-row-stacked">
                  <span className="settings-row-text">
                    <strong>TMDB API key</strong>
                    <span className="field-hint">
                      {c?.tmdb_configured
                        ? "A key is saved. Enter a key to replace it."
                        : "API key or read access token."}
                    </span>
                  </span>
                  <span className="input-action">
                    <PasswordInput
                      autoComplete="off"
                      value={key}
                      onChange={(e) => {
                        setKey(e.target.value);
                        setDirty(true);
                      }}
                      placeholder={
                        c?.tmdb_configured ? "••••••••" : "Enter key"
                      }
                    />
                    <button
                      className="secondary-button"
                      disabled={busy || !c}
                      onClick={() =>
                        void action(async () => {
                          const r = await api<{ valid: boolean }>(
                            "/api/v1/settings/verify",
                            {
                              method: "POST",
                              body: JSON.stringify({ tmdb_api_key: key }),
                            },
                          );
                          if (!r.valid)
                            throw new Error(
                              "Key could not be verified. Check the key and connection.",
                            );
                          setStatus("Key verified. Save to apply it.");
                        })
                      }
                    >
                      Verify key
                    </button>
                  </span>
                </label>
                <Row
                  title="Generate missing artwork"
                  help="Use a video frame when no poster or backdrop is available."
                >
                  <input
                    type="checkbox"
                    role="switch"
                    className="switch"
                    checked={c?.values.thumbnail_fallback !== "false"}
                    disabled={!c || busy}
                    onChange={(e) =>
                      update("thumbnail_fallback", String(e.target.checked))
                    }
                  />
                </Row>
              </div>
              {c?.tmdb_configured && <UnknownTitles />}
            </>
          )}
          {tab === "encoding" &&
            (c ? (
              <TranscodingSettings
                values={c.values}
                encoders={c.encoders ?? []}
                onChange={update}
              />
            ) : (
              <p className="settings-empty">Loading encoder settings…</p>
            ))}
          {tab === "library" && (
            <>
              <p className="settings-lede">
                Media folders are configured through the server's mounted
                volumes.
              </p>
              <div className="settings-group path-list">
                {c?.library_paths.map((path) => (
                  <div className="settings-row" key={path}>
                    <span className="settings-row-text">
                      <strong>
                        {path.split(/[\\/]/).filter(Boolean).at(-1)}
                      </strong>
                      {/* Windows writes network folders in a long form nobody types. */}
                      <code>
                        {path
                          .replace(/^\\\\\?\\UNC/, "\\")
                          .replace(/^\\\\\?\\/, "")}
                      </code>
                    </span>
                  </div>
                ))}
              </div>
              <div className="settings-group">
                <div className="settings-row">
                  <span className="settings-row-text">
                    <strong>
                      {stats?.scan.phase || "Loading scan status…"}
                    </strong>
                    <span className="field-hint">
                      {stats?.scan.indexed ?? "—"} indexed ·{" "}
                      {stats?.scan.failed ?? "—"} failed ·{" "}
                      {stats?.metadata_pending ?? "—"} metadata jobs pending
                    </span>
                  </span>
                  <div className="settings-row-control">
                    <button
                      className="secondary-button"
                      disabled={busy || !stats || stats.scan.running}
                      onClick={() =>
                        void action(async () => {
                          await api("/api/v1/settings/rescan", {
                            method: "POST",
                          });
                          setStatus(
                            "Scan requested. Background workers will update the library.",
                          );
                        })
                      }
                    >
                      {stats?.scan.running ? "Scanning…" : "Scan libraries"}
                    </button>
                  </div>
                </div>
              </div>
              <LibraryHints />
              <details className="settings-details">
                <summary>Storage details</summary>
                <p className="field-hint">Artwork path</p>
                <code>{c?.metadata_path}</code>
              </details>
            </>
          )}
          {tab === "account" && <AccountSettings />}
          {tab === "users" && (
            <>
              <p className="settings-lede">
                Each account has its own profiles, progress and preferences.
              </p>
              <div className="settings-group">
                {users.map((account) => (
                  <div className="settings-row" key={account.id}>
                    <span className="settings-row-text">
                      <strong>{account.username}</strong>
                      {account.id === user.id && <small>You</small>}
                    </span>
                    <div className="settings-row-control">
                      <Select
                        label={`Role for ${account.username}`}
                        disabled={busy || account.id === user.id}
                        value={account.is_admin ? "admin" : "user"}
                        options={roles}
                        onChange={(value) => {
                          const is_admin = value === "admin";
                          void action(async () => {
                            await api(
                              `/api/v1/users/${encodeURIComponent(account.id)}/role`,
                              {
                                method: "PUT",
                                body: JSON.stringify({ is_admin }),
                              },
                            );
                            setUsers((rows) =>
                              rows.map((row) =>
                                row.id === account.id
                                  ? { ...row, is_admin }
                                  : row,
                              ),
                            );
                            setStatus("Role updated.");
                          });
                        }}
                      />
                      {account.id !== user.id && (
                        <button
                          className="icon-button"
                          aria-label={`Delete ${account.username}`}
                          title="Delete account"
                          disabled={busy}
                          onClick={() => {
                            if (
                              !window.confirm(
                                `Delete ${account.username}? Their profiles and watch history are removed for good.`,
                              )
                            )
                              return;
                            void action(async () => {
                              await api(
                                `/api/v1/users/${encodeURIComponent(account.id)}`,
                                { method: "DELETE" },
                              );
                              setUsers((rows) =>
                                rows.filter((row) => row.id !== account.id),
                              );
                              setStatus(`${account.username} deleted.`);
                            });
                          }}
                        >
                          <Trash2 size={18} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {!usersLoaded && !statsError && (
                <p className="settings-empty" role="status">
                  Loading accounts…
                </p>
              )}
              <details className="create-account">
                <summary>
                  <Plus size={17} /> Create account
                </summary>
                <form
                  className="settings-group"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = e.currentTarget;
                    const data = new FormData(form);
                    void action(async () => {
                      const created = await api<User>("/api/v1/users", {
                        method: "POST",
                        body: JSON.stringify({
                          username: data.get("username"),
                          password: data.get("password"),
                          is_admin: newRole === "admin",
                        }),
                      });
                      setUsers((rows) => [...rows, created]);
                      form.reset();
                      setStatus(`Account created for ${created.username}.`);
                    });
                  }}
                >
                  <label className="settings-row">
                    <span className="settings-row-text">
                      <strong>Username</strong>
                    </span>
                    <span className="settings-row-control">
                      <input
                        name="username"
                        autoComplete="off"
                        maxLength={80}
                        required
                        disabled={busy}
                      />
                    </span>
                  </label>
                  <label className="settings-row">
                    <span className="settings-row-text">
                      <strong>Initial password</strong>
                      <span className="field-hint">
                        At least 12 characters. Share it privately with the
                        account owner.
                      </span>
                    </span>
                    <span className="settings-row-control">
                      <PasswordInput
                        aria-label="Initial password"
                        name="password"
                        autoComplete="new-password"
                        minLength={12}
                        maxLength={1024}
                        required
                        disabled={busy}
                      />
                    </span>
                  </label>
                  <label className="settings-row">
                    <span className="settings-row-text">
                      <strong>Account role</strong>
                    </span>
                    <span className="settings-row-control">
                      <Select
                        label="Account role"
                        disabled={busy}
                        value={newRole}
                        options={roles}
                        onChange={setNewRole}
                      />
                    </span>
                  </label>
                  <div className="settings-row settings-row-action">
                    <button className="primary-button" disabled={busy}>
                      <Plus size={17} /> Create account
                    </button>
                  </div>
                </form>
              </details>
            </>
          )}
          {tab === "system" && (
            <>
              <p className="settings-lede">
                Version, encoder details and recent server events.
              </p>
              <dl className="server-facts settings-group">
                <div>
                  <dt>Version</dt>
                  <dd>{stats?.version ?? "—"}</dd>
                </div>
                <div>
                  <dt>Architecture</dt>
                  <dd>{stats?.architecture ?? "—"}</dd>
                </div>
                <div>
                  <dt>FFmpeg</dt>
                  <dd title={stats?.ffmpeg ?? undefined}>
                    {/version ([\w.]+)/.exec(stats?.ffmpeg || "")?.[1] ?? "—"}
                  </dd>
                </div>
              </dl>
              <Backups />
              <h3>Recent server events</h3>
              <EventLog lines={stats?.logs} />
            </>
          )}
          {["home", "playback", "metadata", "encoding"].includes(tab) &&
            dirty && (
              <div className="settings-save">
                <span>Unsaved changes</span>
                <button
                  className="primary-button"
                  disabled={busy || !dirty || !p || (user.is_admin && !c)}
                  onClick={() => void save()}
                >
                  Save changes
                </button>
              </div>
            )}
          <div className="settings-feedback" aria-live="polite">
            {busy ? (
              <span>
                <LoaderCircle size={16} className="spin" /> Working…
              </span>
            ) : error ? (
              <p role="alert" className="inline-error">
                {error}
              </p>
            ) : status ? (
              <span>
                <Check size={16} /> {status}
              </span>
            ) : null}
          </div>
        </section>
      </div>
    </main>
  );
}
