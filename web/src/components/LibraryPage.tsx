import { Lettering } from "./Lettering";
import { useMemo, useRef } from "react";
import {
  Dices,
  EyeOff,
  Info,
  LoaderCircle,
  Play,
  Search,
  X,
} from "lucide-react";
import type { Title } from "../types";
import { dailyPick, genreNames, today } from "../rows";
import type { Narrow } from "../rows";
import { Empty, Loading, Meta, PlayIntentButton, TitleCard } from "./shared";
import { ListButton } from "./TitleActions";
import { VirtualLibrary } from "./Library";
import { OpticalArtwork } from "../aether/OpticalArtwork";

const SORTS = [
  ["title", "Title: A–Z"],
  ["title-desc", "Title: Z–A"],
  ["year", "Year: newest first"],
  ["rating", "Rating: highest first"],
];
/** Fewer titles than this and a featured pick is just noise. */
const BAND_MINIMUM = 8;

/** A movie, series, anime or list page. The filters live in App, so Home and the library share one state. */
export function LibraryPage({
  heading,
  count,
  seed,
  items,
  filtered,
  query,
  onQuery,
  genre,
  onGenre,
  narrow,
  onNarrow,
  sort,
  onSort,
  busy,
  error,
  onRetry,
  ideas,
  onSurprise,
  onOpen,
  onPlay,
}: {
  heading: string;
  count: number;
  seed: string;
  items: Title[];
  filtered: Title[];
  query: string;
  onQuery: (query: string) => void;
  genre: string;
  onGenre: (genre: string) => void;
  narrow: Narrow;
  onNarrow: (narrow: Narrow) => void;
  sort: string;
  onSort: (sort: string) => void;
  busy: boolean;
  error: string;
  onRetry: () => void;
  /** Suggestions for a list that has little on it. */
  ideas: Title[];
  onSurprise: (() => void) | null;
  onOpen: (item: Title) => void;
  onPlay: (item: Title) => void;
}) {
  const search = useRef<HTMLInputElement>(null);
  // Counted over the whole library, so the chips stay put while searching.
  const chips = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items)
      for (const name of genreNames(item))
        counts.set(name, (counts.get(name) || 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [items]);
  const decades = useMemo(
    () =>
      [
        ...new Set(
          items.flatMap((t) => (t.year ? [Math.floor(t.year / 10) * 10] : [])),
        ),
      ].sort((a, b) => b - a),
    [items],
  );
  const narrowed = Object.values(narrow).some(Boolean);
  // Waits for the whole library so the pick does not change while pages arrive.
  const pick = useMemo(
    () =>
      busy
        ? undefined
        : dailyPick(
            // Unrated titles are given the benefit of the doubt.
            items.filter((t) => (t.rating ?? 7) >= 7),
            `${today()}:${seed}`,
          ),
    [items, busy, seed],
  );
  const band =
    !query.trim() && !genre && !narrowed && items.length >= BAND_MINIMUM
      ? pick
      : undefined;
  const blank = seed === "list:" && !busy && !items.length;
  const titleBlock = (
    <div className="page-heading">
      <div>
        <h1>{heading}</h1>
        <p>
          {narrowed || genre || query.trim()
            ? `${filtered.length.toLocaleString()} of ${count.toLocaleString()} titles`
            : `${count.toLocaleString()} titles`}
        </p>
      </div>
    </div>
  );
  return (
    <section
      id="library"
      className="library-section content-width"
      aria-busy={busy}
    >
      {band ? (
        <div className="library-band">
          <OpticalArtwork
            className="library-band-art"
            src={`${band.backdrop_url}?size=large`}
            info={band.artwork?.backdrop}
            eager
          />
          <div className="library-band-shade" />
          <div className="library-band-top">{titleBlock}</div>
          <div className="library-band-copy">
            <h2>
              <Lettering item={band} />
            </h2>
            <Meta item={band} />
            <div className="library-band-actions">
              <PlayIntentButton
                item={band}
                className="primary-button"
                aria-label={`Play ${band.title}`}
                onClick={() => onPlay(band)}
              >
                <Play size={18} fill="currentColor" /> Play
              </PlayIntentButton>
              <button
                className="glass-button"
                aria-label={`More info: ${band.title}`}
                onClick={() => onOpen(band)}
              >
                <Info size={18} /> More info
              </button>
            </div>
          </div>
        </div>
      ) : (
        titleBlock
      )}
      <div className="library-toolbar" hidden={blank}>
        <div className="toolbar-line">
          <label className="search-box">
            <Search size={18} />
            <input
              ref={search}
              aria-label="Search your library"
              placeholder="Search titles"
              value={query}
              onChange={(e) => onQuery(e.target.value)}
            />
            {query && (
              <button
                aria-label="Clear search"
                onClick={() => {
                  onQuery("");
                  search.current?.focus();
                }}
              >
                <X size={16} />
              </button>
            )}
          </label>
          <select
            className="sort-select"
            aria-label="Sort by"
            value={sort}
            onChange={(e) => onSort(e.target.value)}
          >
            {SORTS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          {decades.length > 1 && (
            <select
              className="sort-select"
              aria-label="Decade"
              value={narrow.decade}
              onChange={(e) => onNarrow({ ...narrow, decade: e.target.value })}
            >
              <option value="">Any year</option>
              {decades.map((n) => (
                <option key={n} value={n}>
                  {n}s
                </option>
              ))}
            </select>
          )}
          {items.some((t) => t.kind === "movie") && (
            <select
              className="sort-select"
              aria-label="Length"
              value={narrow.length}
              onChange={(e) =>
                onNarrow({
                  ...narrow,
                  length: e.target.value as Narrow["length"],
                })
              }
            >
              <option value="">Any length</option>
              <option value="short">Under 1½ hours</option>
              <option value="medium">1½ to 2 hours</option>
              <option value="long">Over 2 hours</option>
            </select>
          )}
          <button
            className="surprise-button filter-toggle"
            aria-label="Unwatched"
            aria-pressed={narrow.unwatched}
            onClick={() =>
              onNarrow({ ...narrow, unwatched: !narrow.unwatched })
            }
          >
            <EyeOff size={18} /> <span>Unwatched</span>
          </button>
          {onSurprise && (
            <button
              className="surprise-button"
              aria-label="Surprise me"
              onClick={onSurprise}
            >
              <Dices size={18} /> <span>Surprise me</span>
            </button>
          )}
        </div>
        <div className="genre-chips" role="group" aria-label="Genre">
          <button
            type="button"
            aria-pressed={!genre}
            onClick={() => onGenre("")}
          >
            All
          </button>
          {chips.map(([name]) => (
            <button
              type="button"
              key={name}
              aria-pressed={genre === name}
              onClick={() => onGenre(name)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <div className="inline-error" role="alert">
          {error}
          <button onClick={onRetry}>Try again</button>
        </div>
      )}
      {busy && !items.length ? (
        <Loading />
      ) : blank ? (
        <Empty title="Your list is empty">
          Tap the plus on any title and it waits for you here.
        </Empty>
      ) : (
        <VirtualLibrary items={filtered} onOpen={onOpen} />
      )}
      {/* A short list still has room for ideas. */}
      {seed === "list:" && !busy && items.length < 6 && ideas.length > 0 && (
        <div className="list-ideas">
          <h2>{blank ? "Something to start with" : "More to add"}</h2>
          <div>
            {ideas.map((t) => (
              <div key={t.id}>
                <TitleCard item={t} onOpen={onOpen} />
                <ListButton item={t} />
              </div>
            ))}
          </div>
        </div>
      )}
      {busy && items.length > 0 && (
        <div className="catalog-loading" role="status">
          <LoaderCircle size={14} className="spin" /> Loading remaining titles…
        </div>
      )}
    </section>
  );
}
