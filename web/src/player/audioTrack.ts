// Seamless audio: a second media element that follows the video.
//
// The video element keeps playing and is the clock. The selected audio track (or
// the night-mode mix of it) arrives as an audio-only fragmented MP4 that starts at
// the current position and plays here through MediaSource. Every 250 ms the drift
// against the video is measured: small drift is corrected by playback rate, large
// drift by seeking. If the stream cannot start or will not stay in sync, `onFail`
// tells the player to fall back to reloading the video with the wanted audio.
import { idPath } from "../types";

const MIME = 'audio/mp4; codecs="mp4a.40.2"';
const MediaSourceClass: typeof MediaSource | undefined =
  window.MediaSource ||
  (window as unknown as { ManagedMediaSource?: typeof MediaSource })
    .ManagedMediaSource;

/** Whether this browser can play the auxiliary audio stream at all. */
export const auxSupported = () =>
  Boolean(MediaSourceClass?.isTypeSupported(MIME));

export const SYNC_INTERVAL_MS = 250;
/** Drift below this is left alone. */
export const DRIFT_TOLERANCE = 0.04;
/** Drift above this is corrected by seeking instead of by rate. */
export const DRIFT_HARD = 0.35;
const RATE_NUDGE = 0.08;
const FADE_MS = 240;
const START_TIMEOUT_MS = 6000;
const MAX_HARD_RESYNCS = 5;
const RESYNC_WINDOW_MS = 30_000;

