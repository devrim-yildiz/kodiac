import * as Dialog from "@radix-ui/react-dialog";
import {
  BookmarkCheck,
  BookmarkPlus,
  Check,
  LoaderCircle,
  Play,
  Search,
  Star,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { aborted, api, message } from "../api";
import type { Title } from "../types";
import { TrailerButton } from "./Immersion";
import type { Experience } from "./Immersion";
import { Select } from "./Select";
import { Empty } from "./shared";
import "../discover.css";

/** A title from TMDB, whether it is here or not. */
interface Found {
  tmdb_id: number;
  kind: "movie" | "show";
  title: string;
  year: number | null;
  overview?: string;
  rating?: number | null;
  poster: string | null;
  backdrop?: string | null;
  library_id: string | null;
  wished: boolean;
  /** Only on the wish list. */
  by?: string;
  mine?: boolean;
}
interface Details extends Found {
  genres: string[];
  cast: string[];
  runtime_minutes: number | null;
  seasons: number | null;
  trailer_key: string | null;
}
const keyOf = (t: Found) => `${t.kind}/${t.tmdb_id}`;
const picture = (name?: string | null, size = "w342") =>
  name ? `/api/v1/discover/picture/${size}/${name}` : undefined;

const kinds = [
  ["movie", "Movies"],
  ["show", "Series"],
  ["anime", "Anime"],
] as const;
const sorts = [
  ["trending", "Trending now"],
  ["popular", "Most popular"],
  ["new", "New releases"],
  ["top", "Best rated"],
] as const;
// TMDB numbers its genres; films and series do not share them all.
const genres: Record<string, [string, string][]> = {
  movie: [
    ["28", "Action"],
    ["12", "Adventure"],
    ["16", "Animation"],
    ["35", "Comedy"],
    ["80", "Crime"],
    ["99", "Documentary"],
    ["18", "Drama"],
    ["10751", "Family"],
    ["14", "Fantasy"],
    ["36", "History"],
    ["27", "Horror"],
    ["10402", "Music"],
    ["9648", "Mystery"],
    ["10749", "Romance"],
    ["878", "Science fiction"],
    ["53", "Thriller"],
    ["10752", "War"],
    ["37", "Western"],
  ],
  show: [
    ["10759", "Action & adventure"],
    ["16", "Animation"],
    ["35", "Comedy"],
    ["80", "Crime"],
    ["99", "Documentary"],
    ["18", "Drama"],
    ["10751", "Family"],
    ["10762", "Kids"],
    ["9648", "Mystery"],
    ["10765", "Sci-fi & fantasy"],
    ["10768", "War & politics"],
    ["37", "Western"],
  ],
  anime: [
    ["10759", "Action & adventure"],
    ["35", "Comedy"],
    ["80", "Crime"],
    ["18", "Drama"],
    ["10751", "Family"],
    ["9648", "Mystery"],
    ["10765", "Sci-fi & fantasy"],
  ],
};

interface Browsing {
  view: "browse" | "wishes";
  kind: (typeof kinds)[number][0];
  sort: (typeof sorts)[number][0];
  genre: string;
  q: string;
  items: Found[];
  page: number;
  pages: number;
}
/** Outlives the page, so a look at a title leads back to the same spot. */
const useDiscover = create<Browsing>(() => ({
  view: "browse",
  kind: "movie",
  sort: "trending",
  genre: "",
  q: "",
  items: [],
  page: 0,
  pages: 1,
}));
const restart = (change: Partial<Browsing>) =>
  useDiscover.setState({ ...change, items: [], page: 0, pages: 1 });

function Card({ item, onOpen }: { item: Found; onOpen: () => void }) {
  return (
    <button
      className="find-card"
      aria-label={`Details for ${item.title}`}
      onClick={onOpen}
    >
      <span className="find-poster">
        {item.poster ? (
          <img src={picture(item.poster)} alt="" loading="lazy" />
        ) : (
          <b>{item.title}</b>
        )}
        {item.library_id ? (
          <em className="is-here">
            <Check size={13} /> In your library
          </em>
        ) : (
          item.wished && (
            <em>
              <BookmarkCheck size={13} /> On the wish list
            </em>
          )
        )}
      </span>
      <strong>{item.title}</strong>
      <small>
        {[
          item.year,
          item.kind === "movie" ? "Film" : "Series",
          item.by && `Wished by ${item.mine ? "you" : item.by}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </small>
    </button>
  );
}

function Sheet({
  item,
  onClose,
  onWish,
  onWatch,
}: {
  item: Found | null;
  onClose: () => void;
  onWish: (item: Found, wished: boolean) => Promise<void>;
  onWatch: (id: string) => void;
}) {
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const id = item && keyOf(item);
  useEffect(() => {
    setDetails(null);
    setError("");
    if (!id) return;
    const a = new AbortController();
    api<Details>(`/api/v1/discover/${id}`, { signal: a.signal })
      .then(setDetails)
      .catch((e) => {
        if (!aborted(e)) setError(message(e));
      });
    return () => a.abort();
  }, [id]);
  if (!item) return null;
  const backdrop = item.backdrop || details?.backdrop;
  const facts = [
    item.year,
    item.kind === "movie"
      ? details?.runtime_minutes && `${details.runtime_minutes} min`
      : details?.seasons &&
        `${details.seasons} ${details.seasons === 1 ? "season" : "seasons"}`,
    details?.genres.join(", "),
  ].filter(Boolean);
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="find-sheet" aria-describedby={undefined}>
          <Dialog.Close
            className="sheet-close icon-button"
            aria-label="Close details"
          >
            <X size={21} />
          </Dialog.Close>
          <div className="find-art">
            {backdrop && <img src={picture(backdrop, "w1280")} alt="" />}
          </div>
          <div className="find-body">
            <Dialog.Title>{item.title}</Dialog.Title>
            <p className="find-facts">
              {(item.rating || details?.rating) && (
                <b>
                  <Star size={14} fill="currentColor" />{" "}
                  {(item.rating || details!.rating!).toFixed(1)}
                </b>
              )}
              {facts.join(" · ")}
            </p>
            <div className="find-actions">
              {item.library_id ? (
                <button
                  className="primary-button"
                  onClick={() => onWatch(item.library_id!)}
                >
                  <Play size={18} fill="currentColor" /> Watch it here
                </button>
              ) : (
                <button
                  className={item.wished ? "glass-button" : "primary-button"}
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    setError("");
                    onWish(item, !item.wished)
                      .catch((e) => setError(message(e)))
                      .finally(() => setBusy(false));
                  }}
                >
                  {item.wished ? (
                    <>
                      <BookmarkCheck size={18} /> Remove from wish list
                    </>
                  ) : (
                    <>
                      <BookmarkPlus size={18} /> Add to wish list
                    </>
                  )}
                </button>
              )}
              {details && (
                <TrailerButton
                  title={item.title}
                  experience={
                    { trailer_key: details.trailer_key } as Experience
                  }
                />
              )}
            </div>
            {error && (
              <p className="inline-error" role="alert">
                {error}
              </p>
            )}
            <p className="find-plot">
              {item.overview || details?.overview || "No description yet."}
            </p>
            {!!details?.cast.length && (
              <p className="find-cast">
                <span>With</span> {details.cast.join(", ")}
              </p>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Films and series beyond the library, and the shared list of what people miss. */
export default function Discover({
  titles,
  onOpen,
}: {
  titles: Title[];
  onOpen: (title: Title) => void;
}) {
  const state = useDiscover();
  const { view, kind, sort, genre, q, items, page, pages } = state;
  const [wishes, setWishes] = useState<Found[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Found | null>(null);
  const [typed, setTyped] = useState(q);
  const [attempt, setAttempt] = useState(0);
  const end = useRef<HTMLDivElement>(null);
  const loadWishes = () =>
    api<{ items: Found[] }>("/api/v1/wishes").then((answer) =>
      setWishes(answer.items),
    );
  useEffect(() => {
    loadWishes().catch((e) => setError(message(e)));
  }, []);
  useEffect(() => {
    if (typed.trim() === q) return;
    const timer = setTimeout(() => restart({ q: typed.trim() }), 350);
    return () => clearTimeout(timer);
  }, [typed, q]);
  // Page 0 stands for "nothing yet": a new question asks for its first page at once.
  const [wanted, setWanted] = useState(1);
  const ask = page === 0 ? 1 : wanted;
  useEffect(() => {
    if (view !== "browse" || ask <= page) return;
    const a = new AbortController();
    setBusy(true);
    setError("");
    api<{ items: Found[]; pages: number }>(
      `/api/v1/discover?${new URLSearchParams({ kind, sort, q, page: String(ask), ...(genre && { genre }) })}`,
      { signal: a.signal },
    )
      .then((answer) => {
        const before = useDiscover.getState().items;
        // A chart can move between two pages.
        const known = new Set(before.map(keyOf));
        useDiscover.setState({
          items: [
            ...before,
            ...answer.items.filter((t) => !known.has(keyOf(t))),
          ],
          page: ask,
          pages: answer.pages,
        });
        setWanted(ask);
        setBusy(false);
      })
      .catch((e) => {
        if (aborted(e)) return;
        setError(message(e));
        setBusy(false);
      });
    return () => a.abort();
  }, [view, kind, sort, genre, q, ask, page, attempt]);
  const more = view === "browse" && page > 0 && page < pages && !busy && !error;
  useEffect(() => {
    if (!more || !end.current) return;
    const watch = new IntersectionObserver(
      ([entry]) => entry.isIntersecting && setWanted(page + 1),
      { rootMargin: "900px" },
    );
    watch.observe(end.current);
    return () => watch.disconnect();
  }, [more, page]);
  const wish = async (item: Found, wished: boolean) => {
    await api(`/api/v1/wishes/${keyOf(item)}`, {
      method: wished ? "PUT" : "DELETE",
    });
    useDiscover.setState((s) => ({
      items: s.items.map((t) =>
        keyOf(t) === keyOf(item) ? { ...t, wished } : t,
      ),
    }));
    setOpen((now) => now && { ...now, wished });
    await loadWishes();
  };
  const watch = (id: string) => {
    const title = titles.find((t) => t.id === id);
    setOpen(null);
    if (title) onOpen(title);
  };
  const shown = view === "browse" ? items : wishes || [];
  const arrived = wishes?.filter((t) => t.library_id).length;
  return (
    <div className="discover content-width">
      <header>
        <div>
          <h1>Discover</h1>
          <p>
            {view === "browse"
              ? "Films and series from everywhere. Is something missing here? Put it on the wish list."
              : "What everybody on this server would like to see. Kodiac does not download anything; whoever looks after the library adds the files."}
          </p>
        </div>
        <div className="choice" role="group" aria-label="View">
          <button
            aria-pressed={view === "browse"}
            onClick={() => useDiscover.setState({ view: "browse" })}
          >
            Browse
          </button>
          <button
            aria-pressed={view === "wishes"}
            onClick={() => useDiscover.setState({ view: "wishes" })}
          >
            Wish list{wishes?.length ? ` (${wishes.length})` : ""}
          </button>
        </div>
      </header>
      {view === "browse" && (
        <div className="discover-tools">
          <label className="search-box">
            <Search size={18} />
            <input
              type="search"
              aria-label="Search all films and series"
              placeholder="Search all films and series"
              maxLength={120}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
            {typed && (
              <button aria-label="Clear search" onClick={() => setTyped("")}>
                <X size={16} />
              </button>
            )}
          </label>
          {!q && (
            <>
              <div className="choice" role="group" aria-label="Kind">
                {kinds.map(([id, name]) => (
                  <button
                    key={id}
                    aria-pressed={kind === id}
                    onClick={() =>
                      kind !== id && restart({ kind: id, genre: "" })
                    }
                  >
                    {name}
                  </button>
                ))}
              </div>
              <Select
                label="Order"
                value={sort}
                options={sorts}
                onChange={(sort) => restart({ sort })}
              />
              <Select
                label="Genre"
                value={genre}
                options={[["", "All genres"], ...genres[kind]]}
                onChange={(genre) => restart({ genre })}
              />
            </>
          )}
        </div>
      )}
      {view === "wishes" && !!arrived && (
        <p className="find-arrived" role="status">
          <Check size={17} />
          {arrived === 1
            ? "One wish has arrived in the library."
            : `${arrived} wishes have arrived in the library.`}
        </p>
      )}
      <div className="find-grid">
        {shown.map((item) => (
          <Card key={keyOf(item)} item={item} onOpen={() => setOpen(item)} />
        ))}
      </div>
      {error ? (
        <Empty title="This could not load">
          {error}
          <button
            className="secondary-button"
            onClick={() => {
              setError("");
              setAttempt((n) => n + 1);
              void loadWishes().catch((e) => setError(message(e)));
            }}
          >
            Try again
          </button>
        </Empty>
      ) : view === "wishes" && wishes && !wishes.length ? (
        <Empty title="No wishes yet">
          Open a title under Browse and choose “Add to wish list”.
        </Empty>
      ) : view === "browse" && page > 0 && !items.length ? (
        <Empty title="Nothing found">Try another spelling or genre.</Empty>
      ) : (
        (busy || (view === "wishes" && !wishes)) && (
          <p className="find-busy" role="status">
            <LoaderCircle size={22} className="spin" /> Loading…
          </p>
        )
      )}
      <div ref={end} aria-hidden="true" />
      <Sheet
        item={open}
        onClose={() => setOpen(null)}
        onWish={wish}
        onWatch={watch}
      />
    </div>
  );
}
