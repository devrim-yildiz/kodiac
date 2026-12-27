import { useEffect, useState } from "react";
import { ArrowLeft, Check, Play } from "lucide-react";
import { api } from "../api";
import type { Title } from "../types";
import { idPath, runtime, seriesName } from "../types";
import { useTitles } from "../titles";
import { OpticalArtwork } from "../aether/OpticalArtwork";
import { Lettering } from "./Lettering";
import { Loading, PlayIntentButton } from "./shared";

/** A film series: how far you are, what comes next and every part in the order it was released. */
export default function CollectionPage({
  id,
  title,
  items,
  busy,
  error,
  onBack,
  onRetry,
  onOpen,
  onPlay,
}: {
  id: string;
  title: string;
  items: Title[];
  busy: boolean;
  error: string;
  onBack: () => void;
  onRetry: () => void;
  onOpen: (item: Title) => void;
  onPlay: (item: Title) => void;
}) {
  const [missing, setMissing] = useState<{ title: string; date: string }[]>([]);
  useEffect(() => {
    const a = new AbortController();
    setMissing([]);
    api<{ items: typeof missing }>(
      `/api/v1/collections/${idPath(id)}/missing`,
      { signal: a.signal },
    )
      .then((r) => setMissing(r.items))
      .catch(() => {});
    return () => a.abort();
  }, [id]);
  const today = new Date().toISOString().slice(0, 10);
  const finished = useTitles((s) => s.finished);
  const seen = items.filter((t) => finished.has(t.id)).length;
  const next = items.find((t) => !finished.has(t.id)) || items[0];
  const part = items.indexOf(next) + 1;
  const years = items.flatMap((t) => t.year || []);
  const span = [...new Set([Math.min(...years), Math.max(...years)])];
  const cover = next?.backdrop_url
    ? next
    : items.find((t) => t.backdrop_url) || next;
  return (
    <section
      id="library"
      className="library-section content-width film-series"
      aria-busy={busy}
    >
      <header className="film-series-head">
        {cover?.backdrop_url && (
          <OpticalArtwork
            className="film-series-art"
            src={`${cover.backdrop_url}?size=large`}
            info={cover.artwork?.backdrop}
            eager
          />
        )}
        <div className="film-series-shade" />
        <div className="film-series-copy">
          <button className="back-link" onClick={onBack}>
            <ArrowLeft size={16} /> Back to library
          </button>
          <h1>{seriesName(title)}</h1>
          {items.length > 0 && (
            <p>
              {[
                `${items.length} ${items.length === 1 ? "film" : "films"}`,
                years.length > 0 && span.join(" to "),
                runtime(
                  items.reduce((sum, t) => sum + (t.runtime_seconds || 0), 0),
                ),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
          {next && (
            <PlayIntentButton
              item={next}
              className="primary-button"
              aria-label={`Play ${next.title}`}
              onClick={() => onPlay(next)}
            >
              <Play size={18} fill="currentColor" />
              {!seen
                ? "Start with part 1"
                : seen === items.length
                  ? "Watch again from part 1"
                  : `Continue with part ${part}`}
            </PlayIntentButton>
          )}
          {items.length > 0 && (
            <div className="film-series-progress">
              <span aria-hidden="true">
                {items.map((t) => (
                  <i key={t.id} data-seen={finished.has(t.id) || undefined} />
                ))}
              </span>
              {seen} of {items.length} watched
            </div>
          )}
        </div>
      </header>
      {error ? (
        <div className="error-banner" role="alert">
          {error}
          <button onClick={onRetry}>Try again</button>
        </div>
      ) : busy && !items.length ? (
        <Loading />
      ) : (
        <ol className="film-parts">
          {items.map((item, n) => (
            <li key={item.id}>
              <button
                aria-label={`Part ${n + 1}: ${item.title}${finished.has(item.id) ? ", watched" : ""}`}
                onClick={() => onOpen(item)}
              >
                <span className="film-part-art">
                  <OpticalArtwork
                    src={item.backdrop_url || item.poster_url}
                    info={
                      item.backdrop_url
                        ? item.artwork?.backdrop
                        : item.artwork?.poster
                    }
                    title={item.title}
                    eager={n < 4}
                  />
                  <b aria-hidden="true">{n + 1}</b>
                  <span className="film-part-name">
                    <Lettering item={item} />
                  </span>
                  {finished.has(item.id) && (
                    <span className="film-part-seen">
                      <Check size={16} strokeWidth={3} />
                    </span>
                  )}
                </span>
                <strong>{item.title}</strong>
                <small>
                  {[item.year, runtime(item.runtime_seconds)]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </button>
            </li>
          ))}
        </ol>
      )}
      {items.length > 0 && missing.length > 0 && (
        <div className="film-missing">
          <h2>Not in your library</h2>
          <ul>
            {missing.map((film) => (
              <li key={film.date + film.title}>
                <strong>{film.title}</strong>
                <small>
                  {film.date > today
                    ? `Comes out ${new Date(film.date).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" })}`
                    : film.date.slice(0, 4)}
                </small>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
