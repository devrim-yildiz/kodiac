// Comfort around playback: skippable ranges, lock-screen controls, seek pictures.
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { Title } from "../types";
import { episodeCode, idPath } from "../types";
import { usePlayer } from "../store";

export interface Segment {
  kind: "intro" | "credits" | "recap";
  start_seconds: number;
  end_seconds: number;
}
/** Known ranges at once; a comparison that is still running is asked for again. */
export function useSegments(item: Title | null) {
  const [segments, setSegments] = useState<Segment[]>([]);
  const id = item?.id;
  useEffect(() => {
    setSegments([]);
    if (!id) return;
    const a = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const ask = (attempt: number) =>
      void api<{ items: Segment[]; pending: boolean }>(
        `/api/v1/items/${idPath(id)}/segments`,
        { signal: a.signal },
      )
        .then((answer) => {
          setSegments(answer.items);
          if (answer.pending && attempt < 8)
            timer = setTimeout(() => ask(attempt + 1), 8000);
        })
        .catch(() => {});
    ask(0);
    return () => {
      a.abort();
      clearTimeout(timer);
    };
  }, [id]);
  return segments;
}

/** Headphone buttons, the lock screen and the system's media overlay. */
export function useMediaSession(controls: {
  toggle: (play: boolean) => void;
  seekBy: (seconds: number) => void;
  seekTo: (seconds: number) => void;
  next: (() => void) | null;
}) {
  const latest = useRef(controls);
  latest.current = controls;
  const item = usePlayer((s) => s.item);
  const playing = usePlayer((s) => s.playing);
  const hasNext = Boolean(controls.next);
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const session = navigator.mediaSession;
    if (!item) {
      session.metadata = null;
      return;
    }
    const picture =
      item.backdrop_url ||
      item.still_url ||
      `/api/v1/items/${idPath(item.id)}/poster`;
    session.metadata = new MediaMetadata({
      title: item.title,
      artist:
        [
          item.show_title,
          episodeCode(
            item.season_number,
            item.episode_number,
            item.episode_label,
          ),
        ]
          .filter(Boolean)
          .join(" · ") || String(item.year || "Kodiac"),
      artwork: [{ src: new URL(picture, location.href).href }],
    });
    const actions: [MediaSessionAction, MediaSessionActionHandler | null][] = [
      ["play", () => latest.current.toggle(true)],
      ["pause", () => latest.current.toggle(false)],
      ["seekbackward", () => latest.current.seekBy(-10)],
      ["seekforward", () => latest.current.seekBy(10)],
      [
        "seekto",
        (d) => d.seekTime != null && latest.current.seekTo(d.seekTime),
      ],
      ["nexttrack", hasNext ? () => latest.current.next?.() : null],
    ];
    for (const [name, handler] of actions)
      try {
        session.setActionHandler(name, handler);
      } catch {
        /* Not every browser knows every action. */
      }
    return () => {
      for (const [name] of actions)
        try {
          session.setActionHandler(name, null);
        } catch {
          /* see above */
        }
    };
  }, [item, hasNext]);
  useEffect(() => {
    if ("mediaSession" in navigator)
      navigator.mediaSession.playbackState = !item
        ? "none"
        : playing
          ? "playing"
          : "paused";
  }, [item, playing]);
}

const STEP = 10;
/** The picture for a point on the seek bar. The last one stays until the next has loaded. */
export function useSeekFrame(item: Title | null, seconds: number | null) {
  const [frame, setFrame] = useState<{ id: string; url: string } | null>(null);
  const slot = seconds == null ? null : Math.floor(seconds / STEP) * STEP;
  const id = item?.id;
  useEffect(() => {
    if (slot == null || !id) return;
    let current = true;
    // Passing over a point is not looking at it.
    const timer = setTimeout(() => {
      const image = new Image();
      image.onload = () => {
        if (current) setFrame({ id, url: image.src });
      };
      image.src = `/api/v1/items/${idPath(id)}/frame?t=${slot}`;
    }, 90);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [id, slot]);
  return frame && frame.id === id ? frame.url : null;
}
