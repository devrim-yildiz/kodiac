import { Select } from "./Select";
import { useEffect, useMemo, useRef, useState } from "react";
import { LoaderCircle, Search, X } from "lucide-react";
import { usePlayer } from "../store";
import type { Source, Title } from "../types";
import { formatTime, idPath } from "../types";
import { findLines, parseLines, spokenTracks } from "../player/lines";
import type { Line } from "../player/lines";
import { language } from "./PlayerMenu";

/** Find a scene by something that is said in it. Without words: what was just said. */
export function LineSearch({
  item,
  source,
  spoken,
  now,
  onSeek,
  onClose,
}: {
  item: Title;
  source: Source | null;
  /** Language of the sound, the likeliest language to remember a line in. */
  spoken?: string;
  now: number;
  onSeek: (seconds: number) => void;
  onClose: () => void;
}) {
  const tracks = spokenTracks(source);
  const chosen = usePlayer((s) => s.subtitleIndex);
  const [index, setIndex] = useState(() =>
    Number(
      (
        tracks.find((t) => t.Index === Number(chosen ?? NaN)) ||
        tracks.find((t) => t.Language === spoken) ||
        tracks[0]
      )?.Index,
    ),
  );
  const [lines, setLines] = useState<Line[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // The closing menu gives the focus back to its button first.
    const timer = setTimeout(() => input.current?.focus(), 150);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    const a = new AbortController();
    setLines(null);
    setFailed(false);
    fetch(`/api/v1/videos/${idPath(item.id)}/subtitles/${index}.vtt`, {
      signal: a.signal,
      credentials: "same-origin",
    })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error())))
      .then((vtt) => setLines(parseLines(vtt)))
      .catch(() => {
        if (!a.signal.aborted) setFailed(true);
      });
    return () => a.abort();
  }, [item.id, index]);
  const second = Math.floor(now);
  const shown = useMemo(
    () =>
      query.trim()
        ? findLines(lines || [], query)
        : (lines || []).filter((l) => l.at <= second).slice(-6),
    [lines, query, second],
  );
  return (
    <div
      className="line-search glass"
      role="dialog"
      aria-label="Find a line"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="line-search-head">
        <Search size={18} />
        <input
          ref={input}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Something they say"
          aria-label="Something they say"
        />
        {tracks.length > 1 && (
          <Select
            label="Language to search in"
            value={String(index)}
            options={tracks.map(
              (t) =>
                [
                  String(t.Index),
                  language(t.Language) +
                    (t.Title && t.Title !== language(t.Language)
                      ? ` · ${t.Title}`
                      : ""),
                ] as const,
            )}
            onChange={(value) => setIndex(Number(value))}
          />
        )}
        <button
          className="icon-button"
          aria-label="Close line search"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </div>
      <p className="line-search-note" role="status">
        {failed ? (
          "The subtitles of this title could not be read."
        ) : !lines ? (
          <>
            <LoaderCircle size={14} className="spin" />{" "}
            <span>
              Reading the subtitles once. A big film takes a few minutes; you
              can close this and come back.
            </span>
          </>
        ) : query.trim() ? (
          shown.length ? (
            `${shown.length} ${shown.length === 1 ? "scene" : "scenes"}`
          ) : (
            "Nobody says that here. Try fewer words."
          )
        ) : shown.length ? (
          "What was just said"
        ) : (
          "Type a few words and jump to the scene."
        )}
      </p>
      <ol>
        {shown.map((line) => (
          <li key={`${line.at}-${line.text}`}>
            <button onClick={() => onSeek(Math.max(0, line.at - 0.6))}>
              {query.trim() && (
                <img
                  src={`/api/v1/items/${idPath(item.id)}/frame?t=${Math.floor(line.at / 10) * 10}`}
                  alt=""
                  loading="lazy"
                  onError={(e) => {
                    e.currentTarget.style.visibility = "hidden";
                  }}
                />
              )}
              <span>{line.text}</span>
              <time>{formatTime(line.at)}</time>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
