import { airDay, airing, useUpcoming } from "./Upcoming";
import { EpisodeRatings } from "./EpisodeRatings";
import { FixMatch } from "./FixMatch";
import { Lettering } from "./Lettering";
import { useEffect, useMemo, useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import {
  ArrowLeft,
  CalendarDays,
  Check,
  Circle,
  Play,
  Shuffle,
  Unplug,
} from "lucide-react";
import { allPages, api, aborted, message } from "../api";
import { useSession } from "../store";
import { useTitles } from "../titles";
import { TitleActions } from "./TitleActions";
import type { Season, Title } from "../types";
import { episodeCode, episodeGaps, idPath, runtime } from "../types";
import {
  card,
  Empty,
  Genres,
  Loading,
  Meta,
  PlayIntentButton,
  SectionHeading,
  hiRes,
} from "./shared";
import { Shelf } from "./Discovery";
import { OpticalArtwork, ambientStyle } from "../aether/OpticalArtwork";

interface Progress {
  started: boolean;
  next: Title | null;
  episodes: Record<string, { position_ticks: number; completed: boolean }>;
}
export default function ShowPage({
  show,
  onBack,
  onPlay,
  similar,
  onOpen,
}: {
  show: Title;
  similar: Title[];
  onOpen: (item: Title) => void;
  onBack: () => void;
  onPlay: (item: Title) => void;
}) {
  const [seasons, setSeasons] = useState<Season[]>([]);
  const [selected, setSelected] = useState("");
  const [episodes, setEpisodes] = useState<Title[]>([]);
  const [loading, setLoading] = useState(true);
  // Anime often counts through all seasons, so a late first number means nothing there.
  const missing = useMemo(
    () => (loading || show.is_anime ? "" : episodeGaps(episodes)),
    [episodes, loading, show.is_anime],
  );
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  // Nothing below the season row is drawn before the seasons are known, so the
  // row and the season synopsis can never push content that is already on screen.
  const [seasonsReady, setSeasonsReady] = useState(false);
  const profileId = useSession((s) => s.profileId);
  const markWatched = useTitles((s) => s.watched);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision((n) => n + 1);
    window.addEventListener("history-changed", refresh);
    return () => window.removeEventListener("history-changed", refresh);
  }, []);
  const progressPath = `/api/v1/shows/${idPath(show.id)}/progress?profile_id=${idPath(profileId)}`;
  useEffect(() => {
    if (!revision) return;
    const a = new AbortController();
    api<Progress>(progressPath, { signal: a.signal })
      .then(setProgress)
      .catch(() => {});
    return () => a.abort();
  }, [progressPath, revision]);
  const toggleWatched = (item: { id: string }, watched: boolean) =>
    void markWatched({ ...show, id: item.id, kind: "show" }, watched)
      .then(() => useTitles.getState().load(show))
      .catch((e) =>
        window.dispatchEvent(
          new CustomEvent("kodiac-notice", { detail: message(e) }),
        ),
      );
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      allPages<Season>(
        `/api/v1/shows/${idPath(show.id)}/seasons`,
        controller.signal,
      ),
      // The page opens at the season someone is in; without an answer at the first.
      api<Progress>(progressPath, { signal: controller.signal }).catch(
        () => null,
      ),
    ])
      .then(([items, progress]) => {
        if (controller.signal.aborted) return;
        setProgress(progress);
        setSeasonsReady(true);
        setSeasons(items);
        setSelected(
          (
            items.find((season) => season.id === progress?.next?.season_id) ||
            items.find((season) => (season.season_number ?? 0) > 0) ||
            items[0]
          )?.id || "",
        );
        if (!items.length) setLoading(false);
      })
      .catch((error) => {
        if (!aborted(error)) {
          setSeasonsReady(true);
          setError(message(error));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [show.id, retry]);
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setEpisodes([]);
    allPages<Title>(
      `/api/v1/seasons/${idPath(selected)}/episodes`,
      controller.signal,
    )
      .then((items) => {
        setEpisodes(items);
        setLoading(false);
      })
      .catch((error) => {
        if (!aborted(error)) {
          setError(message(error));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [selected, retry]);
  /** An episode chosen elsewhere on the page, shown as soon as its season is there. */
  const [jump, setJump] = useState("");
  useEffect(() => {
    const row = jump && document.getElementById(`episode-${jump}`);
    if (!row) return;
    row.scrollIntoView({ block: "center" });
    row.animate([{ background: "#ffffff2e" }, { background: "transparent" }], {
      duration: 1800,
      easing: "ease-out",
    });
    row.querySelector("button")?.focus({ preventScroll: true });
    setJump("");
  }, [jump, episodes]);
  const season = seasons.find((s) => s.id === selected);
  const mood = show.backdrop_url
    ? show.artwork?.backdrop
    : (show.artwork?.poster ?? show.artwork?.backdrop);
  const play = (item: Title) =>
    onPlay({
      ...item,
      ...(progress && {
        position_ticks: progress.episodes[item.id]?.completed
          ? 0
          : progress.episodes[item.id]?.position_ticks || 0,
      }),
      show_id: show.id,
      show_title: show.title,
      season_number: season?.season_number,
    });
  const start = progress?.next || episodes[0];
  const startCode =
    start &&
    episodeCode(
      start.season_number ?? season?.season_number,
      start.episode_number,
      start.episode_label,
    );
  const startLabel = !progress?.started
    ? "Play episode"
    : `${progress.next?.position_ticks ? "Resume" : "Continue with"} ${startCode}`;
  const soon = useUpcoming().find((t) => t.id === show.id);
  const seasonDone =
    episodes.length > 0 &&
    episodes.every((e) => progress?.episodes[e.id]?.completed);
  return (
    <main className="show-page ambient-surface" style={ambientStyle(mood)}>
      <section className="hero show-hero">
        <OpticalArtwork
          info={mood}
          src={
            hiRes(show.backdrop_url) ||
            show.poster_url ||
            `/api/v1/shows/${idPath(show.id)}/images/backdrop`
          }
          className="hero-art"
          eager
        />
        <div className="hero-shade" />
        <div className="hero-content">
          <button className="back-link" onClick={onBack}>
            <ArrowLeft size={17} /> Back to library
          </button>
          <Genres item={show} />
          <h1>
            <Lettering item={show} />
          </h1>
          <Meta item={show} />
          {soon && (
            <p className="show-soon">
              <CalendarDays size={16} aria-hidden="true" />
              New episode {airDay(soon.airing!.date).replace("To", "to")} ·{" "}
              {airing(soon)}
            </p>
          )}
          <p className="hero-overview">
            {show.overview || "No series synopsis available yet."}
          </p>
          {/* Always present so the hero never changes height when episodes arrive. */}
          <div className="sheet-actions">
            {start ? (
              <PlayIntentButton
                item={start}
                className="primary-button"
                onClick={() =>
                  progress?.next ? onPlay(progress.next) : play(start)
                }
              >
                <Play size={18} fill="currentColor" /> {startLabel}
              </PlayIntentButton>
            ) : (
              <button className="primary-button" disabled>
                <Play size={18} fill="currentColor" /> Play episode
              </button>
            )}
            <TitleActions item={show} />
            <button
              className="round-button"
              aria-label="Play a random episode"
              title="Play a random episode"
              onClick={() =>
                void api<Title>(`/api/v1/shows/${idPath(show.id)}/random`)
                  .then((episode) => onPlay({ ...episode, position_ticks: 0 }))
                  .catch((e) => setError(message(e)))
              }
            >
              <Shuffle size={20} />
            </button>
          </div>
        </div>
      </section>
      <section className="content-width episode-section">
        <SectionHeading
          title="Episodes"
          count={String(show.episode_count || episodes.length)}
        >
          {season && episodes.length > 0 && (
            <button
              className="text-button"
              onClick={() => toggleWatched(season, !seasonDone)}
            >
              <Check size={16} />{" "}
              {seasonDone
                ? "Mark season as unwatched"
                : "Mark season as watched"}
            </button>
          )}
        </SectionHeading>
        {!seasonsReady && <Loading label="Loading episodes…" />}
        {seasons.length > 0 && (
          <Tabs.Root value={selected} onValueChange={setSelected}>
            <Tabs.List className="season-pills" aria-label="Select season">
              {seasons.map((season) => (
                <Tabs.Trigger
                  key={season.id}
                  className="season-pill"
                  value={season.id}
                >
                  {season.season_number === 0
                    ? "Specials"
                    : season.season_number == null
                      ? seasons.length === 1
                        ? "All episodes"
                        : "Other episodes"
                      : `Season ${season.season_number}`}
                </Tabs.Trigger>
              ))}
            </Tabs.List>
          </Tabs.Root>
        )}
        {season?.overview && (
          <p className="season-overview">{season.overview}</p>
        )}
        {missing && (
          <p className="season-gaps">
            <Unplug size={15} /> Not in your library:{" "}
            {/\D/.test(missing) ? "episodes" : "episode"}{" "}
            {missing.replace(/, ([^,]*)$/, " and $1")}
          </p>
        )}
        {error && (
          <Empty title="Episodes could not load">
            {error}
            <button
              className="secondary-button"
              onClick={() => setRetry((n) => n + 1)}
            >
              Try again
            </button>
          </Empty>
        )}
        {!seasonsReady ? null : loading ? (
          <Loading label="Loading episodes…" />
        ) : !error && !episodes.length ? (
          <Empty title="No episodes available">
            This season has no available episode files.
          </Empty>
        ) : (
          <div className="episode-list">
            {episodes.map((item, index) => {
              const seen = progress?.episodes[item.id];
              const percent =
                seen && !seen.completed && item.runtime_seconds
                  ? Math.min(
                      100,
                      seen.position_ticks / 100000 / item.runtime_seconds,
                    )
                  : 0;
              return (
                <article
                  className={`episode-row ${seen?.completed ? "is-watched" : ""} ${progress?.started && progress.next?.id === item.id ? "is-next" : ""}`}
                  key={item.id}
                  id={`episode-${item.id}`}
                >
                  <span className="episode-ordinal">
                    {item.episode_label || item.episode_number || index + 1}
                  </span>
                  <PlayIntentButton
                    item={item}
                    className="episode-image"
                    onClick={() => play(item)}
                    aria-label={`Play ${item.title}`}
                  >
                    <OpticalArtwork
                      info={item.artwork?.poster}
                      eager={index < 2}
                      src={card(
                        item.still_url ||
                          `/api/v1/items/${idPath(item.id)}/poster`,
                      )}
                      title={item.title}
                      standIn={show.backdrop_url || show.poster_url}
                    />
                    <span className="resume-play">
                      <Play size={21} fill="currentColor" />
                    </span>
                    {percent > 0 && (
                      <span className="watch-line">
                        <span style={{ width: `${percent}%` }} />
                      </span>
                    )}
                  </PlayIntentButton>
                  <div className="episode-copy">
                    <div className="episode-topline">
                      <span className="eyebrow">
                        {episodeCode(
                          season?.season_number,
                          item.episode_number,
                          item.episode_label,
                        )}
                      </span>
                      {item.matched_season != null &&
                        season?.season_number == null &&
                        // Season 1 with the same number says nothing new.
                        (item.matched_season !== 1 ||
                          item.matched_episode !== item.episode_number) && (
                          <span>
                            TMDB{" "}
                            {episodeCode(
                              item.matched_season,
                              item.matched_episode,
                            )}
                          </span>
                        )}
                      <span>{runtime(item.runtime_seconds)}</span>
                    </div>
                    <h3>
                      {episodeCode(
                        season?.season_number,
                        item.episode_number,
                        item.episode_label,
                      )}{" "}
                      · {item.title}
                    </h3>
                    <p>
                      {item.overview || "No episode synopsis available yet."}
                    </p>
                  </div>
                  <button
                    className="episode-mark icon-button"
                    aria-pressed={Boolean(seen?.completed)}
                    title={
                      seen?.completed ? "Mark as unwatched" : "Mark as watched"
                    }
                    aria-label={`${seen?.completed ? "Mark as unwatched:" : "Mark as watched:"} ${item.title}`}
                    onClick={() => toggleWatched(item, !seen?.completed)}
                  >
                    {seen?.completed ? (
                      <Check size={21} />
                    ) : (
                      <Circle size={21} />
                    )}
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </section>
      <EpisodeRatings
        show={show}
        onPick={(number, id) => {
          const target = seasons.find((s) => s.season_number === number);
          if (!target) return;
          setSelected(target.id);
          setJump(id);
        }}
      />
      <Shelf title="More like this" items={similar} onOpen={onOpen} />
      <div className="show-fix">
        <FixMatch key={show.id} item={{ ...show, kind: "show" }} />
      </div>
    </main>
  );
}
