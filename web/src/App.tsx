import { Screensaver } from "./components/Screensaver";
import { Upcoming } from "./components/Upcoming";
import { PosterWall } from "./components/PosterWall";
import { CodeLogin } from "./components/CodeLogin";
import { Curtain } from "./components/Curtain";
import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ErrorInfo, ReactNode } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import * as Tabs from "@radix-ui/react-tabs";
import {
  ArrowRight,
  ChartColumn,
  Check,
  ChevronDown,
  Clapperboard,
  Compass,
  Dices,
  House,
  ListVideo,
  LoaderCircle,
  LogOut,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Tv,
  X,
  Pencil,
} from "lucide-react";
import { allPages, api, aborted, message } from "./api";
import { cancelOpening, playTitle, usePlayer, useSession } from "./store";
import { flushProgress } from "./player/engine";
import type { Preferences, Profile, Title, User } from "./types";
import { idPath } from "./types";
import { Player } from "./components/Player";
import { ContinueWatching } from "./components/Library";
import { LibraryPage } from "./components/LibraryPage";
import { Empty, Loading } from "./components/shared";

import type { Turn } from "./components/Roulette";
import { captureOrigin } from "./components/useSpatialPresence";
import {
  Billboard,
  CommandPalette,
  Curated,
  DiscoveryRows,
} from "./components/Discovery";
import type { Hub } from "./components/Discovery";
import {
  anyTitle,
  dailyPicks,
  discoveryRows,
  genreNames,
  passes,
} from "./rows";
import type { Narrow } from "./rows";
import { onArrow } from "./spatial";
import { useHistory } from "./navigation";
import { closePreview } from "./preview";
import { useTitles } from "./titles";
import { PreviewCard } from "./components/PreviewCard";
import { ambientStyle } from "./aether/OpticalArtwork";
import { usePrefs } from "./prefs";
import { useDeviceLink } from "./devices";
import { ProfileDialog, ProfileFace } from "./components/Profiles";
import { PartyDialog } from "./components/Party";
import { joinParty } from "./party";
import { Devices, DevicesButton } from "./components/Devices";

const ShowPage = lazy(() => import("./components/ShowPage"));
const MovieSheet = lazy(() => import("./components/MovieSheet"));
const Discover = lazy(() => import("./components/Discover"));
const Settings = lazy(() =>
  import("./components/Settings").then((m) => ({ default: m.Settings })),
);
const CollectionPage = lazy(() => import("./components/CollectionPage"));
const Roulette = lazy(() => import("./components/Roulette"));
const Statistics = lazy(() => import("./components/Statistics"));
// Read before the first render replaces the address.
const entryAddress = location.hash;
/** Recommendations are optional: a failed or cancelled answer shows no shelf. */
const similarFor = (id: string, profile: string, signal: AbortSignal) =>
  api<{ items: Title[] }>(
    `/api/v1/items/${idPath(id)}/similar?profile_id=${idPath(profile)}`,
    { signal },
  )
    .then((answer) => answer.items)
    .catch(() => [] as Title[]);
