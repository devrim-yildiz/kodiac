import { useEffect, useState } from "react";
import { api, message } from "../api";
import { episodeCode, idPath } from "../types";
import { useSession } from "../store";

interface Rule {
  scope: "global" | "genre" | "series";
  scope_key: string;
  audio_language: string | null;
  subtitle_mode: string | null;
  subtitle_language: string | null;
  night_mode: boolean | null;
  origin: "explicit" | "learned";
  title: string | null;
}
interface Rules {
  defaults: { subtitle_mode: string; night_mode: boolean };
  items: Rule[];
}
const modes: [string, string, string][] = [
  [
    "auto_smart",
    "Automatic",
    "Full subtitles for audio in another language, signs and songs only otherwise.",
  ],
  ["always_full", "Always on", "Full subtitles whenever a track exists."],
  ["signs_only", "Signs only", "Only signs, songs and forced passages."],
  ["off", "Off", "No subtitles unless you turn them on in the player."],
];
const languageName: Record<string, string> = {
  deu: "German",
  eng: "English",
  jpn: "Japanese",
  fra: "French",
  spa: "Spanish",
  ita: "Italian",
};
function describe(rule: Rule) {
  const parts: string[] = [];
  if (rule.audio_language)
    parts.push(
      `${languageName[rule.audio_language] || rule.audio_language.toUpperCase()} audio`,
    );
  const mode = modes.find(([id]) => id === rule.subtitle_mode);
  if (mode) parts.push(`Subtitles ${mode[1].toLowerCase()}`);
  if (rule.night_mode != null)
    parts.push(rule.night_mode ? "Night mode" : "Studio Original");
  return parts.join(" · ") || "No changes";
}

/**
 * Subtitle behaviour, default sound and remembered series for the active profile.
 * Changes are saved as they are made; there is nothing to confirm.
 */
