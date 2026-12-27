import type { Title } from "./types";

export interface Row {
  id: string;
  title: string;
  items: Title[];
}
const ROW_SIZE = 24;
const ROW_MAXIMUM = 4;
const SHOW_MINIMUM = 4;
const SHELF_MINIMUM = 6;
/** NFO files name the same genre in English or German; one shelf should hold both. */
const GERMAN_GENRES: Record<string, string> = {
  abenteuer: "Adventure",
  dokumentarfilm: "Documentary",
  familie: "Family",
  historie: "History",
  komödie: "Comedy",
  kriegsfilm: "War",
  krimi: "Crime",
  liebesfilm: "Romance",
  musik: "Music",
};
export const genreNames = (item: Title) => [
  ...new Set(
    (item.genres || []).map(
      (g) => GERMAN_GENRES[g.name.toLocaleLowerCase()] || g.name,
    ),
  ),
];
/** Library filters beside genre and search. Empty strings mean any. */
export interface Narrow {
  decade: string;
  length: "" | "short" | "medium" | "long";
  unwatched: boolean;
}
export const anyTitle: Narrow = { decade: "", length: "", unwatched: false };
export function passes(item: Title, n: Narrow, finished: Set<string>) {
  const minutes = (item.runtime_seconds || 0) / 60;
  return (
    (!n.decade ||
      Math.floor((item.year || 0) / 10) * 10 === Number(n.decade)) &&
    (!n.length ||
      (minutes > 0 &&
        (n.length === "short"
          ? minutes < 90
          : n.length === "medium"
            ? minutes >= 90 && minutes <= 120
            : minutes > 120))) &&
    !(n.unwatched && finished.has(item.id))
  );
}
const hash = (text: string) => {
  let n = 2166136261;
  for (let i = 0; i < text.length; i++)
    n = Math.imul(n ^ text.charCodeAt(i), 16777619);
  return n >>> 0;
};
/** Stable for one day, so a shelf never reorders while someone is browsing. */
const dailyOrder = <T extends { id: string }>(items: T[], seed: string) =>
  items
    .map((item) => ({ item, order: hash(seed + item.id) }))
    .sort((a, b) => a.order - b.order)
    .map(({ item }) => item);
export const today = () => new Date().toDateString();

/**
 * Up to four Home shelves: Series and Anime, one length or decade shelf, then the
 * strongest genres rotated daily. A title sits on at most two shelves, and a shelf
 * sharing more than half its titles with a chosen shelf is skipped.
 */
export function discoveryRows(titles: Title[], day = today()): Row[] {
  const genres = new Map<string, Title[]>();
  const decades = new Map<number, Title[]>();
  for (const item of titles) {
    for (const name of genreNames(item))
      genres.set(name, [...(genres.get(name) || []), item]);
    if (item.year && item.kind === "movie") {
      const decade = Math.floor(item.year / 10) * 10;
      decades.set(decade, [...(decades.get(decade) || []), item]);
    }
  }
  const byGenre = [...genres]
    .filter(([, items]) => items.length >= SHELF_MINIMUM)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([name, items]) => ({ id: `genre-${name}`, title: name, items }));
  const others = [
    {
      id: "short",
      title: "Under 100 minutes",
      items: titles.filter(
        (t) =>
          t.kind === "movie" && t.runtime_seconds && t.runtime_seconds < 6000,
      ),
    },
    ...[...decades].map(([decade, items]) => ({
      id: `decade-${decade}`,
      title: `From the ${decade}s`,
      items,
    })),
  ].filter((row) => row.items.length >= SHELF_MINIMUM);
  const candidates: Row[] = [
    {
      id: "series",
      title: "Series",
      items: titles.filter((t) => t.kind === "show" && !t.is_anime),
    },
    { id: "anime", title: "Anime", items: titles.filter((t) => t.is_anime) },
  ].filter((row) => row.items.length >= SHOW_MINIMUM);
  candidates.push(...dailyOrder(others, day).slice(0, 1));
  candidates.push(...dailyOrder(byGenre, day));
  const chosen: Row[] = [];
  const uses = new Map<string, number>();
  for (const candidate of candidates) {
    if (chosen.length === ROW_MAXIMUM) break;
    const fresh = candidate.items.filter((t) => (uses.get(t.id) || 0) < 2);
    // Only Series and Anime may be this short; every other candidate had more to start with.
    if (fresh.length < Math.min(SHELF_MINIMUM, candidate.items.length))
      continue;
    const row = {
      ...candidate,
      items: dailyOrder(fresh, day + candidate.id).slice(0, ROW_SIZE),
    };
    const ids = new Set(row.items.map((t) => t.id));
    const overlaps = chosen.some(
      (other) =>
        other.items.filter((t) => ids.has(t.id)).length * 2 > row.items.length,
    );
    if (overlaps) continue;
    chosen.push(row);
    for (const id of ids) uses.set(id, (uses.get(id) || 0) + 1);
  }
  return chosen;
}

/** Well rated titles with real artwork; they stay the same for the whole day. */
export const dailyPicks = (titles: Title[], count: number, day = today()) =>
  dailyOrder(
    titles.filter((t) => t.backdrop_url && t.overview),
    day,
  ).slice(0, count);
export const dailyPick = (titles: Title[], day = today()) =>
  dailyPicks(titles, 1, day)[0];
