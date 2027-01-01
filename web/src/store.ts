import { create } from "zustand";
import type { Autopilot, User, Profile, Title, Source } from "./types";
import { api } from "./api";
import { idPath, isPgs } from "./types";
import { cached, playbackPaths } from "./aether/prefetch";
import { canBuffer, canHear } from "./player/engine";
import { auxSupported } from "./player/audioTrack";

interface Session {
  user: User | null;
  profiles: Profile[];
  profileId: string;
  ready: boolean;
  set: (values: Partial<Omit<Session, "set">>) => void;
}
export const useSession = create<Session>((set) => ({
  user: null,
  profiles: [],
  profileId: "",
  ready: false,
  set,
}));

function savedVolume() {
  try {
    const value = Number(localStorage.getItem("media-volume") ?? 0.8);
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.8;
  } catch {
    return 0.8;
  }
}
export type StreamMode = "direct" | "remux" | "transcode";
interface PlayerState {
  item: Title | null;
  source: Source | null;
  profileId: string;
  expanded: boolean;
  playing: boolean;
  position: number;
  duration: number;
  volume: number;
  muted: boolean;
  loading: boolean;
  error: string;
  audioIndex: number | null;
  subtitleIndex: number | null;
  /** A subtitle file from this device, as WebVTT. */
  ownSubtitles: { name: string; text: string } | null;
  mode: StreamMode;
  /** Chosen transcode height; null means the server limit (Auto). */
  quality: number | null;
  /** Server-side track decision and classified tracks for the open item. */
  autopilot: Autopilot | null;
  /** Night mode as the viewer wants it. */
  night: boolean;
  /** Audio played by the second media element; null means the video's own audio. */
  aux: { ordinal: number; night: boolean } | null;
  /** Night mode delivered by the video stream itself (fallback path). */
  engineNight: boolean;
  /** How the last audio or sound change was delivered. */
  seamless: "idle" | "switching" | "active" | "fallback";
  /** The viewer chose subtitles by hand in this session. */
  subtitleManual: boolean;
  /** Seconds the subtitles wait; negative shows them earlier. */
  subtitleDelay: number;
  /** Playback speed; it stays for the next episode. */
  rate: number;
  /** Pause at this time, or when the current title ends. */
  sleep: number | "end" | null;
  nonce: number;
  start: number;
  patch: (
    values: Partial<Omit<PlayerState, "patch" | "open" | "close">>,
  ) => void;
  open: (item: Title, source: Source, profileId: string, start: number) => void;
  close: () => void;
}
export const usePlayer = create<PlayerState>((set, get) => ({
  item: null,
  source: null,
  profileId: "",
  expanded: false,
  playing: false,
  position: 0,
  duration: 0,
  volume: savedVolume(),
  muted: false,
  loading: false,
  error: "",
  audioIndex: null,
  subtitleIndex: null,
  ownSubtitles: null,
  mode: "direct",
  quality: null,
  autopilot: null,
  night: false,
  aux: null,
  engineNight: false,
  seamless: "idle",
  subtitleManual: false,
  subtitleDelay: 0,
  rate: 1,
  sleep: null,
  nonce: 0,
  start: 0,
  patch: set,
  open: (item, source, profileId, start) =>
    set({
      item,
      source,
      profileId,
      start,
      position: start,
      duration: item.runtime_seconds || 0,
      expanded: true,
      playing: false,
      loading: true,
      error: "",
      mode: "direct",
      quality: null,
      audioIndex: null,
      subtitleIndex: null,
      ownSubtitles: null,
      autopilot: null,
      night: false,
      aux: null,
      engineNight: false,
      seamless: "idle",
      subtitleManual: false,
      subtitleDelay: 0,
      nonce: get().nonce + 1,
    }),
  close: () =>
    set({
      item: null,
      source: null,
      expanded: false,
      playing: false,
      loading: false,
      error: "",
      position: 0,
      quality: null,
      autopilot: null,
      aux: null,
      night: false,
      engineNight: false,
      seamless: "idle",
      rate: 1,
      sleep: null,
    }),
}));
// High-frequency position changes never write to localStorage.
usePlayer.subscribe((state, before) => {
  if (state.volume !== before.volume) {
    try {
      localStorage.setItem("media-volume", String(state.volume));
    } catch {
      /* storage can be disabled */
    }
  }
});
let opening = 0;
export function cancelOpening() {
  opening++;
}
/** The audio ordinal the video stream itself carries for the current engine settings. */
export function engineAudioOrdinal(
  source: Source | null,
  audioIndex: number | null,
) {
  if (audioIndex != null) return audioIndex;
  const tracks = source?.MediaStreams.filter((s) => s.Type === "Audio") || [];
  return Math.max(
    0,
    tracks.findIndex(
      (s) => s.Index === source?.DefaultAudioStreamIndex || s.IsDefault,
    ),
  );
}
export async function playTitle(title: Title, resume?: number) {
  const generation = ++opening;
  const profileId = useSession.getState().profileId;
  const paths = playbackPaths(title.id, profileId);
  // Responses requested speculatively on hover are reused here; the prewarm
  // response already carries the Autopilot decision.
  const [item, info, progress, autopilot] = await Promise.all([
    cached<Title>(paths.item),
    cached<{ MediaSources: Source[] }>(paths.info),
    resume == null
      ? api<{ items: { media_item_id: string; position_ticks: number }[] }>(
          `/api/v1/playback?profile_id=${idPath(profileId)}&limit=200`,
        )
      : Promise.resolve(null),
    cached<{ autopilot: Autopilot }>(paths.prewarm, "POST")
      .then((warm) => warm.autopilot)
      .catch(() =>
        api<Autopilot>(
          `/api/v1/items/${idPath(title.id)}/autopilot?profile_id=${idPath(profileId)}`,
        ),
      )
      .catch(() => null),
  ]);
  if (generation !== opening || profileId !== useSession.getState().profileId)
    return;
  const source = info.MediaSources[0];
  if (!source) throw new Error("No playable media source is available.");
  const position =
    resume ??
    (progress?.items.find((row) => row.media_item_id === title.id)
      ?.position_ticks || 0) / 10_000_000;
  const start =
    item.runtime_seconds && position >= item.runtime_seconds * 0.95
      ? 0
      : position;
  usePlayer
    .getState()
    .open(
      { ...title, ...item, overview: title.overview || item.plot },
      source,
      profileId,
      start,
    );
  // The server decides tracks from the profile's rules and the classified subtitle roles.
  const decision = autopilot?.decision;
  const selectable = (index: number | null | undefined) =>
    index != null &&
    source.MediaStreams.some(
      (s) =>
        s.Type === "Subtitle" &&
        s.Index === index &&
        (s.IsTextSubtitleStream || isPgs(s)),
    );
  const chosen =
    decision?.audio_ordinal != null && !decision.audio_is_container_default
      ? decision.audio_ordinal
      : null;
  const night = Boolean(decision?.night_mode);
  const ordinal = engineAudioOrdinal(source, chosen);
  const codec = source.MediaStreams.filter((s) => s.Type === "Audio")[ordinal]
    ?.Codec;
  // Another language, or a cinema format this browser cannot decode, plays beside the
  // untouched picture. Only the sound is converted then, never the whole film.
  const beside =
    auxSupported() &&
    codec != null &&
    (night ||
      !canHear(codec) ||
      (chosen != null && !canBuffer("remux", item, codec)));
  const audioIndex = beside && !night ? null : chosen;
  usePlayer.getState().patch({
    autopilot,
    audioIndex,
    subtitleIndex: selectable(decision?.subtitle_index)
      ? decision!.subtitle_index
      : null,
    night,
    aux: beside ? { ordinal, night } : null,
  });
}