export function AutopilotSettings() {
  const profileId = useSession((s) => s.profileId);
  const profile = useSession((s) =>
    s.profiles.find((p) => p.id === s.profileId),
  );
  const [rules, setRules] = useState<Rules | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const path = `/api/v1/profiles/${idPath(profileId)}/playback-rules`;
  useEffect(() => {
    if (!profileId) return;
    const controller = new AbortController();
    setRules(null);
    api<Rules>(path, { signal: controller.signal })
      .then(setRules)
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e));
      });
    return () => controller.abort();
  }, [path, profileId]);
  const global = rules?.items.find((rule) => rule.scope === "global");
  const save = (change: Partial<Rule>) => {
    setError("");
    setStatus("");
    api<Rules>(path, {
      method: "PUT",
      body: JSON.stringify({
        scope: "global",
        audio_language: global?.audio_language ?? null,
        subtitle_mode: global?.subtitle_mode ?? null,
        subtitle_language: global?.subtitle_language ?? null,
        night_mode: global?.night_mode ?? null,
        ...change,
      }),
    })
      .then((next) => {
        setRules(next);
        setStatus("Saved.");
      })
      .catch((e) => setError(message(e)));
  };
  const forget = (rule: Rule) => {
    setError("");
    api(
      `${path}?scope=${rule.scope}&scope_key=${encodeURIComponent(rule.scope_key)}`,
      { method: "DELETE" },
    )
      .then(() => api<Rules>(path))
      .then((next) => {
        setRules(next);
        setStatus(`Forgot ${rule.title || "the rule"}.`);
      })
      .catch((e) => setError(message(e)));
  };
  const mode = rules?.defaults.subtitle_mode || "auto_smart";
  const remembered =
    rules?.items.filter((rule) => rule.scope !== "global") || [];
  return (
    <section className="autopilot-settings" aria-label="Autopilot">
      <h3>Autopilot{profile ? ` for ${profile.name}` : ""}</h3>
      <div className="settings-group">
        <label className="settings-row">
          <span className="settings-row-text">
            <strong>Subtitles</strong>
            <span className="field-hint">
              {modes.find(([id]) => id === mode)?.[2]}
            </span>
          </span>
          <span className="settings-row-control">
            <select
              aria-label="Subtitle behaviour"
              disabled={!rules}
              value={mode}
              onChange={(e) => save({ subtitle_mode: e.target.value })}
            >
              {modes.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </span>
        </label>
        <label className="settings-row">
          <span className="settings-row-text">
            <strong>Night mode by default</strong>
            <span className="field-hint">
              Lifts dialogue and evens out loud scenes. The picture is never
              re-encoded for it.
            </span>
          </span>
          <span className="settings-row-control">
            <input
              type="checkbox"
              className="switch"
              disabled={!rules}
              checked={Boolean(rules?.defaults.night_mode)}
              onChange={(e) => save({ night_mode: e.target.checked })}
            />
          </span>
        </label>
      </div>
      <h3>Remembered choices</h3>
      {remembered.length ? (
        <div className="settings-group">
          {remembered.map((rule) => (
            <div
              className="settings-row"
              key={`${rule.scope}:${rule.scope_key}`}
            >
              <span className="settings-row-text">
                <strong>
                  {rule.title ||
                    (rule.scope_key === "anime"
                      ? "Anime"
                      : `Genre ${rule.scope_key}`)}
                </strong>
                <span className="field-hint">{describe(rule)}</span>
              </span>
              <button
                className="text-button"
                onClick={() => forget(rule)}
                aria-label={`Forget choices for ${rule.title || rule.scope_key}`}
              >
                Forget
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p className="field-hint">
          When you change audio or subtitles while watching a series, Kodiac
          keeps that choice for its next episodes. Nothing is remembered yet.
        </p>
      )}
      <p role="status" className="field-hint">
        {status}
      </p>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

interface Hints {
  empty: {
    id: string;
    title: string;
    series: string | null;
    season: number | null;
    episode: number | null;
  }[];
  container: {
    counts: Record<string, number>;
    pending: number;
    items: { id: string; title: string; status: string; detail: string }[];
  };
  subtitles: { roles: Record<string, number>; pending: number };
  artwork: Record<string, number>;
}
const containerLabel: Record<string, string> = {
  moov_at_end: "MP4 index at the end of the file",
  mkv_no_cues: "Matroska without a seek index",
};

/** Administrator view of the read-only container diagnosis and analysis progress. */
export function LibraryHints() {
  const [hints, setHints] = useState<Hints | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api<Hints>("/api/v1/settings/library-hints", { signal: controller.signal })
      .then(setHints)
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e));
      });
    return () => controller.abort();
  }, []);
  if (error)
    return (
      <p className="inline-error" role="alert">
        Library hints could not load: {error}
      </p>
    );
  if (!hints) return null;
  const attention = hints.container.items;
  const analysed = Object.values(hints.subtitles.roles).reduce(
    (a, b) => a + b,
    0,
  );
  return (
    <section className="library-hints" aria-label="Library hints">
      {hints.empty?.length > 0 && (
        <>
          <h3>Cannot be played</h3>
          <div className="settings-group">
            <details className="settings-details empty-files">
              <summary>
                {hints.empty.length === 1
                  ? "1 file is empty"
                  : `${hints.empty.length} files are empty`}
              </summary>
              <p className="field-hint">
                They have a name but 0 bytes, usually because copying broke off.
                Copy them again and scan the library.
              </p>
              <ul className="hint-list">
                {hints.empty.map((item) => (
                  <li key={item.id}>
                    <strong>{item.series || item.title}</strong>
                    <span>
                      {item.series
                        ? `${episodeCode(item.season, item.episode)} · ${item.title}`
                        : "Movie"}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          </div>
        </>
      )}
      <h3>Library hints</h3>
      <div className="settings-group">
        <div className="settings-row">
          <span className="settings-row-text">
            <strong>
              {attention.length
                ? `${attention.length} ${attention.length === 1 ? "file starts or seeks" : "files start or seek"} slower than necessary`
                : "No container problems found"}
            </strong>
            <span className="field-hint">
              {hints.container.counts.ok ?? 0} files checked fine ·{" "}
              {hints.container.pending} waiting · {analysed} subtitle tracks
              classified · {hints.artwork.ready ?? 0} artwork palettes
            </span>
          </span>
        </div>
        {attention.length > 0 && (
          <details className="settings-details">
            <summary>Affected titles</summary>
            <ul className="hint-list">
              {attention.map((item) => (
                <li key={item.id}>
                  <strong>{item.title}</strong>
                  <span>{containerLabel[item.status] || item.status}</span>
                </li>
              ))}
            </ul>
            <p className="field-hint">
              Kodiac never rewrites your files. Remuxing these outside Kodiac
              (MP4 with faststart, Matroska with cues) makes them start and seek
              faster.
            </p>
          </details>
        )}
      </div>
    </section>
  );
}
