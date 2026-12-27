import { card } from "./shared";
import { useEffect, useState } from "react";
import type { RefObject } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { ListVideo, X } from "lucide-react";
import { allPages, api } from "../api";
import { OpticalArtwork } from "../aether/OpticalArtwork";
import { useTitles } from "../titles";
import { Reactions } from "./TitleActions";
import { usePlayer, useSession } from "../store";
import type { Title } from "../types";
import { episodeCode, idPath, runtime } from "../types";

/** Jump to another episode of the season without leaving the player. */
export function EpisodePicker({
  item,
  container,
  onOpenChange,
  onPick,
}: {
  item: Title;
  container: HTMLElement | null;
  onOpenChange: (open: boolean) => void;
  onPick: (episode: Title) => void;
}) {
  const [open, setOpen] = useState(false);
  const [episodes, setEpisodes] = useState<Title[]>([]);
  useEffect(() => {
    if (!open || !item.season_id) return;
    const a = new AbortController();
    allPages<Title>(
      `/api/v1/seasons/${idPath(item.season_id)}/episodes`,
      a.signal,
    )
      .then(setEpisodes)
      .catch(() => {});
    return () => a.abort();
  }, [open, item.season_id]);
  if (!item.season_id) return null;
  return (
    <Menu.Root
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        onOpenChange(v);
      }}
    >
      <Menu.Trigger asChild>
        <button
          className="icon-button episodes-button"
          aria-label="Episodes"
          title="Episodes"
        >
          <ListVideo size={23} />
        </button>
      </Menu.Trigger>
      <Menu.Portal container={container}>
        <Menu.Content
          className="menu playback-menu episode-menu"
          side="top"
          sideOffset={12}
          align="end"
          aria-label="Episodes"
        >
          <Menu.Label className="menu-label">
            {item.season_number ? `Season ${item.season_number}` : "Episodes"}
          </Menu.Label>
          {episodes.map((e) => (
            <Menu.Item
              key={e.id}
              className="menu-item"
              aria-current={e.id === item.id || undefined}
              ref={(node) => {
                if (node && e.id === item.id)
                  node.scrollIntoView({ block: "center" });
              }}
              onSelect={() => {
                if (e.id !== item.id)
                  onPick({
                    ...e,
                    show_id: item.show_id,
                    show_title: item.show_title,
                    season_number: item.season_number,
                  });
              }}
            >
              <span className="episode-menu-still">
                <img
                  src={card(
                    e.still_url || `/api/v1/items/${idPath(e.id)}/poster`,
                  )!}
                  alt=""
                  loading="lazy"
                  onError={(event) => {
                    event.currentTarget.style.visibility = "hidden";
                  }}
                />
              </span>
              <span className="sheet-copy">
                <strong>{e.title}</strong>
                <small>
                  {[
                    episodeCode(
                      item.season_number,
                      e.episode_number,
                      e.episode_label,
                    ),
                    runtime(e.runtime_seconds),
                    e.id === item.id && "Playing",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
            </Menu.Item>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** What is really being delivered and decoded, refreshed every second. */
export function PlaybackFacts({
  video,
  onClose,
}: {
  video: RefObject<HTMLVideoElement | null>;
  onClose: () => void;
}) {
  const { source, item, mode, quality, aux, rate } = usePlayer();
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const v = video.current;
  const picture = source?.MediaStreams.find((s) => s.Type === "Video");
  const frames = v?.getVideoPlaybackQuality?.();
  let ahead = 0;
  if (v)
    for (let n = 0; n < v.buffered.length; n++)
      if (
        v.currentTime >= v.buffered.start(n) &&
        v.currentTime <= v.buffered.end(n)
      )
        ahead = v.buffered.end(n) - v.currentTime;
  const rows: [string, string][] = [
    [
      "Delivery",
      mode === "direct"
        ? "Original file"
        : mode === "remux"
          ? "Original picture in a new container"
          : `Converted to H.264${quality ? `, at most ${quality}p` : ""}`,
    ],
    [
      "File",
      [
        source?.Container?.toUpperCase(),
        picture?.Codec?.toUpperCase(),
        picture?.Width && `${picture.Width} × ${picture.Height}`,
        picture?.VideoRange,
      ]
        .filter(Boolean)
        .join(" · "),
    ],
    [
      "On screen",
      v?.videoWidth ? `${v.videoWidth} × ${v.videoHeight}` : "No picture yet",
    ],
    [
      "Sound",
      aux
        ? `Converted to AAC stereo${aux.night ? ", night mode" : ""}`
        : mode === "transcode"
          ? "AAC stereo"
          : (
              source?.MediaStreams.find((s) => s.Type === "Audio")?.Codec ||
              item?.audio_codec ||
              "None"
            ).toUpperCase(),
    ],
    ["Buffered", `${ahead.toFixed(0)} s ahead`],
    [
      "Dropped pictures",
      frames
        ? `${frames.droppedVideoFrames} of ${frames.totalVideoFrames}`
        : "Unknown",
    ],
    ["Speed", `${rate}×`],
  ];
  return (
    <div
      className="playback-facts glass"
      role="region"
      aria-label="Playback details"
    >
      <button
        className="icon-button"
        aria-label="Close playback details"
        onClick={onClose}
      >
        <X size={18} />
      </button>
      <dl>
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** The film is over: say how it was, or go on with something like it. */
export function TheEnd({
  item,
  onPlay,
}: {
  item: Title;
  onPlay: (title: Title) => void;
}) {
  const profile = useSession((s) => s.profileId);
  const [more, setMore] = useState<Title[]>([]);
  const id = item.show_id || item.id;
  useEffect(() => {
    useTitles.getState().load(item);
    const a = new AbortController();
    api<{ items: Title[] }>(
      `/api/v1/items/${idPath(id)}/similar?profile_id=${idPath(profile)}`,
      { signal: a.signal },
    )
      .then((answer) =>
        setMore(answer.items.filter((t) => t.kind === "movie").slice(0, 3)),
      )
      .catch(() => {});
    return () => a.abort();
  }, [id, profile]);
  return (
    <section className="the-end" aria-label="After the end">
      <h2>How was {item.show_title || item.title}?</h2>
      <Reactions item={item} />
      {more.length > 0 && (
        <>
          <h3>Next up tonight</h3>
          <div className="the-end-titles">
            {more.map((title) => (
              <button
                key={title.id}
                aria-label={`Play ${title.title}`}
                onClick={() => onPlay(title)}
              >
                <OpticalArtwork
                  src={title.backdrop_url || title.poster_url || ""}
                  info={title.artwork?.backdrop}
                  title={title.title}
                />
                <strong>{title.title}</strong>
                <span>
                  {[title.year, runtime(title.runtime_seconds)]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
