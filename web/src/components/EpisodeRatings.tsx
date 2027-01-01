import { useEffect, useState } from "react";
import { Star } from "lucide-react";
import { api } from "../api";
import type { Title } from "../types";
import { episodeCode, idPath } from "../types";

interface Rated {
  id: string;
  season: number;
  episode: number;
  title: string;
  rating: number;
}
const level = (rating: number) =>
  rating >= 9 ? 5 : rating >= 8.5 ? 4 : rating >= 8 ? 3 : rating >= 7 ? 2 : 1;
const LEVELS = ["Below 7", "7 and up", "8 and up", "8.5 and up", "9 and up"];
/** Every episode as a coloured field: strong seasons and the best episodes at one glance. */
export function EpisodeRatings({
  show,
  onPick,
}: {
  show: Title;
  onPick: (season: number, id: string) => void;
}) {
  const [items, setItems] = useState<Rated[]>([]);
  useEffect(() => {
    const a = new AbortController();
    setItems([]);
    api<{ items: Rated[] }>(`/api/v1/shows/${idPath(show.id)}/ratings`, {
      signal: a.signal,
    })
      .then((r) => setItems(r.items))
      .catch(() => {});
    return () => a.abort();
  }, [show.id]);
  // Some series only carry one rating for everything, which says nothing here.
  if (new Set(items.map((e) => e.rating)).size < 4) return null;
  const seasons = [...new Set(items.map((e) => e.season))];
  const best = [...items].sort((a, b) => b.rating - a.rating).slice(0, 3);
  const name = (e: Rated) =>
    `${episodeCode(e.season, e.episode)} · ${e.title}, rated ${e.rating.toFixed(1)}`;
  return (
    <section className="episode-ratings content-width">
      <h2>Every episode, rated</h2>
      <ol className="best-episodes" aria-label="Best episodes">
        {best.map((e) => (
          <li key={e.id}>
            <button onClick={() => onPick(e.season, e.id)}>
              <b>
                <Star size={15} fill="currentColor" aria-hidden="true" />{" "}
                {e.rating.toFixed(1)}
              </b>
              <span>
                <strong>{e.title}</strong>
                <small>{episodeCode(e.season, e.episode)}</small>
              </span>
            </button>
          </li>
        ))}
      </ol>
      {seasons.map((season) => (
        <div className="rating-row" key={season}>
          <h3>{season === 0 ? "Specials" : `Season ${season}`}</h3>
          <div>
            {items
              .filter((e) => e.season === season)
              .map((e) => (
                <button
                  key={e.id}
                  data-level={level(e.rating)}
                  title={name(e)}
                  aria-label={name(e)}
                  onClick={() => onPick(e.season, e.id)}
                >
                  {e.rating.toFixed(1)}
                </button>
              ))}
          </div>
        </div>
      ))}
      <p className="rating-key" aria-hidden="true">
        {LEVELS.map((text, n) => (
          <span key={text}>
            <i data-level={n + 1} /> {text}
          </span>
        ))}
      </p>
    </section>
  );
}
