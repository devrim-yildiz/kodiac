import { useEffect, useState } from "react";
import { create } from "zustand";
import { api } from "../api";
import type { Title } from "../types";
import { episodeCode } from "../types";
import { OpticalArtwork } from "../aether/OpticalArtwork";
import { ScrollRow } from "./shared";
import { Lettering } from "./Lettering";

/** The answer is shared by Home and the series pages and asked once an hour. */
const useAiring = create<{ items: Title[]; asked: number }>(() => ({
  items: [],
  asked: 0,
}));
export function useUpcoming() {
  const { items, asked } = useAiring();
  useEffect(() => {
    if (Date.now() - asked < 3_600_000) return;
    useAiring.setState({ asked: Date.now() });
    api<{ items: Title[] }>("/api/v1/upcoming")
      .then((answer) => useAiring.setState({ items: answer.items }))
      .catch(() => {});
  }, [asked]);
  return items;
}
/** "Today", "Tomorrow", a weekday within the week, otherwise the date. */
export function airDay(date: string, now = new Date()) {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(y, m - 1, d);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((day.getTime() - today.getTime()) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days > 1 && days < 7)
    return day.toLocaleDateString("en", { weekday: "long" });
  return day.toLocaleDateString("en", {
    day: "numeric",
    month: "short",
    ...(day.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}
export const airing = (item: Title) =>
  item.airing &&
  [
    episodeCode(item.airing.season, item.airing.episode),
    // TMDB names unannounced episodes "Episode 5".
    /^Episode \d+$/.test(item.airing.name || "") ? "" : item.airing.name,
  ]
    .filter(Boolean)
    .join(" · ");

export function Upcoming({ onOpen }: { onOpen: (item: Title) => void }) {
  const items = useUpcoming();
  const [start] = useState(() => new Date());
  if (!items.length) return null;
  return (
    <ScrollRow title="New episodes soon" className="" trackClass="">
      {items.map((item) => (
        <button
          key={item.id}
          className="resume-card upcoming"
          onClick={() => onOpen(item)}
        >
          <span className="upcoming-art">
            <OpticalArtwork
              src={item.backdrop_url || item.poster_url || undefined}
              info={item.artwork?.backdrop}
            />
            <span className="upcoming-name">
              <Lettering item={item} />
            </span>
          </span>
          <strong>{airDay(item.airing!.date, start)}</strong>
          <span>{airing(item)}</span>
        </button>
      ))}
    </ScrollRow>
  );
}