async function enter() {
  const [user, profiles] = await Promise.all([
    api<User>("/api/v1/me"),
    api<{ items: Profile[] }>("/api/v1/profiles"),
  ]);
  let saved = "";
  try {
    saved = localStorage.getItem(`media-profile:${user.id}`) || "";
  } catch {
    /* private browsing */
  }
  const profile =
    profiles.items.find((p) => p.id === saved) ||
    profiles.items.find((p) => p.is_default) ||
    profiles.items[0];
  if (!profile)
    throw new Error("No viewing profile is available for this account.");
  useSession.getState().set({
    user,
    profiles: profiles.items,
    profileId: profile.id,
    ready: true,
  });
}
function Login() {
  const [withCode, setWithCode] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <main className="login-page">
      <div className="login-atmosphere" />
      <div className="login-brand">
        <span className="brand-icon">
          <PlayMark />
        </span>
        kodiac
      </div>
      {withCode ? (
        <CodeLogin
          onBack={() => setWithCode(false)}
          onEnter={() =>
            void enter().catch((error) => {
              setWithCode(false);
              setError(message(error));
            })
          }
        />
      ) : (
        <div className="login-card">
          <h1>Sign in to Kodiac</h1>
          <p>Use your server account to open your library.</p>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              setError("");
              const data = new FormData(event.currentTarget);
              try {
                await api("/api/v1/login", {
                  method: "POST",
                  body: JSON.stringify({
                    username: data.get("username"),
                    password: data.get("password"),
                  }),
                });
                await enter();
              } catch (error) {
                setError(message(error));
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              Username
              <input
                autoComplete="username"
                name="username"
                placeholder="Your username"
                required
                autoFocus
              />
            </label>
            <label>
              Password
              <input
                type="password"
                autoComplete="current-password"
                name="password"
                placeholder="Your password"
                required
              />
            </label>
            {error && (
              <p role="alert" className="inline-error">
                {error}
              </p>
            )}
            <button className="primary-button" disabled={busy}>
              {busy ? (
                <LoaderCircle size={18} className="spin" />
              ) : (
                <>
                  Sign in <ArrowRight size={18} />
                </>
              )}
            </button>
            <button
              type="button"
              className="glass-button"
              onClick={() => setWithCode(true)}
            >
              Use a code instead
            </button>
          </form>
        </div>
      )}
    </main>
  );
}
function PlayMark() {
  return (
    <svg width="19" height="20" viewBox="0 0 19 20" aria-hidden="true">
      <path
        d="M2 2v16M7 2v16L18 10z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
        fill="none"
      />
    </svg>
  );
}
const GATE_KEY = "kodiac-profile-chosen";
function ProfileGate({
  profiles,
  onChoose,
  onAdd,
}: {
  profiles: Profile[];
  onChoose: (id: string) => void;
  onAdd: () => void;
}) {
  return (
    <main className="profile-gate">
      <PosterWall />
      <div className="login-brand">
        <span className="brand-icon">
          <PlayMark />
        </span>
        kodiac
      </div>
      <h1>Who’s watching?</h1>
      <div className="profile-choices">
        {profiles.map((profile, index) => (
          <button
            key={profile.id}
            className="profile-choice"
            onClick={() => onChoose(profile.id)}
          >
            <span
              className={`profile-tile tone-${index % 5}`}
              aria-hidden="true"
            >
              <ProfileFace profile={profile} />
            </span>
            {profile.name}
          </button>
        ))}
        <button className="profile-choice" onClick={onAdd}>
          <span className="profile-tile is-add" aria-hidden="true">
            <Plus size={40} strokeWidth={1.5} />
          </span>
          Add profile
        </button>
      </div>
    </main>
  );
}
/** The shape of Home while its data is on the way, so nothing jumps when it arrives. */
function HomeSkeleton() {
  return (
    <div className="home-skeleton" role="status">
      <span className="sr-only">Loading your library…</span>
      {[0, 1].map((row) => (
        <div key={row} aria-hidden="true">
          <i />
          <div>
            {Array.from({ length: 10 }, (_, n) => (
              <b key={n} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
class Boundary extends Component<{ children: ReactNode }, { error: boolean }> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  componentDidCatch(_error: Error, _info: ErrorInfo) {
    /* Render a recoverable UI without logging user data. */
  }
  render() {
    return this.state.error ? (
      <Empty title="The library could not be displayed">
        Reload to try again.
        <button className="primary-button" onClick={() => location.reload()}>
          Reload
        </button>
      </Empty>
    ) : (
      this.props.children
    );
  }
}
export function App() {
  return (
    <Boundary>
      <Cinema />
    </Boundary>
  );
}
function Cinema() {
  const session = useSession();
  const active = usePlayer((state) => Boolean(state.item));
  useDeviceLink(session.user?.id);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [person, setPerson] = useState("");
  const [scrolled, setScrolled] = useState(false);
  const [hub, setHub] = useState<Hub | null>(null);
  const [homeError, setHomeError] = useState("");
  useEffect(() => {
    const scroll = () => setScrolled(window.scrollY > 50);
    window.addEventListener("scroll", scroll, { passive: true });
    return () => window.removeEventListener("scroll", scroll);
  }, []);
  const [wheel, setWheel] = useState<Turn | null>(null);
  /** The turn a title was opened from; closing that title returns to it. */
  const fromWheel = useRef<Turn | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [mood, setMood] = useState<Title | null>(null);
  const ambient = usePrefs((s) => s.ambient);
  const expanded = usePlayer((s) => s.expanded);
  const [kind, setKind] = useState("all");
  const [query, setQuery] = useState("");
  const [genre, setGenre] = useState("");
  const [sort, setSort] = useState("title");
  const [narrow, setNarrow] = useState<Narrow>(anyTitle);
  const finished = useTitles((s) => s.finished);
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [collectionView, setCollectionView] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [collectionItems, setCollectionItems] = useState<Title[]>([]);
  const [collectionLoading, setCollectionLoading] = useState(false);
  const [collectionError, setCollectionError] = useState("");
  const [movies, setMovies] = useState<Title[]>([]);
  const [shows, setShows] = useState<Title[]>([]);
  const [counts, setCounts] = useState({ movie: 0, show: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [show, setShow] = useState<Title | null>(null);
  const [movie, setMovie] = useState<Title | null>(null);
  const lastMovie = useRef<Title | null>(null);
  if (movie) lastMovie.current = movie;
  const [addProfile, setAddProfile] = useState(false);
  const [editProfile, setEditProfile] = useState<Profile | null>(null);
  const [starting, setStarting] = useState<Title | null>(null);
  // Asked once per browser tab, like opening a streaming app.
  const [profileChosen, setProfileChosen] = useState(() => {
    try {
      return sessionStorage.getItem(GATE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const markProfileChosen = (chosen: boolean) => {
    setProfileChosen(chosen);
    try {
      if (chosen) sessionStorage.setItem(GATE_KEY, "1");
      else sessionStorage.removeItem(GATE_KEY);
    } catch {
      /* private browsing */
    }
  };
  const reset = () => {
    cancelOpening();
    markProfileChosen(false);
    usePlayer.getState().close();
    useSession
      .getState()
      .set({ user: null, profiles: [], profileId: "", ready: true });
    useTitles.getState().forget();
    setMovies([]);
    setShows([]);
    setMovie(null);
    setStatsOpen(false);
    setShow(null);
    setQuery("");
    setPreferences(null);
    setCollectionView(null);
    setSettingsOpen(false);
    setHub(null);
    setNotice("");
  };
  useEffect(() => {
    const expired = () => reset();
    window.addEventListener("session-expired", expired);
    let current = true;
    enter().catch((error) => {
      if (current) {
        useSession.getState().set({ ready: true });
        if (!(
          error instanceof Error &&
          "status" in error &&
          error.status === 401
        ))
          setNotice(message(error));
      }
    });
    return () => {
      current = false;
      window.removeEventListener("session-expired", expired);
    };
  }, []);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        usePlayer.getState().patch({ expanded: false });
        setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  useEffect(() => {
    window.addEventListener("keydown", onArrow);
    return () => window.removeEventListener("keydown", onArrow);
  }, []);
  useEffect(() => {
    if (!session.user) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setMovies([]);
    setShows([]);
    setCounts({ movie: 0, show: 0 });
    Promise.all([
      allPages<Title>("/api/v1/movies", controller.signal, (items, total) => {
        setMovies(items.map((item) => ({ ...item, kind: "movie" })));
        setCounts((c) => ({ ...c, movie: total }));
      }).then((items) =>
        setMovies(items.map((item) => ({ ...item, kind: "movie" }))),
      ),
      allPages<Title>("/api/v1/shows", controller.signal, (items, total) => {
        setShows(items.map((item) => ({ ...item, kind: "show" })));
        setCounts((c) => ({ ...c, show: total }));
      }).then((items) =>
        setShows(items.map((item) => ({ ...item, kind: "show" }))),
      ),
    ])
      .then(() => setLoading(false))
      .catch((error) => {
        if (!aborted(error)) {
          setError(message(error));
          setLoading(false);
          controller.abort();
        }
      });
    return () => controller.abort();
  }, [session.user?.id, revision]);
  useEffect(() => {
    const tell = (event: Event) =>
      setNotice(String((event as CustomEvent).detail));
    window.addEventListener("kodiac-notice", tell);
    return () => window.removeEventListener("kodiac-notice", tell);
  }, []);
  useEffect(() => {
    const refresh = () => setHistoryRevision((n) => n + 1);
    window.addEventListener("history-changed", refresh);
    return () => window.removeEventListener("history-changed", refresh);
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 7000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const grid = document.getElementById("library");
    if (grid && window.scrollY > grid.offsetTop + 40)
      window.scrollTo({ top: grid.offsetTop - 100 });
  }, [query, kind]);
  const collection = useMemo(
    () =>
      kind === "list"
        ? hub?.my_list || []
        : [
            ...(kind === "show" ? [] : movies),
            ...(kind === "movie" ? [] : shows),
          ]
            .filter((item) => kind !== "anime" || item.is_anime)
            .sort(
              (a, b) =>
                a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
            ),
    [movies, shows, kind, hub?.my_list],
  );
  useEffect(() => {
    if (!session.user) return;
    const a = new AbortController();
    setPreferences(null);
    setHomeError("");
    api<Preferences>("/api/v1/preferences", { signal: a.signal })
      .then(setPreferences)
      .catch((e) => {
        if (!a.signal.aborted) setHomeError(message(e));
      });
    try {
      const saved = localStorage.getItem(`kodiac-sort:${session.user.id}`);
      setSort(
        ["title", "title-desc", "year", "rating"].includes(saved || "")
          ? saved!
          : "title",
      );
    } catch {
      setSort("title");
    }
    return () => a.abort();
  }, [session.user?.id, revision]);
  useEffect(() => {
    if (!collectionView) return;
    const a = new AbortController();
    setCollectionItems([]);
    setCollectionLoading(true);
    setCollectionError("");
    allPages<Title>(
      `/api/v1/collections/${idPath(collectionView.id)}`,
      a.signal,
    )
      .then((items) => {
        setCollectionItems(items);
        setCollectionLoading(false);
      })
      .catch((e) => {
        if (!a.signal.aborted) {
          setCollectionError(message(e));
          setCollectionLoading(false);
        }
      });
    return () => a.abort();
  }, [collectionView?.id, revision]);
  const libraryItems = collectionView ? collectionItems : collection;
  const filtered = useMemo(
    () =>
      libraryItems
        .filter(
          (item) =>
            item.title
              .toLocaleLowerCase()
              .includes(query.trim().toLocaleLowerCase()) &&
            (!genre || genreNames(item).includes(genre)) &&
            passes(item, narrow, finished),
        )
        .sort((a, b) => {
          const title =
            a.title.localeCompare(b.title, undefined, { numeric: true }) ||
            a.id.localeCompare(b.id);
          return sort === "title-desc"
            ? -title
            : sort === "year"
              ? (b.year ?? -1) - (a.year ?? -1) || title
              : sort === "rating"
                ? (b.rating ?? -1) - (a.rating ?? -1) || title
                : title;
        }),
    [libraryItems, query, genre, sort, narrow, finished],
  );
  useEffect(() => {
    if (!session.user || !session.profileId) return;
    const a = new AbortController();
    api<Hub>(`/api/v1/hub/home?profile_id=${idPath(session.profileId)}`, {
      signal: a.signal,
    })
      .then((hub) => {
        setHub(hub);
        setHomeError("");
        useTitles.getState().seed(hub.my_list);
        useTitles.getState().loadFinished();
        useTitles.getState().loadLogos();
      })
      .catch((e) => {
        if (!a.signal.aborted) setHomeError(message(e));
      });
    return () => a.abort();
  }, [session.user?.id, session.profileId, revision, historyRevision]);
  const everything = useMemo(() => [...movies, ...shows], [movies, shows]);
  const discovery = useMemo(
    () => (loading ? [] : discoveryRows(everything)),
    [everything, loading],
  );
  const picks = useMemo(() => {
    if (!hub) return [];
    const started = new Set(
      hub.continue_watching.flatMap((t) => [t.id, t.show_id]),
    );
    const choice = new Map(
      [...hub.because_you_watched, ...hub.top_rated, ...hub.trending_shows].map(
        (t) => [t.id, t],
      ),
    );
    return dailyPicks(
      [...choice.values()].filter((t) => !started.has(t.id)),
      6,
    );
  }, [hub]);
  const [similarShow, setSimilarShow] = useState<Title[]>([]);
  const [similarMovie, setSimilarMovie] = useState<Title[]>([]);
  const showId = show?.id;
  const movieId = lastMovie.current?.id;
  useEffect(() => {
    setSimilarShow([]);
    if (!showId || !session.profileId) return;
    const a = new AbortController();
    void similarFor(showId, session.profileId, a.signal).then((items) => {
      if (!a.signal.aborted) setSimilarShow(items);
    });
    return () => a.abort();
  }, [showId, session.profileId]);
  useEffect(() => {
    setSimilarMovie([]);
    if (!movieId || !session.profileId) return;
    const a = new AbortController();
    void similarFor(movieId, session.profileId, a.signal).then((items) => {
      if (!a.signal.aborted) setSimilarMovie(items);
    });
    return () => a.abort();
  }, [movieId, session.profileId]);
  const currentProfile = session.profiles.find(
    (profile) => profile.id === session.profileId,
  );
  const allTitles = useMemo(() => [...movies, ...shows], [movies, shows]);
  const home = kind === "all" && !collectionView;
  const changeSort = (value: string) => {
    setSort(value);
    try {
      localStorage.setItem(`kodiac-sort:${session.user?.id}`, value);
    } catch {
      /* Storage may be disabled. */
    }
  };
  // Where each page was opened from, and how far that page had been scrolled.
  const pageKey = settingsOpen
    ? "settings"
    : statsOpen
      ? "statistics"
      : show
        ? `show/${show.id}`
        : collectionView
          ? `collection/${collectionView.id}`
          : kind;
  const page = useRef(pageKey);
  const openedFrom = useRef<Record<string, string>>({});
  const scrolls = useRef<Record<string, number>>({});
  useEffect(() => {
    const remember = () => {
      scrolls.current[page.current] = window.scrollY;
    };
    window.addEventListener("scroll", remember, { passive: true });
    return () => window.removeEventListener("scroll", remember);
  }, []);
  useLayoutEffect(() => {
    const before = page.current;
    if (before === pageKey) return;
    page.current = pageKey;
    closePreview();
    const returning = openedFrom.current[before] === pageKey;
    if (!returning) openedFrom.current[pageKey] = before;
    window.scrollTo(0, returning ? scrolls.current[pageKey] || 0 : 0);
  }, [pageKey]);
  const watching = expanded && active;
  useHistory(
    watching
      ? "watch"
      : wheel
        ? "surprise"
        : movie
          ? `movie/${movie.id}`
          : pageKey,
    {
      kind,
      show,
      movie,
      wheel,
      settingsOpen,
      statsOpen,
      collectionView,
      watching,
    },
    (view, own) => {
      if (
        settingsOpen &&
        !view.settingsOpen &&
        settingsDirty &&
        !window.confirm("Discard unsaved changes?")
      )
        return false;
      if (!own) setPaletteOpen(false);
      setKind(view.kind);
      setShow(view.show);
      setMovie(view.movie);
      setWheel(view.wheel);
      fromWheel.current = null;
      setSettingsOpen(view.settingsOpen);
      setStatsOpen(view.statsOpen);
      setCollectionView(view.collectionView);
      usePlayer.getState().patch({
        expanded: view.watching && Boolean(usePlayer.getState().item),
      });
      return true;
    },
  );
  const entered = useRef(false);
  useEffect(() => {
    // A shared or reloaded address opens its page, a title once the catalog is known.
    if (entered.current || !session.user) return;
    const [, place, id] = entryAddress.split("/");
    const title = ["movie", "show"].includes(place) && id;
    // Whoever has already gone somewhere else stays there.
    if (title && loading && pageKey === "all" && !watching) return;
    entered.current = true;
    if (pageKey !== "all" || watching) return;
    if (title) {
      const item = (place === "movie" ? movies : shows).find(
        (t) => t.id === decodeURIComponent(id),
      );
      if (item) onOpen(item);
      else if (place === "movie") setKind("movie");
      else setKind("show");
    } else if (["movie", "show", "anime", "list", "discover"].includes(place))
      setKind(place);
    else if (place === "party" && id) joinParty(id);
    else if (place === "statistics") setStatsOpen(true);
    else if (place === "settings") setSettingsOpen(true);
  }, [session.user, loading, pageKey, watching]);
  const openPage = (name: "surprise" | "list" | "statistics") => {
    if (name === "surprise") {
      surprise("");
      return;
    }
    if (!browse()) return;
    if (name === "list") setKind("list");
    else setStatsOpen(true);
  };
  const surprise = (kind: string) => setWheel({ kind });
  const backToWheel = () => {
    if (fromWheel.current) setWheel(fromWheel.current);
    fromWheel.current = null;
  };
  const browse = () => {
    if (
      settingsOpen &&
      settingsDirty &&
      !window.confirm("Discard unsaved changes?")
    )
      return false;
    usePlayer.getState().patch({ expanded: false });
    fromWheel.current = null;
    setShow(null);
    setMovie(null);
    setStatsOpen(false);
    setSettingsOpen(false);
    setCollectionView(null);
    setCollectionError("");
    openedFrom.current = {};
    closePreview();
    setQuery("");
    setGenre("");
    setNarrow(anyTitle);
    window.scrollTo({ top: 0 });
    return true;
  };
  const openCollection = (c: { id: string; title: string }) => {
    if (!browse()) return;
    setCollectionView(c);
  };
  const onOpen = (item: Title) => {
    if (settingsOpen && !browse()) return;
    if (item.kind === "episode") {
      const parent = shows.find((s) => s.id === item.show_id);
      if (parent) {
        setShow(parent);
        setMovie(null);
      } else void onPlay(item);
      return;
    }
    usePlayer.getState().patch({ expanded: false });
    if (item.kind === "show") {
      setShow(item);
      setMovie(null);
    } else {
      captureOrigin(document.activeElement as HTMLElement);
      setMovie(item);
    }
  };
  const onPlay = async (item: Title) => {
    fromWheel.current = null;
    setStarting(item);
    try {
      if (item.kind === "show") {
        // A series continues where this profile left it.
        const { next } = await api<{ next: Title | null }>(
          `/api/v1/shows/${idPath(item.id)}/progress?profile_id=${idPath(session.profileId)}`,
        );
        if (!next) {
          onOpen(item);
          return;
        }
        item = next;
      }
      await playTitle(
        item,
        item.position_ticks == null
          ? undefined
          : item.position_ticks / 10_000_000,
      );
      setMovie(null);
    } catch (error) {
      setNotice(message(error));
    } finally {
      setStarting(null);
    }
  };
  const switchProfile = async (id: string) => {
    if (id === session.profileId) return;
    cancelOpening();
    window.dispatchEvent(new Event("player-save"));
    usePlayer.getState().close();
    await flushProgress();
    try {
      localStorage.setItem(`media-profile:${session.user?.id}`, id);
    } catch {
      /* private browsing */
    }
    useSession.getState().set({ profileId: id });
    useTitles.getState().forget();
    setMovie(null);
    setShow(null);
    setNotice("");
    setHub(null);
    setStatsOpen(false);
  };
  if (!session.ready)
    return (
      <div className="boot-screen">
        <Loading label="Loading Kodiac…" />
      </div>
    );
  return (
    <>
      <div id="browse-shell" className={active ? "has-player" : ""}>
        {!session.user ? (
          <Login />
        ) : !profileChosen && session.profiles.length > 1 ? (
          <ProfileGate
            profiles={session.profiles}
            onChoose={(id) => {
              markProfileChosen(true);
              void switchProfile(id);
            }}
            onAdd={() => {
              setAddProfile(true);
            }}
          />
        ) : (
          <>
            <Devices />
            <PartyDialog />
            <header className={`navigation ${scrolled ? "is-scrolled" : ""}`}>
              <button
                className="brand"
                onClick={() => {
                  if (browse()) setKind("all");
                }}
                aria-label="Kodiac home"
              >
                <span className="brand-icon">
                  <PlayMark />
                </span>
                <span>kodiac</span>
              </button>
              <Tabs.Root
                value={settingsOpen || statsOpen ? "" : kind}
                onValueChange={(value) => {
                  if (browse()) setKind(value);
                }}
              >
                <Tabs.List className="segments" aria-label="Library view">
                  <Tabs.Trigger value="all">
                    <House size={20} aria-hidden="true" /> Home
                  </Tabs.Trigger>
                  <Tabs.Trigger value="movie">
                    <Clapperboard size={20} aria-hidden="true" /> Movies
                  </Tabs.Trigger>
                  <Tabs.Trigger value="show">
                    <Tv size={20} aria-hidden="true" /> Series
                  </Tabs.Trigger>
                  <Tabs.Trigger value="anime">
                    <Sparkles size={20} aria-hidden="true" /> Anime
                  </Tabs.Trigger>
                  <Tabs.Trigger value="list">
                    <ListVideo size={20} aria-hidden="true" /> My List
                  </Tabs.Trigger>
                  <Tabs.Trigger value="discover">
                    <Compass size={20} aria-hidden="true" /> Discover
                  </Tabs.Trigger>
                </Tabs.List>
              </Tabs.Root>
              <div className="nav-right">
                <button
                  className="icon-button nav-surprise"
                  aria-label="Surprise me"
                  title="Surprise me"
                  onClick={() => surprise("")}
                >
                  <Dices size={20} />
                </button>
                <DevicesButton />
                <button
                  className="icon-button"
                  aria-label="Open search"
                  onClick={() => setPaletteOpen(true)}
                >
                  <Search size={19} />
                </button>
                <button
                  className="icon-button"
                  aria-label="Open settings"
                  onClick={(event) => {
                    captureOrigin(event.currentTarget);
                    if (browse()) setSettingsOpen(true);
                  }}
                >
                  <Settings2 size={19} />
                </button>
                <Menu.Root>
                  <Menu.Trigger asChild>
                    <button
                      className="profile-trigger"
                      aria-label={`Profile: ${currentProfile?.name || "Choose profile"}`}
                    >
                      <span className="avatar">
                        <ProfileFace profile={currentProfile} />
                      </span>
                      <ChevronDown size={13} />
                    </button>
                  </Menu.Trigger>
                  <Menu.Portal>
                    <Menu.Content
                      className="menu glass"
                      sideOffset={15}
                      align="end"
                    >
                      <Menu.Label className="menu-label">Profiles</Menu.Label>
                      <Menu.RadioGroup
                        value={session.profileId}
                        onValueChange={(id) => void switchProfile(id)}
                      >
                        {session.profiles.map((profile) => (
                          <Menu.RadioItem
                            className="menu-item"
                            key={profile.id}
                            value={profile.id}
                          >
                            <span
                              className="avatar avatar-small"
                              aria-hidden="true"
                            >
                              <ProfileFace profile={profile} />
                            </span>
                            {profile.name}
                            <Menu.ItemIndicator>
                              <Check size={15} />
                            </Menu.ItemIndicator>
                          </Menu.RadioItem>
                        ))}
                      </Menu.RadioGroup>
                      <Menu.Item
                        className="menu-item"
                        onSelect={() => {
                          setAddProfile(true);
                        }}
                      >
                        <Plus size={16} /> Add profile
                      </Menu.Item>
                      {currentProfile && (
                        <Menu.Item
                          className="menu-item"
                          onSelect={() => setEditProfile(currentProfile)}
                        >
                          <Pencil size={16} /> Edit profile
                        </Menu.Item>
                      )}
                      <Menu.Separator className="menu-separator" />
                      <Menu.Item
                        className="menu-item"
                        onSelect={() => openPage("statistics")}
                      >
                        <ChartColumn size={16} /> Statistics
                      </Menu.Item>
                      <Menu.Item
                        className="menu-item"
                        onSelect={async () => {
                          cancelOpening();
                          window.dispatchEvent(new Event("player-save"));
                          usePlayer.getState().close();
                          await flushProgress();
                          try {
                            await api("/api/v1/logout", { method: "POST" });
                            reset();
                          } catch (error) {
                            setNotice(message(error));
                          }
                        }}
                      >
                        <LogOut size={16} /> Sign out
                      </Menu.Item>
                    </Menu.Content>
                  </Menu.Portal>
                </Menu.Root>
              </div>
            </header>
            <Suspense fallback={<Loading />}>
              {settingsOpen ? (
                <Settings
                  onClose={() => setSettingsOpen(false)}
                  onPreferences={setPreferences}
                  onDirtyChange={setSettingsDirty}
                  titles={allTitles}
                />
              ) : statsOpen ? (
                <Statistics
                  onBack={() => setStatsOpen(false)}
                  onOpen={onOpen}
                />
              ) : show ? (
                <ShowPage
                  key={show.id}
                  show={show}
                  onBack={() => {
                    setShow(null);
                    backToWheel();
                  }}
                  onPlay={(item) => void onPlay(item)}
                  similar={similarShow}
                  onOpen={onOpen}
                />
              ) : (
                <main
                  className={`browse-page ${home && (picks.length || !hub) ? "has-billboard" : ""} ${home && ambient ? "is-ambient" : ""}`}
                  style={
                    home ? ambientStyle(mood?.artwork?.backdrop) : undefined
                  }
                >
                  {home ? (
                    <>
                      <h1 className="sr-only">Home</h1>
                      {picks.length > 0 && (
                        <Billboard
                          items={picks}
                          onMood={setMood}
                          onPlay={(item) => void onPlay(item)}
                          onOpen={onOpen}
                        />
                      )}
                      {homeError ? (
                        <Empty title="Home could not load">
                          {homeError}
                          <button
                            className="secondary-button"
                            onClick={() => setRevision((n) => n + 1)}
                          >
                            Try again
                          </button>
                        </Empty>
                      ) : !hub || !preferences ? (
                        <HomeSkeleton />
                      ) : preferences.home_sections.length === 0 ? (
                        <div className="content-width">
                          <Empty title="Make Home yours">
                            Choose which library rows appear here.
                            <button
                              className="secondary-button"
                              onClick={() => setSettingsOpen(true)}
                            >
                              Open settings
                            </button>
                          </Empty>
                        </div>
                      ) : (
                        preferences.home_sections.map((section) =>
                          section === "continue" ? (
                            <ContinueWatching
                              key={section}
                              items={hub.continue_watching}
                              onPlay={(item) => void onPlay(item)}
                              onOpen={onOpen}
                            />
                          ) : (
                            <Curated
                              key={section}
                              hub={hub}
                              section={section}
                              onOpen={onOpen}
                              onCollection={openCollection}
                            />
                          ),
                        )
                      )}
                      <Upcoming onOpen={onOpen} />
                      {hub && preferences && (
                        <DiscoveryRows rows={discovery} onOpen={onOpen} />
                      )}
                      {!loading && movies.length + shows.length === 0 && (
                        <Empty title="No media yet">
                          An administrator can add media folders and scan the
                          library in Settings.
                        </Empty>
                      )}
                      {error && (
                        <div
                          className="content-width inline-error"
                          role="alert"
                        >
                          {error}
                          <button onClick={() => setRevision((n) => n + 1)}>
                            Try again
                          </button>
                        </div>
                      )}
                    </>
                  ) : collectionView ? (
                    <CollectionPage
                      id={collectionView.id}
                      title={collectionView.title}
                      items={collectionItems}
                      busy={collectionLoading}
                      error={collectionError}
                      onBack={() => setCollectionView(null)}
                      onRetry={() => setRevision((n) => n + 1)}
                      onOpen={onOpen}
                      onPlay={(item) => void onPlay(item)}
                    />
                  ) : kind === "discover" ? (
                    <Discover titles={allTitles} onOpen={onOpen} />
                  ) : (
                    <LibraryPage
                      heading={
                        kind === "movie"
                          ? "Movies"
                          : kind === "anime"
                            ? "Anime"
                            : kind === "list"
                              ? "My List"
                              : "Series"
                      }
                      count={
                        kind === "movie"
                          ? counts.movie
                          : kind === "anime" || kind === "list"
                            ? collection.length
                            : counts.show
                      }
                      seed={`${kind}:`}
                      items={libraryItems}
                      filtered={filtered}
                      query={query}
                      onQuery={setQuery}
                      genre={genre}
                      onGenre={setGenre}
                      narrow={narrow}
                      onNarrow={setNarrow}
                      sort={sort}
                      onSort={changeSort}
                      busy={kind === "list" ? !hub : loading}
                      ideas={picks}
                      onSurprise={kind === "list" ? null : () => surprise(kind)}
                      error={error}
                      onRetry={() => setRevision((n) => n + 1)}
                      onOpen={onOpen}
                      onPlay={(item) => void onPlay(item)}
                    />
                  )}
                </main>
              )}
              {lastMovie.current && (
                <MovieSheet
                  open={Boolean(movie)}
                  movie={lastMovie.current}
                  onClose={() => {
                    setMovie(null);
                    if (!show) backToWheel();
                  }}
                  onPlay={(item) => void onPlay(item)}
                  onOpen={onOpen}
                  onPerson={(name) => {
                    setMovie(null);
                    setPerson(name);
                    setPaletteOpen(true);
                  }}
                  similar={similarMovie}
                  collections={hub?.collections || []}
                  onCollectionChanged={() => setRevision((n) => n + 1)}
                />
              )}
            </Suspense>
          </>
        )}
      </div>
      {session.user && (
        <>
          <CommandPalette
            titles={everything}
            open={paletteOpen}
            name={person}
            onClose={() => {
              setPaletteOpen(false);
              setPerson("");
            }}
            onOpen={onOpen}
            hub={hub}
            onCollection={openCollection}
            onShortcut={openPage}
          />
          <PreviewCard onOpen={onOpen} onPlay={(item) => void onPlay(item)} />
        </>
      )}
      <Screensaver titles={allTitles} />
      {wheel !== null && (
        <Suspense fallback={null}>
          <Roulette
            turn={wheel}
            onLanded={setWheel}
            titles={allTitles}
            onOpen={(item) => {
              setWheel(null);
              onOpen(item);
              fromWheel.current = wheel;
            }}
            onPlay={(item) => {
              setWheel(null);
              void onPlay(item);
            }}
            onClose={() => setWheel(null)}
          />
        </Suspense>
      )}
      <Player />
      {starting && (
        <div className="video-loading is-curtain is-page" role="status">
          <Curtain item={starting} />
          <span className="sr-only">Preparing playback…</span>
        </div>
      )}
      {notice && (
        <div className="toast" role="alert">
          {notice}
          <button
            onClick={() => setNotice("")}
            aria-label="Dismiss notification"
          >
            <X size={16} />
          </button>
        </div>
      )}
      <ProfileDialog
        open={addProfile || Boolean(editProfile)}
        profile={editProfile}
        titles={allTitles}
        onClose={() => {
          setAddProfile(false);
          setEditProfile(null);
        }}
        onSaved={async (saved) => {
          const { profiles, set } = useSession.getState();
          if (editProfile) {
            set({
              profiles: profiles.map((p) => (p.id === saved.id ? saved : p)),
            });
            setEditProfile(null);
            return;
          }
          set({ profiles: [...profiles, saved] });
          setAddProfile(false);
          markProfileChosen(true);
          await switchProfile(saved.id);
        }}
        onDeleted={async (gone) => {
          const rest = useSession
            .getState()
            .profiles.filter((p) => p.id !== gone.id);
          setEditProfile(null);
          if (gone.id === session.profileId)
            await switchProfile((rest.find((p) => p.is_default) || rest[0]).id);
          useSession.getState().set({ profiles: rest });
        }}
      />
    </>
  );
}
