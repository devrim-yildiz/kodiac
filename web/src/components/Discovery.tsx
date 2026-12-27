import { nearest } from "../spatial";
import { seriesName } from "../types";
import { Lettering } from "./Lettering";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowUpRight,
  ChartColumn,
  ChevronLeft,
  ChevronRight,
  Dices,
  History,
  Info,
  ListVideo,
  Pause,
  Play,
  Search,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { api, message } from "../api";
import type { Title } from "../types";
import {
  card,
  hiRes,
  Meta,
  PlayIntentButton,
  ScrollRow,
  TitleCard,
} from "./shared";
import type { Row } from "../rows";
import { useTitles } from "../titles";
import { wish } from "../wish";
import { previewsWelcome } from "../prefs";
import { usePreview } from "../preview";
import { usePlayer } from "../store";
import { episodeCode } from "../types";
import { ListButton } from "./TitleActions";
import { Clip } from "./PreviewCard";
import { OpticalArtwork } from "../aether/OpticalArtwork";
export interface Hub {
  recently_added: Title[];
  top_rated: Title[];
  top_ten: Title[];
  my_list: Title[];
  trending_shows: Title[];
  continue_watching: Title[];
  because_you_watched: Title[];
  because_title: string | null;
  collections: { id: string; title: string; items: Title[]; total: number }[];
}
export function Shelf({
  title,
  items,
  onOpen,
  ranked = false,
}: {
  title: string;
  items: Title[];
  onOpen: (t: Title) => void;
  ranked?: boolean;
}) {
  if (!items.length) return null;
  return (
    <ScrollRow
      title={title}
      className="curated-section"
      trackClass={`cinematic-shelf ${ranked ? "is-ranked" : ""}`}
    >
      {items.map((t, index) =>
        ranked ? (
          <div className="ranked-title" key={t.id}>
            <span className="rank-number" aria-hidden="true">
              {index + 1}
            </span>
            <TitleCard item={t} onOpen={onOpen} />
          </div>
        ) : (
          <TitleCard key={t.id} item={t} onOpen={onOpen} />
        ),
      )}
    </ScrollRow>
  );
}
const SLIDE_MS = 9000;
/** How far a slide is from the one in the middle, the short way around. */
const offsetOf = (n: number, index: number, length: number) => {
  const half = Math.floor(length / 2);
  return ((n - index + length + half) % length) - half;
};
/**
 * The wide opening picture on Home: a handful of suggestions per day, never what is already
 * in progress. The slides lie side by side and follow the finger or the mouse. It moves on by
 * itself unless someone reads, points, focuses or asked for calm.
 */
