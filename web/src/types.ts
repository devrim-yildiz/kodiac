export interface Genre {
  id: number;
  name: string;
}
export interface Swatch {
  oklch: { l: number; c: number; h: number };
  hex: string;
}
/** Placeholder hash and contrast-checked palette computed by the server for one image. */
export interface ArtworkInfo {
  hash: string;
  palette: {
    background: Swatch;
    accent: Swatch;
    text: Swatch;
    text_contrast: number;
    accent_contrast: number;
  };
}
export type SubtitleRole =
  "full" | "signs_songs" | "forced" | "sdh" | "commentary";
export interface AutopilotAudio {
  ordinal: number;
  index: number;
  language: string;
  default: boolean;
  channels: number | null;
  codec: string;
  title: string;
}
export interface AutopilotSubtitle {
  index: number;
  language: string;
  title: string;
  codec: string;
  text: boolean;
  role: SubtitleRole;
  decided_by: "metadata" | "content" | "default";
  lines_per_minute: number | null;
  cue_count: number | null;
}
/** Server-side track decision for one item and profile. */
export interface Autopilot {
  profile_id: string;
  analysed: boolean;
  remembers_series: boolean;
  audio: AutopilotAudio[];
  subtitles: AutopilotSubtitle[];
  decision: {
    audio_ordinal: number | null;
    audio_is_container_default: boolean;
    audio_language: string | null;
    subtitle_index: number | null;
    subtitle_role: SubtitleRole | null;
    night_mode: boolean;
    audio_status: string;
    subtitle_status: string;
    effective: {
      audio_language: string;
      subtitle_mode: "auto_smart" | "always_full" | "signs_only" | "off";
      subtitle_language: string;
      night_mode: boolean;
    };
  };
}
export interface Title {
  id: string;
  artwork?: {
    poster?: ArtworkInfo | null;
    backdrop?: ArtworkInfo | null;
  } | null;
  title: string;
  kind: "movie" | "show" | "episode";
  is_anime?: boolean;
  rating?: number | null;
  quality?: string[];
  overview?: string;
  plot?: string;
  year?: number | null;
  runtime_seconds?: number | null;
  poster_url?: string | null;
  backdrop_url?: string | null;
  still_url?: string | null;
  season_count?: number;
  episode_count?: number;
  genres?: Genre[];
  season_id?: string;
  episode_number?: number | null;
  episode_end?: number | null;
  matched_season?: number | null;
  matched_episode?: number | null;
  episode_label?: string | null;
  season_number?: number | null;
  series_name?: string | null;
  show_id?: string | null;
  show_title?: string | null;
  position_ticks?: number;
  /** The next unwatched episode of a series in progress. */
  next_up?: boolean;
  /** When the next episode is shown on television. */
  airing?: {
    date: string;
    season: number | null;
    episode: number | null;
    name: string | null;
  };
  container?: string;
  video_codec?: string | null;
  audio_codec?: string | null;
}
export interface Season {
  id: string;
  show_id: string;
  season_number: number | null;
  title: string;
  overview: string;
  episode_count: number;
  poster_url?: string;
}
/** Picture subtitles from Blu-rays, drawn by the player itself. */
export const isPgs = (s?: { Codec?: string | null }) =>
  /pgs/i.test(s?.Codec || "");
export interface Profile {
  id: string;
  name: string;
  is_default: boolean;
  picture?: string | null;
}
export interface User {
  id: string;
  username: string;
  is_admin: boolean;
}
export interface Preferences {
  audio_language_preference: string;
  subtitle_mode: string;
  home_sections: string[];
}
export interface Page<T> {
  items: T[];
  total: number;
}
export interface Stream {
  Index: number;
  Type: "Video" | "Audio" | "Subtitle";
  Codec?: string;
  Language?: string;
  Title?: string;
  Width?: number;
  Height?: number;
  Channels?: number;
  IsDefault?: boolean;
  IsForced?: boolean;
  IsTextSubtitleStream?: boolean;
  VideoRange?: string;
}
export interface Source {
  Container: string;
  Size?: number | null;
  MediaStreams: Stream[];
  DefaultAudioStreamIndex?: number;
}
export interface PlaybackInfo {
  MediaSources: Source[];
}
export interface History {
  media_item_id: string;
  position_ticks: number;
  updated_at: number;
}
/** "Harry Potter Collection" is how TMDB files it, not how anyone calls it. */
export const seriesName = (title: string) =>
  title.replace(/ (collection|filmreihe)$/i, "");
export const idPath = (id: string) => encodeURIComponent(id);
export const formatTime = (seconds: number) => {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return s >= 3600
    ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`
    : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
export const runtime = (seconds?: number | null) => {
  if (!seconds || seconds <= 0) return "";
  // Round once, so 2:59:40 reads as 3h 0m and never as 2h 60m.
  const minutes = Math.round(seconds / 60);
  return `${minutes >= 60 ? `${Math.floor(minutes / 60)}h ` : ""}${minutes % 60}m`;
};
/** Numbers no file has, up to the last one there: "1 to 7, 9 to 13". */
export const episodeGaps = (episodes: Title[]) => {
  const have = new Set<number>();
  for (const e of episodes) {
    // Specials and double labels follow no simple count.
    if (e.episode_number == null) continue;
    for (
      let n = e.episode_number;
      n <= (e.episode_end ?? e.episode_number);
      n++
    )
      have.add(n);
  }
  const last = Math.max(0, ...have);
  const gaps: string[] = [];
  for (let n = 1; n <= last; n++) {
    if (have.has(n)) continue;
    const from = n;
    while (n < last && !have.has(n + 1)) n++;
    gaps.push(from === n ? `${n}` : `${from} to ${n}`);
  }
  return gaps.join(", ");
};
export const episodeCode = (
  season?: number | null,
  episode?: number | null,
  label?: string | null,
) =>
  [
    season != null ? `S${String(season).padStart(2, "0")}` : "",
    label
      ? `E${label}`
      : episode != null
        ? `E${String(episode).padStart(2, "0")}`
        : "",
  ].join("");
