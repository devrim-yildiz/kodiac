import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { ArrowLeft } from "lucide-react";
import { api, aborted, message } from "../api";
import { useSession } from "../store";
import type { Title } from "../types";
import { idPath } from "../types";
import { card, Empty, Loading } from "./shared";
import { OpticalArtwork } from "../aether/OpticalArtwork";

interface Data {
  total_seconds: number;
  movies_finished: number;
  episodes_finished: number;
  active_days: number;
  longest_streak: number;
  days: { day: string; seconds: number }[];
  hours: { hour: number; seconds: number }[];
  genres: { name: string; seconds: number }[];
  top_titles: (Title & { watched_seconds: number })[];
}
const time = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  if (minutes >= 6000) return `${Math.round(minutes / 60)} h`;
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
};
const WEEKS = 52;
const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** A year of evenings, one column per week from Monday to Sunday. */
function calendar(days: Data["days"]) {
  const known = new Map(days.map((d) => [d.day, d.seconds]));
  const now = new Date();
  const start = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - ((now.getDay() + 6) % 7) - (WEEKS - 1) * 7,
  );
  return Array.from({ length: WEEKS * 7 }, (_, n) => {
    const date = new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate() + n,
    );
    return { date, seconds: known.get(iso(date)) || 0, future: date > now };
  });
}
const persona = (hours: Data["hours"]) => {
  const sum = (from: number, to: number) =>
    hours
      .filter((h) => h.hour >= from && h.hour < to)
      .reduce((n, h) => n + h.seconds, 0);
  return [
    ["Night owl", sum(22, 24) + sum(0, 5)],
    ["Early bird", sum(5, 11)],
    ["Daydreamer", sum(11, 17)],
    ["Prime time regular", sum(17, 22)],
  ].sort((a, b) => Number(b[1]) - Number(a[1]))[0][0] as string;
};

export default function Statistics({
  onBack,
  onOpen,
}: {
  onBack: () => void;
  onOpen: (item: Title) => void;
}) {
  const profileId = useSession((s) => s.profileId);
  const name = useSession(
    (s) => s.profiles.find((p) => p.id === s.profileId)?.name,
  );
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const a = new AbortController();
    setData(null);
    setError("");
    api<Data>(`/api/v1/statistics?profile_id=${idPath(profileId)}`, {
      signal: a.signal,
    })
      .then(setData)
      .catch((e) => {
        if (!aborted(e)) setError(message(e));
      });
    return () => a.abort();
  }, [profileId]);
  const peak = Math.max(1, ...(data?.hours.map((h) => h.seconds) || []));
  const favourite = Math.max(1, data?.genres[0]?.seconds || 0);
  return (
    <main className="browse-page content-width statistics">
      <button className="back-link" onClick={onBack}>
        <ArrowLeft size={17} /> Back to library
      </button>
      <h1>{name ? `${name}’s viewing` : "Your viewing"}</h1>
      {error ? (
        <Empty title="Statistics could not load">{error}</Empty>
      ) : !data ? (
        <Loading label="Counting the hours…" />
      ) : !data.total_seconds ? (
        <Empty title="Nothing to count yet">
          Watch something. Your hours, favourite genres and streaks appear here.
          {data.movies_finished + data.episodes_finished > 0 &&
            ` You have finished ${data.movies_finished} movies and ${data.episodes_finished} episodes so far.`}
        </Empty>
      ) : (
        <>
          <dl className="stat-figures">
            <div className="is-lead">
              <dt>Time watched</dt>
              <dd>{time(data.total_seconds)}</dd>
            </div>
            <div>
              <dt>Movies finished</dt>
              <dd>{data.movies_finished}</dd>
            </div>
            <div>
              <dt>Episodes finished</dt>
              <dd>{data.episodes_finished}</dd>
            </div>
            <div>
              <dt>Longest streak</dt>
              <dd>
                {data.longest_streak}{" "}
                {data.longest_streak === 1 ? "day" : "days"}
              </dd>
            </div>
          </dl>
          <section>
            <h2>A year of evenings</h2>
            <div
              className="stat-calendar"
              role="img"
              aria-label={`Watched on ${data.active_days} days in the last year`}
            >
              {calendar(data.days).map((d) => (
                <span
                  key={d.date.getTime()}
                  title={`${d.date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}: ${d.seconds ? time(d.seconds) : "nothing watched"}`}
                  style={
                    {
                      "--level": d.future
                        ? 0
                        : d.seconds
                          ? 0.25 + 0.75 * Math.min(1, d.seconds / 14400)
                          : 0,
                      visibility: d.future ? "hidden" : undefined,
                    } as CSSProperties
                  }
                />
              ))}
            </div>
          </section>
          <div className="stat-columns">
            <section>
              <h2>{persona(data.hours)}</h2>
              <p className="field-hint">When you watch, hour by hour</p>
              <div
                className="stat-hours"
                role="img"
                aria-label="Viewing time by hour of the day"
              >
                {Array.from({ length: 24 }, (_, hour) => {
                  const seconds =
                    data.hours.find((h) => h.hour === hour)?.seconds || 0;
                  return (
                    <span
                      key={hour}
                      title={`${hour}:00 to ${hour + 1}:00: ${time(seconds)}`}
                    >
                      <i style={{ height: `${(seconds / peak) * 100}%` }} />
                      {hour % 6 === 0 && <small>{hour}</small>}
                    </span>
                  );
                })}
              </div>
            </section>
            <section>
              <h2>Favourite genres</h2>
              <ol className="stat-genres">
                {data.genres.map((g) => (
                  <li key={g.name}>
                    <span>{g.name}</span>
                    <i style={{ width: `${(g.seconds / favourite) * 100}%` }} />
                    <small>{time(g.seconds)}</small>
                  </li>
                ))}
              </ol>
            </section>
          </div>
          <section>
            <h2>Most watched</h2>
            <ol className="stat-titles">
              {data.top_titles.map((t, n) => (
                <li key={t.id}>
                  <button onClick={() => onOpen(t)}>
                    <b>{n + 1}</b>
                    <span className="stat-poster">
                      <OpticalArtwork
                        src={card(t.poster_url)}
                        info={t.artwork?.poster}
                      />
                    </span>
                    <span>
                      <strong>{t.title}</strong>
                      <small>{time(t.watched_seconds)}</small>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
    </main>
  );
}