export function Billboard({
  items,
  onPlay,
  onOpen,
  onMood,
}: {
  items: Title[];
  onPlay: (t: Title) => void;
  onOpen: (t: Title) => void;
  /** Tells Home which picture is showing, so the page can take its colour. */
  onMood: (t: Title) => void;
}) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const [clip, setClip] = useState(false);
  const [moving, setMoving] = useState(false);
  const [muted, setMuted] = useState(true);
  // The neighbours' pictures wait until the first one had the line for itself.
  const [neighbours, setNeighbours] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; at: number; moved: boolean } | null>(null);
  const playing = usePlayer((s) => s.expanded);
  const dialog = usePreview((s) => Boolean(s.item));
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const at = index % items.length;
  const item = items[at];
  const before = useRef(at);
  const go = (n: number) => setIndex((n + items.length) % items.length);
  useEffect(() => {
    before.current = at;
  }, [at]);
  useEffect(() => {
    const timer = setTimeout(() => setNeighbours(true), 1500);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => onMood(item), [item.id]);
  const stopped =
    paused || held || moving || playing || dialog || calm || items.length < 2;
  useEffect(() => {
    if (stopped) return;
    const timer = setInterval(() => {
      if (!document.hidden && window.scrollY < innerHeight / 2) go(index + 1);
    }, SLIDE_MS);
    return () => clearInterval(timer);
  }, [index, stopped]);
  useEffect(() => {
    setClip(false);
    setMoving(false);
    if (playing || paused || !previewsWelcome()) return;
    const timer = setTimeout(() => {
      if (window.scrollY < innerHeight / 3 && !document.hidden) setClip(true);
    }, 3200);
    return () => clearTimeout(timer);
  }, [item.id, playing, paused]);
  useEffect(() => {
    // A scene nobody sees must not keep an encoder busy.
    if (!clip) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.intersectionRatio < 0.25) setClip(false);
      },
      { threshold: [0.25] },
    );
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, [clip]);
  useEffect(() => {
    if (!clip) setMoving(false);
  }, [clip]);
  const release = (x: number | null) => {
    const start = drag.current;
    const node = root.current;
    drag.current = null;
    if (!start?.moved || !node) return;
    node.classList.remove("is-dragging");
    node.style.removeProperty("--drag");
    if (x === null) return;
    const distance = x - start.x;
    const flick = Math.abs(distance) > 30 && performance.now() - start.at < 260;
    if (flick || Math.abs(distance) > node.clientWidth * 0.18)
      go(at + (distance < 0 ? 1 : -1));
  };
  return (
    <div
      ref={root}
      className={`billboard ${moving ? "is-moving" : ""}`}
      role="region"
      aria-roledescription="carousel"
      aria-label="Today’s picks"
      onFocus={() => setHeld(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setHeld(false);
      }}
      onPointerDown={(e) => {
        if (
          items.length < 2 ||
          e.button !== 0 ||
          (e.target as Element).closest("button")
        )
          return;
        drag.current = { x: e.clientX, at: performance.now(), moved: false };
      }}
      onPointerMove={(e) => {
        const start = drag.current;
        if (!start) return;
        const distance = e.clientX - start.x;
        if (!start.moved) {
          if (Math.abs(distance) < 8) return;
          start.moved = true;
          setNeighbours(true);
          e.currentTarget.setPointerCapture(e.pointerId);
          e.currentTarget.classList.add("is-dragging");
        }
        e.currentTarget.style.setProperty("--drag", `${distance}px`);
      }}
      onPointerUp={(e) => release(e.clientX)}
      onPointerCancel={() => release(null)}
    >
      {items.map((t, n) => {
        const offset = offsetOf(n, at, items.length);
        const jumps =
          Math.abs(offset - offsetOf(n, before.current, items.length)) > 1;
        const current = offset === 0;
        return (
          <div
            key={t.id}
            className={`billboard-slide ${t.title.length > 20 ? "is-long" : ""} ${jumps ? "is-jumping" : ""}`}
            style={{ "--offset": offset } as CSSProperties}
            data-current={current || undefined}
            aria-hidden={!current}
            inert={!current}
          >
            {(current || (neighbours && Math.abs(offset) < 2)) && (
              <OpticalArtwork
                className="billboard-art"
                src={hiRes(t.backdrop_url)}
                info={t.artwork?.backdrop}
                eager
              />
            )}
            {current && clip && (
              <Clip
                id={t.id}
                muted={muted}
                onPlaying={() => setMoving(true)}
                onEnded={() => {
                  setClip(false);
                  if (items.length > 1 && !paused) go(at + 1);
                }}
              />
            )}
            <div className="billboard-shade" />
            <div className="billboard-copy">
              <p className="eyebrow">Today’s pick for you</p>
              <h2>
                <Lettering item={t} />
              </h2>
              <Meta item={t} />
              <p className="billboard-overview">{t.overview}</p>
              <div className="billboard-actions">
                <PlayIntentButton
                  item={t}
                  className="primary-button"
                  aria-label={`Play ${t.title}`}
                  onClick={() => onPlay(t)}
                >
                  <Play size={18} fill="currentColor" /> Play
                </PlayIntentButton>
                <button
                  className="glass-button"
                  aria-label={`More info: ${t.title}`}
                  onClick={() => onOpen(t)}
                >
                  <Info size={18} /> More info
                </button>
                <ListButton item={t} />
              </div>
            </div>
          </div>
        );
      })}
      <div className="billboard-controls">
        {moving && (
          <button
            className="round-button"
            aria-label={muted ? "Turn sound on" : "Turn sound off"}
            onClick={() => setMuted((m) => !m)}
          >
            {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
          </button>
        )}
        {items.length > 1 && (
          <>
            <button
              className="round-button"
              aria-label={paused ? "Resume slideshow" : "Pause slideshow"}
              onClick={() => setPaused((p) => !p)}
            >
              {paused ? <Play size={16} /> : <Pause size={16} />}
            </button>
            <button
              className="round-button billboard-step"
              aria-label="Previous pick"
              onClick={() => go(at - 1)}
            >
              <ChevronLeft size={21} />
            </button>
            <div className="billboard-dots">
              {items.map((t, n) => (
                <button
                  key={t.id}
                  aria-label={`Show ${t.title}`}
                  aria-current={n === at || undefined}
                  onClick={() => go(n)}
                >
                  <span
                    className={stopped ? "" : "is-running"}
                    style={{ animationDuration: `${SLIDE_MS}ms` }}
                  />
                </button>
              ))}
            </div>
            <button
              className="round-button billboard-step"
              aria-label="Next pick"
              onClick={() => go(at + 1)}
            >
              <ChevronRight size={21} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
/** Catalog shelves below the chosen Home rows; at most six, so all render at once. */
export function DiscoveryRows({
  rows,
  onOpen,
}: {
  rows: Row[];
  onOpen: (t: Title) => void;
}) {
  return rows.map((row) => (
    <Shelf key={row.id} title={row.title} items={row.items} onOpen={onOpen} />
  ));
}
export function Curated({
  hub,
  section,
  onOpen,
  onCollection,
}: {
  hub: Hub;
  section: string;
  onOpen: (t: Title) => void;
  onCollection: (c: { id: string; title: string }) => void;
}) {
  // One film of a TMDB series is no collection yet; its page is still linked from the film.
  const collections = hub.collections.filter(
    (c) => !c.id.startsWith("tmdb:") || (c.total ?? c.items.length) > 1,
  );
  if (section === "collections")
    return collections.length ? (
      <ScrollRow
        title="Collections"
        className="collections-section"
        trackClass="collection-shelf"
      >
        {collections.map((c) => (
          <button
            key={c.id}
            className="collection-card"
            onClick={() => onCollection(c)}
          >
            <div className="collection-art">
              {c.items.slice(0, 3).map((t) => (
                <OpticalArtwork
                  key={t.id}
                  src={card(t.poster_url)}
                  info={t.artwork?.poster}
                  title={t.title}
                />
              ))}
            </div>
            <h3>{seriesName(c.title)}</h3>
            <p>
              {c.total ?? c.items.length}{" "}
              {(c.total ?? c.items.length) === 1 ? "movie" : "movies"}
            </p>
          </button>
        ))}
      </ScrollRow>
    ) : null;
  const rows: Record<string, { title: string; items: Title[] }> = {
    recent: {
      title: "Recently added",
      items: hub.recently_added.filter((t) => t.kind !== "episode"),
    },
    top: { title: "Top rated", items: hub.top_rated },
    topten: { title: "Top 10 at home", items: hub.top_ten.slice(0, 10) },
    mylist: { title: "My List", items: hub.my_list },
    series: { title: "Unwatched series", items: hub.trending_shows },
    recommended: {
      title: hub.because_title
        ? `Because you watched ${hub.because_title}`
        : "Recommended for you",
      items: hub.because_you_watched,
    },
  };
  const row = rows[section];
  return row ? (
    <Shelf
      title={row.title}
      items={row.items}
      onOpen={onOpen}
      ranked={section === "topten"}
    />
  ) : null;
}
interface Results {
  episodes?: Title[];
  titles: Title[];
  people: { name: string }[];
  franchises: { id: string; title: string }[];
}
/** Shown as posters side by side. */
const TILES = new Set(["Your wish", "Titles", "Popular at home"]);
const WISHES = [
  "Funny and short",
  "Fun for the family",
  "Horror from the 80s",
  "Best animation",
  "Unwatched action",
  "Something under 90 minutes",
];
const RECENT_KEY = "kodiac-recent-searches";
export function CommandPalette({
  open,
  onClose,
  onOpen,
  hub,
  onCollection,
  onShortcut,
  name,
  titles,
}: {
  open: boolean;
  onClose: () => void;
  onOpen: (t: Title) => void;
  hub: Hub | null;
  /** The whole library, for wishes such as "funny 90s". */
  titles: Title[];
  /** Opens straight at one person. */
  name: string;
  onShortcut: (name: "surprise" | "list" | "statistics") => void;
  onCollection: (c: { id: string; title: string }) => void;
}) {
  const [q, setQ] = useState(""),
    [r, setR] = useState<Results>({ titles: [], people: [], franchises: [] }),
    [index, setIndex] = useState(0),
    [error, setError] = useState(""),
    [person, setPerson] = useState<{
      photo?: boolean;
      name: string;
      bio: string;
      items: Title[];
    } | null>(null);
  useEffect(() => {
    setIndex(0);
    if (!q.trim()) {
      setR({ titles: [], people: [], franchises: [] });
      return;
    }
    const a = new AbortController();
    api<Results>(`/api/v1/search?q=${encodeURIComponent(q)}`, {
      signal: a.signal,
    })
      .then((v) => {
        if (a.signal.aborted) return;
        setR(v);
        setError("");
      })
      .catch((e) => {
        if (!a.signal.aborted) setError(message(e));
      });
    return () => a.abort();
  }, [q]);
  useEffect(() => {
    if (!open) {
      setQ("");
      setPerson(null);
      setError("");
    }
  }, [open]);
  const showPerson = (name: string) =>
    void api<NonNullable<typeof person>>(
      `/api/v1/people/${encodeURIComponent(name)}`,
    )
      .then(setPerson)
      .catch((e) => setError(message(e)));
  useEffect(() => {
    if (open && name) showPerson(name);
  }, [open, name]);
  const [recent, setRecent] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
      return Array.isArray(saved) ? saved.map(String).slice(0, 5) : [];
    } catch {
      return [];
    }
  });
  const remember = () => {
    const words = q.trim();
    if (words.length < 2) return;
    const next = [words, ...recent.filter((x) => x !== words)].slice(0, 5);
    setRecent(next);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
      /* private browsing */
    }
  };
  const finished = useTitles((s) => s.finished);
  const wished = useMemo(
    () => (open ? wish(q, titles, finished) : []),
    [open, q, titles, finished],
  );
  const shortcut = (name: Parameters<typeof onShortcut>[0]) => () => {
    onClose();
    onShortcut(name);
  };
  const shortcuts = [
    {
      label: "Surprise me",
      group: "Quick start",
      note: "Something you have not seen yet",
      icon: <Dices size={20} />,
      run: shortcut("surprise"),
    },
    {
      label: "My List",
      group: "Quick start",
      note: "Everything you saved for later",
      icon: <ListVideo size={20} />,
      run: shortcut("list"),
    },
    {
      label: "Your statistics",
      group: "Quick start",
      note: "Hours, genres and streaks",
      icon: <ChartColumn size={20} />,
      run: shortcut("statistics"),
    },
    ...recent.map((words) => ({
      label: words,
      group: "Recent searches",
      note: "Search again",
      icon: <History size={20} />,
      run: () => setQ(words),
    })),
  ];
  const actions: {
    label: string;
    group: string;
    note?: string;
    t?: Title;
    icon?: ReactNode;
    run: () => void;
  }[] = [
    ...(q.trim() ? [] : shortcuts),
    ...(q.trim() ? [] : WISHES)
      .filter((text) => wish(text, titles, finished).length)
      .map((text) => ({
        label: text,
        group: "Or say what you feel like",
        run: () => {
          setQ(text);
          document
            .querySelector<HTMLInputElement>(".spotlight-input input")
            ?.focus();
        },
      })),
    ...(q.trim() ? [] : (hub?.top_ten ?? []).slice(0, 6)).map((t) => ({
      label: t.title,
      group: "Popular at home",
      t,
      run: () => {
        onOpen(t);
        onClose();
      },
    })),
    ...wished.map((t) => ({
      label: t.title,
      group: "Your wish",
      t,
      run: () => {
        onOpen(t);
        onClose();
      },
    })),
    ...r.titles.map((t) => ({
      label: t.title,
      group: "Titles",
      t,
      run: () => {
        onOpen(t);
        onClose();
      },
    })),
    ...(r.episodes || []).map((t) => ({
      label: t.title,
      group: "Episodes",
      note: [
        t.show_title,
        episodeCode(t.season_number, t.episode_number, t.episode_label),
      ]
        .filter(Boolean)
        .join(" · "),
      t,
      run: () => {
        onOpen(t);
        onClose();
      },
    })),
    ...r.franchises.map((c) => ({
      label: c.title,
      group: "Collections",
      t: hub?.collections.find((x) => x.id === c.id)?.items[0],
      run: () => {
        onCollection(c);
        onClose();
      },
    })),
    ...r.people.map((p) => ({
      label: p.name,
      group: "Cast & Directors",
      t: undefined,
      run: () => {
        showPerson(p.name);
      },
    })),
  ];
  // Name, position of the first one, members: the arrows count through all groups.
  const groups: [string, number, typeof actions][] = [];
  actions.forEach((a, n) => {
    const last = groups.at(-1);
    if (last?.[0] === a.group) last[2].push(a);
    else groups.push([a.group, n, [a]]);
  });
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay spotlight-overlay" />
        <Dialog.Content
          className="spotlight glass"
          onKeyDown={(e) => {
            // Posters stand side by side: the arrows go where they point. Left and right stay
            // with the words while the cursor is inside them.
            const field =
              e.target instanceof HTMLInputElement ? e.target : null;
            const sideways = e.key === "ArrowLeft" || e.key === "ArrowRight";
            if (
              !person &&
              (e.key === "ArrowDown" ||
                e.key === "ArrowUp" ||
                (sideways &&
                  (!field || field.selectionStart === field.value.length) &&
                  TILES.has(actions[index]?.group)))
            ) {
              const all = [
                ...e.currentTarget.querySelectorAll(".spotlight-result"),
              ];
              const from = all[index];
              if (!from) return;
              const next = nearest(
                from.getBoundingClientRect(),
                e.key,
                all.map((b) => ({ box: b.getBoundingClientRect() })),
              );
              if (next < 0) return;
              e.preventDefault();
              setIndex(next);
              all[next].scrollIntoView({ block: "nearest" });
            }
            if (e.key === "Enter" && !person) {
              e.preventDefault();
              if (!actions[index]) return;
              remember();
              actions[index].run();
            }
          }}
        >
          <Dialog.Title className="sr-only">Search library</Dialog.Title>
          <Dialog.Description className="sr-only">
            Search titles, collections, actors and directors. Use arrow keys to
            choose and Enter to open.
          </Dialog.Description>
          <div className="spotlight-input">
            <Search size={22} />
            <input
              aria-label="Search titles, people and collections"
              placeholder="A title, a person, or a wish: funny 90s, Spaß für die Familie"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPerson(null);
              }}
              aria-controls="spotlight-results"
              aria-activedescendant={
                actions[index] ? `result-${index}` : undefined
              }
            />
            <Dialog.Close aria-label="Close search" className="icon-button">
              <X size={18} />
            </Dialog.Close>
          </div>
          <div className="spotlight-results" id="spotlight-results">
            {error && <p role="alert">{error}</p>}
            {person ? (
              <>
                <div className="person-head">
                  {person.photo && (
                    <img
                      src={`/api/v1/people/${encodeURIComponent(person.name)}/photo`}
                      alt=""
                    />
                  )}
                  <div>
                    <h2>{person.name}</h2>
                    <p>{person.bio || "Titles in your library."}</p>
                  </div>
                </div>
                <div className="person-grid">
                  {person.items.map((t) => (
                    <TitleCard
                      key={t.id}
                      item={t}
                      onOpen={(t) => {
                        onOpen(t);
                        onClose();
                      }}
                    />
                  ))}
                </div>
              </>
            ) : actions.length ? (
              groups.map(([group, first, members]) => (
                <section
                  key={group}
                  aria-label={group}
                  data-tiles={TILES.has(group) || undefined}
                  data-wishes={
                    group === "Or say what you feel like" || undefined
                  }
                  data-faces={group === "Cast & Directors" || undefined}
                >
                  <h3 className="eyebrow">{group}</h3>
                  <div>
                    {members.map((a, i) => {
                      const n = first + i;
                      return (
                        <button
                          key={a.t?.id || a.label}
                          id={`result-${n}`}
                          className={`spotlight-result ${index === n ? "selected" : ""}`}
                          onMouseMove={() => setIndex(n)}
                          onClick={() => {
                            remember();
                            a.run();
                          }}
                        >
                          {a.icon && (
                            <span className="result-icon">{a.icon}</span>
                          )}
                          {group === "Cast & Directors" && (
                            <span className="result-face" aria-hidden="true">
                              {a.label.slice(0, 1)}
                              <img
                                src={`/api/v1/people/${encodeURIComponent(a.label)}/photo`}
                                alt=""
                                onError={(e) => e.currentTarget.remove()}
                              />
                            </span>
                          )}
                          {a.t && (
                            <OpticalArtwork
                              src={card(a.t.poster_url)}
                              info={a.t.artwork?.poster}
                              title={a.label}
                            />
                          )}
                          <span>
                            <strong>{a.label}</strong>
                            <small>
                              {a.note ||
                                a.t?.year ||
                                (a.t?.kind === "show" ? "Series" : a.group)}
                            </small>
                          </span>
                          <ArrowUpRight size={17} />
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))
            ) : (
              <div className="spotlight-empty">
                <p>
                  {q
                    ? "No matches in your library."
                    : "Search movies, series, collections and people."}
                </p>
              </div>
            )}
          </div>
          <footer>
            ↑ ↓ to explore <span>↵ to open · esc to close</span>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