export interface AuxStats {
  state: "starting" | "active" | "failed" | "stopped";
  ordinal: number;
  night: boolean;
  drift: number;
  maxDrift: number;
  hardResyncs: number;
  loads: number;
  lead: number;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class AuxAudio {
  readonly audio = new Audio();
  readonly stats: AuxStats;
  private controller = new AbortController();
  private url?: string;
  private timer?: ReturnType<typeof setInterval>;
  private startTimer?: ReturnType<typeof setTimeout>;
  private fade?: number;
  private gain = 0;
  private volume = 1;
  private muted = false;
  private resyncs: number[] = [];
  private settledAt = 0;
  // Seeking an audio element takes time before sound resumes. The seek target is
  // moved ahead by this learned amount so the audio lands on the picture.
  private lead = 0.12;
  private calibrateAt = 0;
  private from = 0;
  private disposed = false;
  private listeners: (() => void)[] = [];
  constructor(
    private video: HTMLVideoElement,
    private itemId: string,
    readonly ordinal: number,
    readonly night: boolean,
    start: number,
    private onActive: () => void,
    private onFail: (reason: string) => void,
  ) {
    this.stats = {
      state: "starting",
      ordinal,
      night,
      drift: 0,
      maxDrift: 0,
      hardResyncs: 0,
      loads: 0,
      lead: 0,
    };
    // Read-only handles for diagnostics and browser tests.
    const debug = window as unknown as {
      __aetherAux?: AuxStats;
      __aetherAuxElement?: HTMLAudioElement;
    };
    debug.__aetherAux = this.stats;
    debug.__aetherAuxElement = this.audio;
    this.audio.preload = "auto";
    this.audio.volume = 0;
    const on = (name: keyof HTMLMediaElementEventMap, handler: () => void) => {
      video.addEventListener(name, handler);
      this.listeners.push(() => video.removeEventListener(name, handler));
    };
    on("seeking", () => this.follow(true));
    on("pause", () => this.audio.pause());
    on("waiting", () => this.audio.pause());
    on("ratechange", () => (this.audio.playbackRate = video.playbackRate));
    on("emptied", () => this.audio.pause());
    this.startTimer = setTimeout(() => {
      if (this.stats.state === "starting")
        this.fail("The audio stream did not start in time.");
    }, START_TIMEOUT_MS);
    this.load(start);
    this.timer = setInterval(() => this.follow(false), SYNC_INTERVAL_MS);
  }
  /** Apply the user's volume; the crossfade position scales both elements. */
  setVolume(volume: number, muted: boolean) {
    this.volume = Number.isFinite(volume) ? volume : 0.8;
    this.muted = muted;
    this.mix();
  }
  private mix() {
    this.audio.volume = Math.max(0, Math.min(1, this.volume * this.gain));
    this.audio.muted = this.muted;
    // The video is silenced by volume, not by `muted`: toggling `muted` makes
    // Chromium rebuild its audio clock and the picture stutters for a moment.
    this.video.muted = this.muted;
    this.video.volume = Math.max(0, Math.min(1, this.volume * (1 - this.gain)));
  }
  private ramp(target: number, done?: () => void) {
    cancelAnimationFrame(this.fade ?? 0);
    const from = this.gain;
    const started = performance.now();
    const step = () => {
      const t = Math.min(1, (performance.now() - started) / FADE_MS);
      this.gain = from + (target - from) * t;
      this.mix();
      if (t < 1) this.fade = requestAnimationFrame(step);
      else done?.();
    };
    // Hidden tabs do not run animation frames; finish at once there.
    if (document.hidden) {
      this.gain = target;
      this.mix();
      done?.();
    } else this.fade = requestAnimationFrame(step);
  }
  private buffered(position: number) {
    const ranges = this.audio.buffered;
    for (let n = 0; n < ranges.length; n++)
      if (position >= ranges.start(n) && position < ranges.end(n) - 0.05)
        return true;
    return false;
  }
  private fail(reason: string) {
    if (this.disposed || this.stats.state === "failed") return;
    this.stats.state = "failed";
    this.stop(false);
    this.onFail(reason);
  }
  private load(from: number) {
    if (!MediaSourceClass || !auxSupported()) {
      this.fail("Seamless audio is unavailable in this browser.");
      return;
    }
    this.controller.abort();
    this.controller = new AbortController();
    const signal = this.controller.signal;
    if (this.url) URL.revokeObjectURL(this.url);
    const source = new MediaSourceClass();
    this.url = URL.createObjectURL(source);
    this.audio.src = this.url;
    this.stats.loads++;
    const start = (this.from = Math.max(0, from));
    source.addEventListener(
      "sourceopen",
      () => {
        this.pump(source, start, signal).catch((error) => {
          if (!signal.aborted) this.fail(String(error?.message || error));
        });
      },
      { once: true },
    );
  }
  private append(
    buffer: SourceBuffer,
    action: () => void,
    signal: AbortSignal,
  ) {
    return new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(new DOMException("", "AbortError"));
      const done = () => {
        buffer.removeEventListener("error", failed);
        resolve();
      };
      const failed = () => {
        buffer.removeEventListener("updateend", done);
        reject(new Error("The browser could not decode the audio stream."));
      };
      buffer.addEventListener("updateend", done, { once: true });
      buffer.addEventListener("error", failed, { once: true });
      try {
        action();
      } catch (error) {
        buffer.removeEventListener("updateend", done);
        buffer.removeEventListener("error", failed);
        reject(error);
      }
    });
  }
  private async pump(source: MediaSource, start: number, signal: AbortSignal) {
    const buffer = source.addSourceBuffer(MIME);
    const query = new URLSearchParams({
      audio_index: String(this.ordinal),
      start_seconds: start.toFixed(3),
    });
    if (this.night) query.set("night", "true");
    const response = await fetch(
      `/api/v1/items/${idPath(this.itemId)}/audio?${query}`,
      { signal, credentials: "same-origin" },
    );
    if (!response.ok || !response.body)
      throw new Error(
        response.status === 503
          ? "The server has no free audio slot."
          : "The audio stream could not start.",
      );
    const origin = Number(response.headers.get("x-media-start-seconds"));
    buffer.timestampOffset = Number.isFinite(origin) ? origin : start;
    const reader = response.body.getReader();
    try {
      while (!signal.aborted) {
        // Backpressure: keep at most 30 s ahead of the picture.
        while (
          !signal.aborted &&
          buffer.buffered.length &&
          buffer.buffered.end(buffer.buffered.length - 1) -
            this.video.currentTime >
            30
        )
          await sleep(200);
        const { done, value } = await reader.read();
        if (done || signal.aborted) break;
        const before = this.video.currentTime - 20;
        if (
          before > 0 &&
          buffer.buffered.length &&
          buffer.buffered.start(0) < before
        )
          await this.append(buffer, () => buffer.remove(0, before), signal);
        await this.append(buffer, () => buffer.appendBuffer(value), signal);
        if (this.stats.state === "starting") this.follow(false);
      }
      if (!signal.aborted && source.readyState === "open" && !buffer.updating)
        source.endOfStream();
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  /** Seek the audio onto the picture, compensating for its start-up latency. */
  private jump(target: number, playing: boolean) {
    const ahead = playing ? this.lead * this.video.playbackRate : 0;
    this.audio.currentTime = this.buffered(target + ahead)
      ? target + ahead
      : target;
    this.calibrateAt = playing ? performance.now() + 500 : 0;
    this.settledAt = performance.now() + 1500;
  }
  /** Measure drift against the video and correct it. */
  private follow(seeking: boolean) {
    if (this.disposed || this.stats.state === "failed") return;
    const video = this.video;
    if (video.readyState === 0) {
      // The video source is being replaced; wait for its new timeline.
      this.audio.pause();
      return;
    }
    const target = video.currentTime;
    if (seeking) this.settledAt = performance.now() + 1000;
    if (!this.buffered(target)) {
      this.audio.pause();
      const ranges = this.audio.buffered;
      // The stream for this very point is already on its way.
      if (!ranges.length && Math.abs(target - this.from) < 1.5) return;
      const ahead =
        ranges.length &&
        ranges.start(0) > target &&
        ranges.start(0) - target < 2;
      // Outside what was fetched (a seek, or the picture ran past the audio): restart there.
      if (
        !ahead &&
        (seeking ||
          (this.stats.state === "active" &&
            ranges.length > 0 &&
            !video.paused &&
            video.readyState >= 3))
      ) {
        this.settledAt = performance.now() + 1000;
        this.load(target);
      }
      return;
    }
    const holding = video.paused || video.seeking || video.readyState < 3;
    const drift = this.audio.currentTime - target;
    if (this.stats.state === "starting") {
      this.jump(target, !holding);
      this.stats.state = "active";
      clearTimeout(this.startTimer);
      if (!holding) void this.audio.play().catch(() => {});
      this.ramp(1);
      this.onActive();
      return;
    }
    if (holding) {
      this.audio.pause();
      if (Math.abs(drift) > DRIFT_TOLERANCE) this.audio.currentTime = target;
      this.settledAt = performance.now() + 1000;
      return;
    }
    if (this.audio.paused) {
      this.jump(target, true);
      void this.audio.play().catch(() => {});
      return;
    }
    if (this.calibrateAt && performance.now() >= this.calibrateAt) {
      // First measurement after a jump: what is left is the latency error.
      this.calibrateAt = 0;
      this.lead = Math.max(0, Math.min(0.4, this.lead - drift * 0.7));
    }
    const settled = performance.now() > this.settledAt;
    this.stats.drift = drift;
    this.stats.lead = this.lead;
    if (settled)
      this.stats.maxDrift = Math.max(this.stats.maxDrift, Math.abs(drift));
    if (Math.abs(drift) > DRIFT_HARD) {
      this.audio.playbackRate = video.playbackRate;
      this.jump(target, true);
      if (settled) {
        const now = performance.now();
        this.resyncs = this.resyncs.filter((t) => now - t < RESYNC_WINDOW_MS);
        this.resyncs.push(now);
        this.stats.hardResyncs++;
        if (this.resyncs.length > MAX_HARD_RESYNCS)
          this.fail("Audio would not stay in sync.");
      }
      this.settledAt = performance.now() + 1000;
    } else if (Math.abs(drift) > DRIFT_TOLERANCE) {
      // Audio ahead of the picture plays slightly slower, behind slightly faster.
      const nudge = Math.max(-RATE_NUDGE, Math.min(RATE_NUDGE, drift * 0.8));
      this.audio.playbackRate = video.playbackRate * (1 - nudge);
    } else this.audio.playbackRate = video.playbackRate;
  }
  private stop(restoreVideo: boolean) {
    clearInterval(this.timer);
    clearTimeout(this.startTimer);
    cancelAnimationFrame(this.fade ?? 0);
    this.listeners.forEach((remove) => remove());
    this.listeners = [];
    this.controller.abort();
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
    this.gain = 0;
    if (restoreVideo || this.stats.state === "failed") {
      this.video.muted = this.muted;
      this.video.volume = Math.max(0, Math.min(1, this.volume));
    }
  }
  /**
   * Stop. `handover` leaves the video muted because another AuxAudio takes over
   * in the same tick; otherwise the video's own audio fades back in.
   */
  destroy(handover = false) {
    if (this.disposed) return;
    this.disposed = true;
    if (this.stats.state !== "failed") this.stats.state = "stopped";
    if (handover || this.gain === 0) {
      this.stop(!handover);
      return;
    }
    // Fade back to the video's own audio, then release the stream.
    clearInterval(this.timer);
    this.ramp(0, () => this.stop(true));
  }
}
