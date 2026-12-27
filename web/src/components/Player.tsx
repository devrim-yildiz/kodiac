import { useEffect, useRef, useState } from "react";
import * as Slider from "@radix-ui/react-slider";
import {
  ArrowUpRight,
  ChevronLeft,
  LoaderCircle,
  Maximize,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { engineAudioOrdinal, usePlayer, playTitle } from "../store";
import { AuxAudio, auxSupported } from "../player/audioTrack";
import { attachAss } from "../player/ass";
import { Curtain } from "./Curtain";
import { Glow } from "./Glow";
import { LineSearch } from "./LineSearch";
import { OWN_SUBTITLES, spokenTracks, subtitleFile } from "../player/lines";
import { Lettering } from "./Lettering";
import { attachPgs } from "../player/pgs";
import type { AssOverlay } from "../player/ass";
import { invalidate, playbackPaths } from "../aether/prefetch";
import type { Autopilot, Title } from "../types";
import { api } from "../api";
import { language, PlayerMenu, roleLabel } from "./PlayerMenu";
import { EpisodePicker, PlaybackFacts, TheEnd } from "./PlayerExtras";
import { useMediaSession, useSeekFrame, useSegments } from "../player/extras";
import { usePrefs } from "../prefs";
import { useDevices } from "../devices";
import type { RemoteCommand } from "../devices";
import { PartyButton, PartyLayer } from "./Party";
import { DevicesButton } from "./Devices";
import type { Experience } from "./Immersion";
import {
  canBuffer,
  canHear,
  delayCues,
  flushProgress,
  PlaybackEngine,
} from "../player/engine";
import { episodeCode, formatTime } from "../types";
import type { StreamMode } from "../store";

type FlashIcon = "play" | "pause" | "back" | "forward";

export function Player() {
  const state = usePlayer();
  const [experience, setExperience] = useState<Experience | null>(null);
  const [countdown, setCountdown] = useState(10);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    setExperience(null);
    setCountdown(10);
    setDismissed(false);
    if (!state.item) return;
    const a = new AbortController();
    api<Experience>(
      `/api/v1/items/${encodeURIComponent(state.item.id)}/experience`,
      { signal: a.signal },
    )
      .then(setExperience)
      .catch(() => {});
    return () => a.abort();
  }, [state.item?.id]);
  const segments = useSegments(state.item);
  const { skipIntro, autoplayNext, glow } = usePrefs();
  const credits = segments.find((s) => s.kind === "credits");
  // A scene after the credits keeps its place: the offer then waits for the real end.
  const lastMinutes =
    credits && state.duration - credits.end_seconds < 25
      ? Math.min(credits.start_seconds + 2, state.duration - 30)
      : state.duration - 30;
  const nearingEnd =
    state.item?.kind === "episode" &&
    state.duration > 30 &&
    state.position >= lastMinutes;
  // Three episodes nobody touched anything for: someone may have fallen asleep.
  const alone = useRef(0);
  useEffect(() => {
    const here = () => (alone.current = 0);
    window.addEventListener("pointerdown", here);
    window.addEventListener("keydown", here);
    return () => {
      window.removeEventListener("pointerdown", here);
      window.removeEventListener("keydown", here);
    };
  }, []);
  const asleep = alone.current >= 3;
  const movesOn = autoplayNext && state.sleep !== "end" && !asleep;
  useEffect(() => {
    if (
      !nearingEnd ||
      // The file may run out before the countdown does.
      !(state.playing || state.position >= state.duration - 1) ||
      dismissed ||
      !movesOn ||
      !experience?.next_episode
    )
      return;
    const timer = setInterval(
      () => setCountdown((n) => Math.max(0, n - 1)),
      1000,
    );
    return () => clearInterval(timer);
  }, [
    nearingEnd,
    state.playing || state.position >= state.duration - 1,
    dismissed,
    movesOn,
    experience?.next_episode,
  ]);
  const upNext = experience?.next_episode?.id;
  useEffect(() => {
    // The server opens the next file early, so the next episode starts at once.
    if (!nearingEnd || !upNext) return;
    api(playbackPaths(upNext, state.profileId).prewarm, {
      method: "POST",
    }).catch(() => {});
  }, [nearingEnd, upNext, state.profileId]);
  useEffect(() => {
    // Going back before the offer brings it back with a full countdown.
    if (!nearingEnd) setCountdown(10);
  }, [nearingEnd]);
  useEffect(() => {
    if (countdown !== 0 || dismissed || !experience?.next_episode) return;
    setDismissed(true);
    alone.current++;
    window.dispatchEvent(new Event("player-save"));
    void flushProgress()
      .then(() =>
        api("/api/v1/playback", {
          method: "POST",
          body: JSON.stringify({
            item_id: state.item?.id,
            profile_id: state.profileId,
            position_ticks: Math.floor(state.position * 10000000),
            stopped: true,
            // Only a near-the-end hand-off completes the episode; mid-episode skips do not.
            completed: nearingEnd,
          }),
        }),
      )
      .then(() => {
        const current = usePlayer.getState();
        if (
          current.item?.id === state.item?.id &&
          current.profileId === state.profileId
        )
          return playTitle(experience.next_episode!, 0);
      })
      .catch(() =>
        usePlayer.getState().patch({
          error: "Next episode could not start. Choose it from the season.",
        }),
      );
  }, [countdown, dismissed, experience]);

  const {
    item,
    source,
    expanded,
    playing,
    position,
    duration,
    volume,
    muted,
    loading,
    error,
    patch,
  } = state;
  const video = useRef<HTMLVideoElement>(null);
  const engine = useRef<PlaybackEngine | null>(null);
  const surface = useRef<HTMLElement>(null);
  const [scrubbing, setScrubbing] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [pipAvailable, setPipAvailable] = useState(false);
  const [controls, setControls] = useState(true);
  /** The title whose picture has been on screen; until then the curtain is down. */
  const [opened, setOpened] = useState<string>();
  const curtain = opened !== item?.id;
  const [settingsOpen, setMenuOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const menuOpen = settingsOpen || pickerOpen;
  const [activity, setActivity] = useState(0);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [buffered, setBuffered] = useState(0);
  const [flash, setFlash] = useState<{ icon: FlashIcon; n: number } | null>(
    null,
  );
  const [pausedLong, setPausedLong] = useState(false);
  const [help, setHelp] = useState(false);
  const [facts, setFacts] = useState(false);
  const [searching, setSearching] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [fast, setFast] = useState(false);
  const [fill, setFill] = useState(false);
  const [fillNote, setFillNote] = useState(0);
  const changeFill = (next: boolean) => {
    setFill(next);
    setFillNote((n) => n + 1);
  };
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef(0);
  const spread = () => {
    const [a, b] = [...fingers.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const touch = useRef<{
    x: number;
    y: number;
    timer: number;
    handled: boolean;
  } | null>(null);
  const skipped = useRef(new Set<string>());
  // Mirrors `help` for the window key handler, which must not be re-bound on every change.
  const helpRef = useRef(false);
  const helpReturn = useRef<HTMLElement | null>(null);
  const lastTap = useRef<{ time: number; side: number } | null>(null);
  const tapTimer = useRef(0);
  const shownBeforeTap = useRef(false);
  const reveal = () => {
    setControls(true);
    setActivity((n) => n + 1);
  };
  const pulse = (icon: FlashIcon) =>
    setFlash((f) => ({ icon, n: (f?.n ?? 0) + 1 }));
  const chromeVisible =
    controls ||
    !playing ||
    loading ||
    !!error ||
    menuOpen ||
    scrubbing !== null ||
    keyboardFocus;
  useEffect(() => {
    reveal();
    setScrubbing(null);
    setBuffered(0);
  }, [item?.id, expanded]);
  useEffect(() => {
    if (
      !expanded ||
      !playing ||
      loading ||
      error ||
      menuOpen ||
      scrubbing !== null ||
      keyboardFocus
    )
      return;
    const timer = setTimeout(() => setControls(false), 2800);
    return () => clearTimeout(timer);
  }, [
    activity,
    expanded,
    playing,
    loading,
    error,
    menuOpen,
    scrubbing,
    keyboardFocus,
  ]);
  useEffect(() => {
    const changed = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  useEffect(() => {
    // The title card appears only after a pause has lasted, so a quick tap leaves the picture clean.
    setPausedLong(false);
    if (playing || loading || !expanded) return;
    const timer = setTimeout(() => setPausedLong(true), 1500);
    return () => clearTimeout(timer);
  }, [playing, loading, expanded]);
  useEffect(() => {
    if (!expanded) {
      helpRef.current = false;
      setHelp(false);
    }
  }, [expanded]);
  useEffect(() => {
    const current = usePlayer.getState();
    if (!current.item || !current.source || !video.current) return;
    if (
      current.mode === "direct" &&
      (current.audioIndex != null || current.engineNight)
    ) {
      // Night mode re-encodes the audio to AAC whatever the source codec is.
      const audio = current.engineNight
        ? "aac"
        : current.source.MediaStreams.filter((s) => s.Type === "Audio")[
            current.audioIndex ?? 0
          ]?.Codec;
      const mode = canBuffer("remux", current.item, audio)
        ? "remux"
        : "transcode";
      if (canBuffer(mode, current.item, audio)) {
        current.patch({ mode });
        return;
      }
      current.patch({
        audioIndex: null,
        engineNight: false,
        night: false,
        error: "Audio switching requires MediaSource support in this browser.",
      });
      return;
    }
    const instance = new PlaybackEngine(
      video.current,
      current.item,
      current.source,
      current.profileId,
      current.mode,
      current.audioIndex,
      current.position,
      current.engineNight,
      current.quality,
    );
    engine.current = instance;
    const save = () => instance.save(true);
    window.addEventListener("player-save", save);
    return () => {
      window.removeEventListener("player-save", save);
      instance.destroy();
      engine.current = null;
    };
    // Layout and browsing state deliberately do not participate in the source lifetime.
  }, [
    state.nonce,
    state.mode,
    state.audioIndex,
    state.engineNight,
    state.quality,
    item?.id,
  ]);
  // Reload at the same position with the wanted audio inside the video stream.
  // This is the path used before seamless switching existed and its fallback now.
  const fallbackTo = (want: { ordinal: number; night: boolean }) => {
    const current = usePlayer.getState();
    const containerDefault = engineAudioOrdinal(current.source, null);
    const plain =
      want.ordinal === containerDefault &&
      canHear(
        current.source?.MediaStreams.filter((s) => s.Type === "Audio")[
          want.ordinal
        ]?.Codec,
      );
    current.patch({
      aux: null,
      seamless: "fallback",
      night: want.night,
      engineNight: want.night,
      audioIndex: plain ? null : want.ordinal,
      ...(plain && !want.night
        ? { mode: "direct" as const, quality: null }
        : {}),
      error: "",
    });
  };
  const aux = useRef<AuxAudio | null>(null);
  useEffect(() => {
    const current = usePlayer.getState();
    const want = current.aux;
    const previous = aux.current;
    if (!want || !current.item || !video.current) {
      previous?.destroy();
      aux.current = null;
      if (current.seamless === "active" || current.seamless === "switching")
        current.patch({ seamless: "idle" });
      return;
    }
    if (
      previous &&
      previous.ordinal === want.ordinal &&
      previous.night === want.night &&
      previous.stats.state !== "failed"
    )
      return;
    // The new stream takes over from the old one without unmuting the video in between.
    previous?.destroy(true);
    current.patch({ seamless: "switching" });
    const instance = new AuxAudio(
      video.current,
      current.item.id,
      want.ordinal,
      want.night,
      // Before the picture has a timeline, its clock still says zero.
      video.current.readyState ? video.current.currentTime : current.position,
      () => {
        if (aux.current === instance)
          usePlayer.getState().patch({ seamless: "active" });
      },
      () => {
        if (aux.current !== instance) return;
        aux.current = null;
        fallbackTo(want);
      },
    );
    instance.setVolume(current.volume, current.muted);
    aux.current = instance;
  }, [state.aux?.ordinal, state.aux?.night, state.nonce, item?.id]);
  useEffect(
    () => () => {
      aux.current?.destroy();
      aux.current = null;
    },
    [],
  );
  useEffect(() => {
    const index = state.subtitleIndex;
    const current = usePlayer.getState();
    if (index === OWN_SUBTITLES) {
      if (current.ownSubtitles)
        engine.current?.ownSubtitles(current.ownSubtitles.text);
      return;
    }
    const codec = (
      current.autopilot?.subtitles.find((t) => t.index === index)?.codec ||
      current.source?.MediaStreams.find(
        (s) => s.Type === "Subtitle" && s.Index === index,
      )?.Codec ||
      ""
    ).toLowerCase();
    if (codec.includes("pgs") && index != null && video.current) {
      engine.current?.subtitle(null);
      return attachPgs(
        video.current,
        current.item!.id,
        index,
        () => usePlayer.getState().subtitleDelay,
        () =>
          usePlayer
            .getState()
            .patch({ error: "Subtitles could not load. Try again." }),
      );
    }
    if (
      index == null ||
      !["ass", "ssa"].includes(codec) ||
      !video.current ||
      !current.item
    ) {
      engine.current?.subtitle(index);
      return;
    }
    // Styled tracks render through libass over the video; plain text stands in until then.
    engine.current?.subtitle(index);
    const controller = new AbortController();
    let overlay: AssOverlay | undefined;
    const stop = usePlayer.subscribe((s) => overlay?.delay(s.subtitleDelay));
    attachAss(video.current, current.item.id, index, controller.signal)
      .then((attached) => {
        if (controller.signal.aborted) attached.destroy();
        else {
          overlay = attached;
          engine.current?.subtitle(null);
          overlay.delay(usePlayer.getState().subtitleDelay);
        }
      })
      // The plain text simply stays.
      .catch(() => {});
    return () => {
      controller.abort();
      stop();
      overlay?.destroy();
    };
  }, [
    state.nonce,
    state.subtitleIndex,
    state.ownSubtitles,
    state.mode,
    state.audioIndex,
    state.engineNight,
    state.quality,
  ]);
  useEffect(() => {
    if (aux.current) aux.current.setVolume(volume, muted);
    else if (video.current) {
      video.current.volume = Number.isFinite(volume) ? volume : 0.8;
      video.current.muted = muted;
    }
  }, [volume, muted, state.nonce, state.seamless]);
  useEffect(() => {
    setPipAvailable(Boolean(document.pictureInPictureEnabled));
  }, []);
  useEffect(() => {
    if (!expanded) return;
    const before = document.activeElement as HTMLElement | null;
    const shell = document.getElementById("browse-shell");
    if (shell) shell.inert = true;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    surface.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      if (shell) shell.inert = false;
      document.body.style.overflow = oldOverflow;
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [expanded]);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    // A new source falls back to the default rate, so both carry the choice.
    v.defaultPlaybackRate = v.playbackRate = fast ? 2 : state.rate;
  }, [state.rate, fast, state.nonce, state.mode, item?.id]);
  useEffect(() => {
    for (const track of video.current?.textTracks || [])
      delayCues(track, state.subtitleDelay);
  }, [state.subtitleDelay]);
  useEffect(() => {
    if (typeof state.sleep !== "number") return;
    const timer = setTimeout(
      () => {
        video.current?.pause();
        patch({ sleep: null });
        window.dispatchEvent(
          new CustomEvent("kodiac-notice", {
            detail: "Sleep timer: playback is paused. Good night.",
          }),
        );
      },
      Math.max(0, state.sleep - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [state.sleep, patch]);
  const range = segments.find(
    (s) =>
      position >= s.start_seconds &&
      position < s.end_seconds - 1 &&
      !(s.kind === "credits" && nearingEnd && experience?.next_episode),
  );
  const skipRange = () => {
    if (range) engine.current?.seek(range.end_seconds);
  };
  const skipRef = useRef(skipRange);
  skipRef.current = skipRange;
  useEffect(() => {
    if (!skipIntro || !range || range.kind === "credits" || loading) return;
    // Once per range: seeking back into an intro means wanting to see it.
    const key = `${item?.id}:${range.kind}`;
    if (skipped.current.has(key)) return;
    skipped.current.add(key);
    skipRef.current();
    pulse("forward");
  }, [skipIntro, range?.kind, loading, item?.id]);
  const togglePlay = () => {
    if (video.current?.paused) {
      pulse("play");
      video.current
        .play()
        .catch(() => patch({ error: "Press play to start playback." }));
    } else {
      pulse("pause");
      video.current?.pause();
    }
  };
  const seekBy = (delta: number) => {
    engine.current?.seek((video.current?.currentTime || 0) + delta);
    pulse(delta < 0 ? "back" : "forward");
  };
  const openHelp = () => {
    helpReturn.current = document.activeElement as HTMLElement | null;
    helpRef.current = true;
    setHelp(true);
  };
  const closeHelp = () => {
    helpRef.current = false;
    setHelp(false);
    helpReturn.current?.focus();
  };
  // Same path as the prompt's button: the countdown effect saves and starts the next episode.
  const nextEpisode = experience?.next_episode ?? null;
  const finished =
    duration > 30 && position >= duration - 0.5 && !playing && !nextEpisode;
  const nextRef = useRef<Title | null>(null);
  nextRef.current = nextEpisode;
  const playNext = () => {
    setDismissed(false);
    setCountdown(0);
  };
  const playEpisode = (episode: Title) => {
    window.dispatchEvent(new Event("player-save"));
    void flushProgress()
      .then(() => playTitle(episode))
      .catch(() =>
        patch({ error: "That episode could not start. Try again." }),
      );
  };
  const remote = useRef<(event: Event) => void>(() => {});
  remote.current = (event) => {
    const { action, value } = (event as CustomEvent<RemoteCommand>).detail;
    const v = video.current;
    if (!v || !usePlayer.getState().item) return;
    if (action === "play") void v.play().catch(() => {});
    else if (action === "pause") v.pause();
    else if (action === "seek" && value != null) engine.current?.seek(value);
    else if (action === "volume" && value != null)
      patch({ volume: Math.min(1, value), muted: false });
    else if (action === "next" && nextEpisode) playNext();
  };
  useEffect(() => {
    const obey = (event: Event) => remote.current(event);
    window.addEventListener("kodiac-remote", obey);
    return () => window.removeEventListener("kodiac-remote", obey);
  }, []);
  const hasNext = Boolean(nextEpisode);
  useEffect(() => useDevices.setState({ hasNext }), [hasNext]);
  useMediaSession({
    toggle: (play) =>
      play
        ? void video.current?.play().catch(() => {})
        : video.current?.pause(),
    seekBy,
    seekTo: (seconds) => engine.current?.seek(seconds),
    next: nextEpisode ? playNext : null,
  });
  useEffect(() => {
    if (!item) return;
    const keydown = (event: KeyboardEvent) => {
      if (expanded) {
        reveal();
        if (event.key === "Tab") setKeyboardFocus(true);
      }
      if (helpRef.current && expanded) {
        if (event.key === "Escape" || event.key === "?") {
          event.preventDefault();
          closeHelp();
        }
        return;
      }
      if (
        (event.target as HTMLElement).closest(
          'input,select,textarea,[role="slider"],[role="menu"],[role="dialog"]',
        ) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      if (event.key === "Escape" && expanded && !document.fullscreenElement) {
        event.preventDefault();
        patch({ expanded: false });
        return;
      }
      if (!expanded) return;
      const key = event.key.toLowerCase();
      if (event.key === " " || key === "k") {
        if (
          event.key === " " &&
          (event.target as HTMLElement).closest("button")
        )
          return;
        event.preventDefault();
        if (video.current?.paused) {
          pulse("play");
          void video.current.play();
        } else {
          pulse("pause");
          video.current?.pause();
        }
      }
      if (key === "arrowleft" || key === "j") {
        event.preventDefault();
        seekBy(-10);
      }
      if (key === "arrowright" || key === "l") {
        event.preventDefault();
        seekBy(10);
      }
      if (key === "arrowup" || key === "arrowdown") {
        event.preventDefault();
        const current = usePlayer.getState();
        const step = key === "arrowup" ? 0.05 : -0.05;
        // Whole 5 percent steps, so repeated presses never drift.
        patch({
          volume: Math.min(
            1,
            Math.max(0, Math.round((current.volume + step) * 20) / 20),
          ),
          muted: false,
        });
      }
      if (key === "f") void fullscreenToggle();
      if (key === "z") {
        setFill((f) => !f);
        setFillNote((n) => n + 1);
      }
      if (key === "n" && nextRef.current) playNext();
      if (key === "?") openHelp();
      if (key === "s") skipRef.current();
      if (key === "i") setFacts((f) => !f);
      if (key === "q" && spokenTracks(usePlayer.getState().source).length) {
        event.preventDefault();
        setSearching(true);
      }
      if (event.key === "<" || event.key === ">") {
        const steps = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
        const at = steps.indexOf(usePlayer.getState().rate);
        patch({
          rate: steps[
            Math.max(
              0,
              Math.min(steps.length - 1, at + (event.key === ">" ? 1 : -1)),
            )
          ],
        });
      }
      if (/^[0-9]$/.test(event.key)) {
        event.preventDefault();
        engine.current?.seek(
          (usePlayer.getState().duration * Number(event.key)) / 10,
        );
      }
      if (key === "m") patch({ muted: !usePlayer.getState().muted });
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [item, expanded, patch]);
  const dock = async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    engine.current?.save();
    patch({ expanded: false });
    await flushProgress();
    window.dispatchEvent(new Event("history-changed"));
  };
  const close = async () => {
    if (document.pictureInPictureElement)
      await document.exitPictureInPicture().catch(() => {});
    if (document.fullscreenElement) await document.exitFullscreen();
    engine.current?.save(true);
    usePlayer.getState().close();
    await flushProgress();
    window.dispatchEvent(new Event("history-changed"));
  };
  const tracks = source?.MediaStreams || [];
  const audioTracks = tracks.filter((s) => s.Type === "Audio");
  const autopilot = state.autopilot;
  const currentAudio =
    state.aux?.ordinal ?? engineAudioOrdinal(source, state.audioIndex);
  // Tell the server what was changed by hand; it derives and stores the rule.
  const remember = (body: Record<string, unknown>) => {
    if (!item) return Promise.resolve(undefined);
    const id = item.id;
    invalidate(id);
    return api<Autopilot>(
      `/api/v1/items/${encodeURIComponent(id)}/autopilot/choice`,
      {
        method: "POST",
        body: JSON.stringify({ profile_id: state.profileId, ...body }),
      },
    )
      .then((next) => {
        const current = usePlayer.getState();
        if (current.item?.id !== id) return undefined;
        current.patch({ autopilot: next });
        return next;
      })
      .catch(() => undefined);
  };
  const applyAudio = (ordinal: number, night: boolean) => {
    const current = usePlayer.getState();
    if (current.seamless === "fallback" || !auxSupported()) {
      fallbackTo({ ordinal, night });
      return;
    }
    const own = engineAudioOrdinal(current.source, current.audioIndex);
    patch({
      night,
      error: "",
      // The video stream already carries exactly this: no second element needed.
      aux:
        ordinal === own &&
        night === current.engineNight &&
        (current.mode === "transcode" || canHear(audioTracks[ordinal]?.Codec))
          ? null
          : { ordinal, night },
    });
  };
  const settings = (mode: StreamMode) => {
    if (!item) return;
    const audio = state.engineNight
      ? "aac"
      : audioTracks[state.audioIndex ?? 0]?.Codec;
    if (mode !== "direct" && !canBuffer(mode, item, audio)) return;
    patch({
      mode,
      quality: mode === "transcode" ? state.quality : null,
      error: "",
      start: position,
      ...(mode === "direct"
        ? { audioIndex: null, engineNight: false, seamless: "idle" as const }
        : {}),
    });
    // Direct play carries only the container default; keep the chosen audio beside it.
    if (mode === "direct") applyAudio(currentAudio, state.night);
  };
  const changeQuality = (quality: number | null) => {
    if (quality == null) {
      settings("direct");
      return;
    }
    if (!item) return;
    const audio = state.engineNight
      ? "aac"
      : audioTracks[state.audioIndex ?? 0]?.Codec;
    if (canBuffer("transcode", item, audio))
      patch({ quality, mode: "transcode", start: position, error: "" });
  };
  const changeAudio = (value: string) => {
    const ordinal = Number(value);
    if (!audioTracks[ordinal] || !item) return;
    applyAudio(ordinal, state.night);
    void remember({ audio_ordinal: ordinal }).then((next) => {
      // Subtitles follow the new audio language unless they were chosen by hand.
      const current = usePlayer.getState();
      if (!next || current.subtitleManual) return;
      const index = next.decision.subtitle_index;
      current.patch({
        subtitleIndex:
          index != null &&
          next.subtitles.some((t) => t.index === index && t.text)
            ? index
            : null,
      });
    });
  };
  const toggleNight = (night: boolean) => {
    applyAudio(currentAudio, night);
    void remember({ night_mode: night });
  };
  const changeSubtitle = (value: string) => {
    const index = Number(value) === -1 ? null : Number(value);
    patch({ subtitleIndex: index, subtitleManual: true });
    // The server knows nothing of a file from this device.
    if (index === OWN_SUBTITLES) return;
    void remember(
      index == null ? { subtitles_off: true } : { subtitle_index: index },
    );
  };
  const openSubtitles = async (file?: File) => {
    // A subtitle file with a whole season in it is still far below this.
    const text =
      file && file.size < 8_000_000
        ? subtitleFile(await file.arrayBuffer())
        : null;
    if (file && text)
      patch({
        ownSubtitles: { name: file.name, text },
        subtitleIndex: OWN_SUBTITLES,
        subtitleManual: true,
        subtitleDelay: 0,
      });
    else if (file)
      patch({ error: "This file holds no SRT or WebVTT subtitles." });
  };
  const subtitleRole = (index: number) =>
    autopilot?.subtitles.find((t) => t.index === index)?.role;
  const audioStatus = !audioTracks.length
    ? "No audio"
    : autopilot && currentAudio === autopilot.decision.audio_ordinal
      ? autopilot.decision.audio_status
      : `${language(audioTracks[currentAudio]?.Language)} · Manual`;
  const subtitleStatus =
    autopilot && state.subtitleIndex === autopilot.decision.subtitle_index
      ? autopilot.decision.subtitle_status
      : state.subtitleIndex == null
        ? "Off · Manual"
        : state.subtitleIndex === OWN_SUBTITLES
          ? state.ownSubtitles?.name || "Your file"
          : `Manual · ${roleLabel[subtitleRole(state.subtitleIndex) || "full"]}`;
  const fullscreenToggle = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (surface.current?.requestFullscreen) {
        await surface.current.requestFullscreen();
        // Phones turn the picture; everything else refuses, which is fine.
        await (
          screen.orientation as ScreenOrientation & {
            lock?: (o: string) => Promise<void>;
          }
        )
          .lock?.("landscape")
          .catch(() => {});
      } else {
        const v = video.current as
          (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
        if (v?.webkitEnterFullscreen) v.webkitEnterFullscreen();
        else throw new Error();
      }
    } catch {
      patch({ error: "Fullscreen is unavailable in this browser." });
    }
  };
  const chapterAt = (t: number) =>
    experience?.chapters.find(
      (c) => t >= Number(c.start_time) && t < Number(c.end_time),
    )?.tags?.title;
  const segmentAt = (t: number) => {
    const s = segments.find((s) => t >= s.start_seconds && t < s.end_seconds);
    return s && segmentNames[s.kind];
  };
  // Names above the seek bar; parts that lie close together share one.
  const marks: { at: number; name: string }[] = [];
  if (expanded && duration > 0)
    for (const s of [...segments].sort(
      (a, b) => a.start_seconds - b.start_seconds,
    )) {
      const at = Math.min(0.95, s.start_seconds / duration);
      const last = marks.at(-1);
      if (last && at - last.at < 0.08)
        last.name += ` · ${segmentNames[s.kind]}`;
      else marks.push({ at, name: segmentNames[s.kind] });
    }
  const shown = scrubbing ?? position;
  const bubbleAt = scrubbing ?? hover;
  const seekFrame = useSeekFrame(item, expanded ? bubbleAt : null);
  const cast = (experience?.people ?? [])
    .filter((p) => p.photo && p.role.toLowerCase() !== "director")
    .slice(0, 4);
  const kicker = !item
    ? ""
    : item.kind === "episode"
      ? [
          item.show_title || item.series_name,
          episodeCode(
            item.season_number,
            item.episode_number,
            item.episode_label,
          ),
        ]
          .filter(Boolean)
          .join(" · ")
      : item.year
        ? String(item.year)
        : "";
  return (
    <section
      ref={surface}
      className={`player ${item ? "is-active" : ""} ${expanded ? "is-expanded" : "is-docked"} ${chromeVisible ? "controls-visible" : "controls-hidden"}`}
      aria-label={expanded ? "Cinema player" : "Mini player"}
      aria-hidden={!item}
      onPointerMove={(e) => {
        reveal();
        if (!fingers.current.has(e.pointerId)) return;
        fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const change = pinch.current ? spread() / pinch.current : 1;
        if (change > 1.2 || change < 0.83) {
          changeFill(change > 1);
          pinch.current = 0;
        }
      }}
      onPointerDown={(e) => {
        setKeyboardFocus(false);
        if (e.pointerType !== "touch" || !expanded) return;
        // Two fingers fill the screen or show the whole picture again.
        if (e.isPrimary) fingers.current.clear();
        fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        pinch.current = spread();
        if (pinch.current && touch.current) {
          clearTimeout(touch.current.timer);
          touch.current.handled = true;
          setFast(false);
        }
      }}
      onPointerUp={(e) => fingers.current.delete(e.pointerId)}
      onPointerCancel={(e) => fingers.current.delete(e.pointerId)}
      onKeyDown={(e) => {
        reveal();
        if (e.key === "Tab") setKeyboardFocus(true);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setKeyboardFocus(false);
      }}
    >
      <input
        ref={picker}
        type="file"
        hidden
        aria-label="Subtitle file"
        accept=".srt,.vtt,text/vtt,text/plain,application/x-subrip"
        onChange={(e) => {
          void openSubtitles(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <div className="video-stage">
        {expanded && glow && <Glow video={video} />}
        <video
          ref={video}
          id="persistent-video"
          playsInline
          preload="metadata"
          data-seamless={state.seamless}
          data-fill={fill || undefined}
          onPlaying={() => setOpened(usePlayer.getState().item?.id)}
          aria-label={item ? `Playing ${item.title}` : "Video player"}
          onPointerDown={(e) => {
            // A finger also moves, which reveals the controls before the click arrives.
            shownBeforeTap.current = chromeVisible;
            if (e.pointerType !== "touch" || !expanded) return;
            if (!e.isPrimary) return;
            // Holding a finger down plays at double speed until it is lifted.
            const start = {
              x: e.clientX,
              y: e.clientY,
              handled: false,
              timer: window.setTimeout(() => {
                if (video.current?.paused) return;
                start.handled = true;
                setFast(true);
              }, 500),
            };
            touch.current = start;
          }}
          onPointerMove={(e) => {
            const start = touch.current;
            if (
              start &&
              Math.hypot(e.clientX - start.x, e.clientY - start.y) > 12
            )
              clearTimeout(start.timer);
          }}
          onPointerCancel={() => {
            clearTimeout(touch.current?.timer);
            setFast(false);
          }}
          onPointerUp={(e) => {
            const start = touch.current;
            if (!start) return;
            clearTimeout(start.timer);
            setFast(false);
            const down = e.clientY - start.y;
            if (
              !start.handled &&
              down > 110 &&
              Math.abs(e.clientX - start.x) < 80
            ) {
              start.handled = true;
              void dock();
            }
          }}
          onClick={(e) => {
            if (touch.current?.handled) {
              touch.current = null;
              return;
            }
            if (expanded && matchMedia("(pointer: coarse)").matches) {
              // Left or right third double-tap seeks; a single tap toggles the controls.
              const rect = e.currentTarget.getBoundingClientRect();
              const x = (e.clientX - rect.left) / rect.width;
              const side = x < 1 / 3 ? -10 : x > 2 / 3 ? 10 : 0;
              const last = lastTap.current;
              window.clearTimeout(tapTimer.current);
              if (side && last?.side === side && Date.now() - last.time < 350) {
                lastTap.current = null;
                seekBy(side);
                reveal();
              } else {
                lastTap.current = { time: Date.now(), side };
                const show = !shownBeforeTap.current;
                tapTimer.current = window.setTimeout(() => {
                  setControls(show);
                  setActivity((n) => n + 1);
                }, 250);
              }
            } else {
              togglePlay();
              reveal();
            }
          }}
          onDoubleClick={() => {
            if (expanded && !matchMedia("(pointer: coarse)").matches)
              void fullscreenToggle();
          }}
          onProgress={() => {
            const v = video.current;
            if (v) {
              for (let i = 0; i < v.buffered.length; i++)
                if (
                  v.currentTime >= v.buffered.start(i) &&
                  v.currentTime <= v.buffered.end(i)
                ) {
                  setBuffered(v.buffered.end(i));
                  break;
                }
            }
          }}
        />
        {expanded && flash && (
          <div key={flash.n} className="seek-flash" aria-hidden="true">
            {flash.icon === "play" ? (
              <Play size={34} fill="currentColor" />
            ) : flash.icon === "pause" ? (
              <Pause size={34} fill="currentColor" />
            ) : (
              <Skip direction={flash.icon} />
            )}
          </div>
        )}
        {expanded && range && (
          <button className="skip-intro glass-button" onClick={skipRange}>
            Skip {range.kind} <SkipForward size={17} />
          </button>
        )}
        {expanded && fast && (
          <div className="fast-badge" role="status">
            2× speed
          </div>
        )}
        {expanded && fillNote > 0 && (
          <div
            key={fillNote}
            className="fast-badge is-brief"
            role="status"
            onAnimationEnd={() => setFillNote(0)}
          >
            {fill ? "Fills the screen" : "Whole picture"}
          </div>
        )}
        {expanded && searching && item && (
          <LineSearch
            key={item.id}
            item={item}
            source={source}
            spoken={
              source?.MediaStreams.filter((s) => s.Type === "Audio")[
                currentAudio
              ]?.Language
            }
            now={position}
            onSeek={(to) => {
              engine.current?.seek(to);
              if (matchMedia("(max-width: 640px)").matches) setSearching(false);
            }}
            onClose={() => setSearching(false)}
          />
        )}
        {expanded && facts && (
          <PlaybackFacts video={video} onClose={() => setFacts(false)} />
        )}
        {expanded && nearingEnd && nextEpisode && !dismissed && (
          <div className="episode-prompt glass" role="status">
            {nextEpisode.still_url && (
              <img
                className="prompt-still"
                src={nextEpisode.still_url}
                alt=""
              />
            )}
            <div className="prompt-body">
              <h3>
                {movesOn
                  ? `Next episode in ${countdown}s`
                  : asleep
                    ? "Still watching?"
                    : "Next episode"}
              </h3>
              <p>{nextEpisode.title}</p>
              {movesOn && (
                <span className="prompt-bar" aria-hidden="true">
                  <span style={{ transform: `scaleX(${countdown / 10})` }} />
                </span>
              )}
              <button className="primary-button" onClick={playNext}>
                Play next episode
              </button>
              <button
                className="text-button"
                onClick={() => setDismissed(true)}
              >
                Keep watching
              </button>
            </div>
          </div>
        )}
        {expanded && item && finished && (
          <TheEnd item={item} onPlay={playEpisode} />
        )}
        {expanded && <PartyLayer controls={controls} />}
        {expanded && help && (
          <div
            className="shortcuts glass"
            role="dialog"
            aria-label="Keyboard shortcuts"
          >
            <div className="shortcuts-head">
              <h2>Keyboard shortcuts</h2>
              <button
                className="icon-button"
                aria-label="Close shortcuts"
                autoFocus
                onClick={closeHelp}
              >
                <X size={20} />
              </button>
            </div>
            <dl>
              <div>
                <dt>Space, K</dt>
                <dd>Play or pause</dd>
              </div>
              <div>
                <dt>← →, J L</dt>
                <dd>Back or forward 10 seconds</dd>
              </div>
              <div>
                <dt>↑ ↓</dt>
                <dd>Volume</dd>
              </div>
              <div>
                <dt>0 to 9</dt>
                <dd>Jump to 0 to 90 percent</dd>
              </div>
              <div>
                <dt>M, F, N</dt>
                <dd>Mute, fullscreen, next episode</dd>
              </div>
              <div>
                <dt>Z</dt>
                <dd>Fill the screen or show the whole picture</dd>
              </div>
              <div>
                <dt>S</dt>
                <dd>Skip intro, recap or credits</dd>
              </div>
              <div>
                <dt>&lt; &gt;</dt>
                <dd>Slower or faster</dd>
              </div>
              <div>
                <dt>Q</dt>
                <dd>Find a scene by what is said</dd>
              </div>
              <div>
                <dt>I</dt>
                <dd>Playback details</dd>
              </div>
              <div>
                <dt>Esc</dt>
                <dd>Back to browsing</dd>
              </div>
            </dl>
          </div>
        )}
        {expanded && loading && (
          <div
            className={`video-loading ${curtain ? "is-curtain" : ""}`}
            role="status"
          >
            {curtain && item ? (
              <Curtain item={item} />
            ) : (
              <LoaderCircle className="spin" size={40} strokeWidth={1.5} />
            )}
            <span className="sr-only">Loading video…</span>
          </div>
        )}
      </div>
      {item && (
        <>
          {expanded && (
            <header className="cinema-header">
              <button
                className="icon-button"
                onClick={() => void dock()}
                aria-label="Browse while playing"
                data-tip="Keep browsing"
                data-tip-side="below right"
              >
                <ChevronLeft size={24} />
              </button>
              <div className="cinema-title">
                {kicker && <span>{kicker}</span>}
                <strong>{item.title}</strong>
              </div>
              <PartyButton />
              <button
                className="icon-button"
                onClick={() => void dock()}
                aria-label="Dock player"
                data-tip="Small player"
                data-tip-side="below left"
              >
                <Minimize2 size={22} />
              </button>
            </header>
          )}
          {expanded &&
            pausedLong &&
            !menuOpen &&
            !finished &&
            (item.overview || item.plot) && (
              <div className="pause-info">
                <strong>
                  <Lettering item={item} />
                </strong>
                {item.show_id && <span>{item.title}</span>}
                <p>{item.overview || item.plot}</p>
                {cast.length > 0 && (
                  <ul aria-label="Cast">
                    {cast.map((p) => (
                      <li key={p.name}>
                        <img
                          src={`/api/v1/people/${encodeURIComponent(p.name)}/photo`}
                          alt=""
                        />
                        <span>
                          {p.name}
                          {p.role !== "Actor" && <small>{p.role}</small>}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          <div className="player-panel">
            {!expanded && (
              <div className="now-playing">
                <strong>{item.show_title || item.title}</strong>
                <span>
                  {[
                    item.show_title
                      ? item.title
                      : item.year && String(item.year),
                    duration > 0 &&
                      `${Math.max(1, Math.round((duration - position) / 60))} min left`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
            )}
            <div
              className={`scrubber ${scrubbing !== null ? "is-scrubbing" : ""}`}
              onPointerMove={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setHover(
                  duration *
                    Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
                );
              }}
              onPointerLeave={() => setHover(null)}
            >
              <Slider.Root
                className="slider"
                min={0}
                max={Math.max(duration, 1)}
                step={0.1}
                value={[shown]}
                onValueChange={([value]) => {
                  setScrubbing(value);
                  reveal();
                }}
                onValueCommit={([value]) => {
                  engine.current?.seek(value);
                  setScrubbing(null);
                  reveal();
                }}
                disabled={!duration}
              >
                <Slider.Track className="slider-track">
                  <span
                    className="slider-buffered"
                    style={{
                      width: `${duration ? Math.min(100, (buffered / duration) * 100) : 0}%`,
                    }}
                  />
                  <Slider.Range className="slider-range" />
                  {duration > 0 &&
                    segments.map((s) => (
                      <span
                        key={s.kind}
                        className="segment-mark"
                        data-kind={s.kind}
                        style={{
                          left: `${(s.start_seconds / duration) * 100}%`,
                          width: `${((s.end_seconds - s.start_seconds) / duration) * 100}%`,
                        }}
                      />
                    ))}
                  {experience?.chapters
                    .map((c) => Number(c.start_time))
                    .filter((t) => t > 0 && duration > 0)
                    .map((t) => (
                      <span
                        key={t}
                        className="chapter-tick"
                        style={{ left: `${(t / duration) * 100}%` }}
                      />
                    ))}
                </Slider.Track>
                <Slider.Thumb
                  className="slider-thumb"
                  aria-label="Playback position"
                  aria-valuetext={`${formatTime(shown)} of ${formatTime(duration)}`}
                />
              </Slider.Root>
              {marks.map((mark) => (
                <span
                  key={mark.at}
                  className="segment-label"
                  aria-hidden="true"
                  style={{ left: `${mark.at * 100}%` }}
                >
                  {mark.name}
                </span>
              ))}
              {bubbleAt !== null && duration > 0 && (
                <div
                  className={`scrub-bubble ${seekFrame ? "has-frame" : ""}`}
                  style={{
                    left: `min(max(${(bubbleAt / duration) * 100}%, ${seekFrame ? 110 : 60}px), calc(100% - ${seekFrame ? 110 : 60}px))`,
                  }}
                >
                  {seekFrame && <img src={seekFrame} alt="" />}
                  <span>{formatTime(bubbleAt)}</span>
                  {(segmentAt(bubbleAt) || chapterAt(bubbleAt)) && (
                    <small>{segmentAt(bubbleAt) || chapterAt(bubbleAt)}</small>
                  )}
                </div>
              )}
            </div>
            <div className="control-row">
              <div className="control-start">
                <div className="transport">
                  <button
                    className="icon-button skip"
                    onClick={() => {
                      engine.current?.seek(position - 10);
                      reveal();
                    }}
                    aria-label="Back 10 seconds"
                    data-tip="Back 10 seconds"
                    data-tip-side="right"
                  >
                    <Skip direction="back" />
                  </button>
                  <button
                    className="play-toggle"
                    onClick={() => {
                      togglePlay();
                      reveal();
                    }}
                    aria-label={playing ? "Pause" : "Play"}
                    data-tip={playing ? "Pause" : "Play"}
                  >
                    {playing ? (
                      <Pause size={28} fill="currentColor" />
                    ) : (
                      <Play size={28} fill="currentColor" />
                    )}
                  </button>
                  <button
                    className="icon-button skip"
                    onClick={() => {
                      engine.current?.seek(position + 10);
                      reveal();
                    }}
                    aria-label="Forward 10 seconds"
                    data-tip="Forward 10 seconds"
                  >
                    <Skip direction="forward" />
                  </button>
                </div>
                <div className="volume-control">
                  <button
                    className="icon-button"
                    onClick={() => patch({ muted: !muted })}
                    aria-label={muted ? "Unmute" : "Mute"}
                    data-tip={muted ? "Unmute" : "Mute"}
                  >
                    {muted || volume === 0 ? (
                      <VolumeX size={21} />
                    ) : (
                      <Volume2 size={21} />
                    )}
                  </button>
                  <Slider.Root
                    className="slider volume-slider"
                    min={0}
                    max={1}
                    step={0.01}
                    value={[muted ? 0 : volume]}
                    onValueChange={([value]) =>
                      patch({ volume: value, muted: false })
                    }
                  >
                    <Slider.Track className="slider-track">
                      <Slider.Range className="slider-range" />
                    </Slider.Track>
                    <Slider.Thumb
                      className="slider-thumb"
                      aria-label="Volume"
                      aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)} percent`}
                    />
                  </Slider.Root>
                </div>
                <span className="time">
                  {formatTime(shown)} / {formatTime(duration)}
                  {expanded && duration > 0 && (
                    <small className="ends-at">
                      Ends at{" "}
                      {new Date(
                        Date.now() + ((duration - shown) / state.rate) * 1000,
                      ).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </small>
                  )}
                </span>
              </div>
              <div className="player-actions">
                {nextEpisode && (
                  <button
                    className="icon-button next-button"
                    aria-label="Next episode"
                    data-tip="Next episode"
                    onClick={playNext}
                  >
                    <SkipForward size={22} />
                  </button>
                )}
                {expanded && <DevicesButton />}
                {expanded && item.kind === "episode" && (
                  <EpisodePicker
                    item={item}
                    container={surface.current}
                    onOpenChange={(v) => {
                      setPickerOpen(v);
                      reveal();
                    }}
                    onPick={playEpisode}
                  />
                )}
                <PlayerMenu
                  onFacts={() => setFacts((f) => !f)}
                  onSearch={() => setSearching(true)}
                  item={item}
                  source={source}
                  open={settingsOpen}
                  onOpenChange={(v) => {
                    setMenuOpen(v);
                    reveal();
                  }}
                  container={expanded ? surface.current : null}
                  currentAudio={currentAudio}
                  audioStatus={audioStatus}
                  subtitleStatus={subtitleStatus}
                  onAudio={changeAudio}
                  onSubtitle={changeSubtitle}
                  onSubtitleFile={() => picker.current?.click()}
                  onNight={toggleNight}
                  onMode={settings}
                  onQuality={changeQuality}
                />
                {expanded && pipAvailable && (
                  <button
                    className="icon-button pip-button"
                    aria-label="Picture in picture"
                    data-tip="Picture in picture"
                    onClick={() => {
                      const v = video.current;
                      if (v)
                        void (
                          document.pictureInPictureElement
                            ? document.exitPictureInPicture()
                            : v.requestPictureInPicture()
                        ).catch(() =>
                          patch({
                            error:
                              "Picture in picture is unavailable for this video.",
                          }),
                        );
                    }}
                  >
                    <PictureInPicture2 size={22} />
                  </button>
                )}
                <button
                  className="icon-button expand-button"
                  aria-label={
                    expanded
                      ? fullscreen
                        ? "Exit fullscreen"
                        : "Enter fullscreen"
                      : "Expand player"
                  }
                  data-tip={
                    expanded
                      ? fullscreen
                        ? "Leave fullscreen"
                        : "Fullscreen"
                      : "Open player"
                  }
                  data-tip-side="left"
                  onClick={() =>
                    expanded
                      ? void fullscreenToggle()
                      : patch({ expanded: true })
                  }
                >
                  {expanded ? (
                    <Maximize size={22} />
                  ) : (
                    <ArrowUpRight size={22} />
                  )}
                </button>
                <button
                  className="icon-button close-player"
                  aria-label="Close player"
                  data-tip="Close"
                  data-tip-side="left"
                  onClick={() => void close()}
                >
                  <X size={22} />
                </button>
              </div>
            </div>
          </div>
          {error && (
            <div className="player-error" role="alert">
              {error}
              <button
                aria-label="Dismiss playback message"
                onClick={() => patch({ error: "" })}
              >
                <X size={19} />
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
const segmentNames = { intro: "Intro", recap: "Recap", credits: "Credits" };
function Skip({ direction }: { direction: "back" | "forward" }) {
  return (
    <span className="skip-icon">
      <svg
        viewBox="0 0 36 36"
        width="36"
        height="36"
        aria-hidden="true"
        style={{
          transform: direction === "forward" ? "scaleX(-1)" : undefined,
        }}
      >
        <path
          d="M7 10a13 13 0 1 1-2 11M7 4v7h7"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span>10</span>
    </span>
  );
}
