import { card } from "./shared";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { Title } from "../types";

const COLUMNS = 7;
const DEEP = 4;
/** A leaning wall of the library's own posters behind the profile choice. */
export function PosterWall() {
  const [posters, setPosters] = useState<string[]>([]);
  useEffect(() => {
    const a = new AbortController();
    api<{ top_ten: Title[]; recently_added: Title[]; top_rated: Title[] }>(
      "/api/v1/hub/home",
      { signal: a.signal },
    )
      .then((hub) =>
        setPosters([
          ...new Set(
            [...hub.top_ten, ...hub.top_rated, ...hub.recently_added].flatMap(
              (t) => card(t.poster_url) || [],
            ),
          ),
        ]),
      )
      .catch(() => {});
    return () => a.abort();
  }, []);
  if (posters.length < 12) return null;
  return (
    <div className="poster-wall" aria-hidden="true">
      {Array.from({ length: COLUMNS }, (_, c) => (
        <div key={c}>
          {/* The column repeats once, so its movement has no end. */}
          {Array.from({ length: DEEP * 2 }, (_, r) => (
            <img
              key={r}
              src={posters[(c * DEEP + (r % DEEP)) % posters.length]}
              alt=""
              draggable={false}
              onLoad={(e) => e.currentTarget.classList.add("is-on")}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
