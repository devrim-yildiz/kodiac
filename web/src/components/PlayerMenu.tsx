import { Fragment, useRef, useState } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  AudioLines,
  Captions,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FastForward,
  FileUp,
  Gauge,
  Info,
  Moon,
  MoreHorizontal,
  TextSearch,
  Timer,
  Type,
} from "lucide-react";
import { canBuffer } from "../player/engine";
import { usePlayer } from "../store";
import type { StreamMode } from "../store";
import { OWN_SUBTITLES, spokenTracks } from "../player/lines";
import { isPgs } from "../types";
import type { Source, Stream, SubtitleRole, Title } from "../types";
import { usePrefs } from "../prefs";
import "../player-menu.css";

// Files use both three-letter codes; browsers only know the second one.
const codes: Record<string, string> = {
  alb: "sqi",
  arm: "hye",
  baq: "eus",
  chi: "zho",
  cze: "ces",
  dut: "nld",
  fre: "fra",
  geo: "kat",
  ger: "deu",
  gre: "ell",
  ice: "isl",
  mac: "mkd",
  may: "msa",
  per: "fas",
  rum: "ron",
  slo: "slk",
  wel: "cym",
};
const spell = (value: string, locale?: string) => {
  const code = codes[value] || value;
  try {
    const name =
      new Intl.DisplayNames([locale || code], {
        type: "language",
        fallback: "none",
      }).of(code) || value.toUpperCase();
    return name[0].toLocaleUpperCase(locale || code) + name.slice(1);
  } catch {
    return value;
  }
};
const spelled = new Map<string, string>();
/** The name of a language in that language, as people look for their own. */
export const language = (value?: string) => {
  if (!value || value === "und") return "Unknown language";
  if (!spelled.has(value)) spelled.set(value, spell(value));
  return spelled.get(value)!;
};
export const roleLabel: Record<SubtitleRole, string> = {
  full: "Full subtitles",
  signs_songs: "Signs & Songs",
  forced: "Forced only",
  sdh: "SDH",
  commentary: "Commentary",
};
// Approximate hourly size at the default transcode bitrates (video plus audio).
const qualities: [number, string][] = [
  [2160, "About 9 GB per hour"],
  [1440, "About 5 GB per hour"],
  [1080, "About 4 GB per hour"],
  [720, "About 2 GB per hour"],
  [480, "About 1 GB per hour"],
];
const speeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const naps: [string, string][] = [
  ["off", "Off"],
  ["15", "15 minutes"],
  ["30", "30 minutes"],
  ["45", "45 minutes"],
  ["60", "1 hour"],
  ["90", "1 hour 30 minutes"],
  ["end", "When this ends"],
];
const sizes = ["small", "medium", "large", "huge"] as const;
const layouts: Record<number, string> = {
  1: "Mono",
  2: "Stereo",
  6: "5.1 surround",
  8: "7.1 surround",
};
const soundOf = (t: Stream) =>
  [
    t.Channels && (layouts[t.Channels] || `${t.Channels} channels`),
    t.Codec?.toUpperCase().replace("EAC3", "Dolby Digital Plus"),
    /atmos/i.test(t.Title || "") && "Atmos",
    /comment/i.test(t.Title || "") && "Commentary",
  ]
    .filter(Boolean)
    .join(" · ");
/** Picture height; cinemascope files are short, so their width decides too. */
function sourceHeight(video?: Stream) {
  const width = video?.Width ?? 0;
  const byWidth =
    width >= 3840
      ? 2160
      : width >= 2560
        ? 1440
        : width >= 1920
          ? 1080
          : width >= 1280
            ? 720
            : 0;
  return Math.max(video?.Height ?? 0, byWidth);
}

/** Audio, subtitles, quality, sound and delivery for the open title. The player owns every change. */
export function PlayerMenu({
  item,
  source,
  open,
  onOpenChange,
  container,
  currentAudio,
  audioStatus,
  subtitleStatus,
  onAudio,
  onSubtitle,
  onSubtitleFile,
  onNight,
  onMode,
  onQuality,
  onFacts,
  onSearch,
}: {
  item: Title;
  source: Source | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Fullscreen shows only the player's own subtree, so the menu portals into it. */
  container: HTMLElement | null;
  currentAudio: number;
  audioStatus: string;
  subtitleStatus: string;
  onAudio: (ordinal: string) => void;
  onSubtitle: (index: string) => void;
  onSubtitleFile: () => void;
  onNight: (night: boolean) => void;
  onMode: (mode: StreamMode) => void;
  onQuality: (quality: number | null) => void;
  onFacts: () => void;
  onSearch: () => void;
}) {
  const {
    autopilot,
    night,
    engineNight,
    audioIndex,
    subtitleIndex,
    ownSubtitles,
    mode,
    quality,
    seamless,
    rate,
    sleep,
    subtitleDelay,
    patch,
  } = usePlayer();
  const { subtitleSize, change } = usePrefs();
  const [menuPane, setMenuPane] = useState("root");
  const touched = useRef(false);
  const tracks = source?.MediaStreams || [];
  const audioTracks = tracks.filter((s) => s.Type === "Audio");
  const video = tracks.find((s) => s.Type === "Video");
  const soundStatus = night ? "Night mode" : "Studio Original";
  const transcodeAudio = engineNight
    ? "aac"
    : audioTracks[audioIndex ?? 0]?.Codec;
  const canTranscode = canBuffer("transcode", item, transcodeAudio);
  // shortcut: assumes the default server limit of 1080p for Auto conversions; read the setting when it becomes user-visible here.
  const qualityStatus =
    quality != null
      ? `${quality}p`
      : mode === "transcode"
        ? `Auto · ${Math.min(sourceHeight(video) || 1080, 1080)}p`
        : "Auto · Original quality";
  const subtitleRole = (index: number) =>
    autopilot?.subtitles.find((t) => t.index === index)?.role;
  const subtitles = tracks.filter((s) => s.Type === "Subtitle");
  // A Blu-ray can bring forty tracks: those are sorted into their languages.
  const grouped = subtitles.length > 8;
  const chosen = subtitles.find((t) => t.Index === subtitleIndex)?.Language;
  const [spread, setSpread] = useState<string>();
  const byLanguage = new Map<string, Stream[]>();
  if (grouped)
    for (const t of subtitles) {
      const code = t.Language || "und";
      byLanguage.set(code, [...(byLanguage.get(code) || []), t]);
    }
  const own = navigator.languages.map((l) => language(l.slice(0, 2)));
  const rank = (code: string) => {
    const place = own.indexOf(language(code));
    return code === chosen ? -1 : place < 0 ? own.length : place;
  };
  const groups: [string, Stream[]][] = grouped
    ? [...byLanguage].sort(
        ([a], [b]) =>
          rank(a) - rank(b) || language(a).localeCompare(language(b)),
      )
    : [["all", subtitles]];
  /** One subtitle track; inside an opened language only what sets it apart. */
  const track = (t: Stream, among?: Stream[], n = 0) => {
    const role = subtitleRole(t.Index);
    const kind =
      role && role !== "full"
        ? roleLabel[role]
        : !role && t.IsForced
          ? "Forced"
          : "";
    const unreadable = !t.IsTextSubtitleStream && !isPgs(t);
    const twin =
      among && among.some((o) => o !== t && subtitleRole(o.Index) === role);
    return (
      <Menu.RadioItem
        key={t.Index}
        className={`menu-item ${among ? "is-version" : ""}`}
        value={String(t.Index)}
        disabled={unreadable}
      >
        <span>
          {among
            ? [
                kind || "Full subtitles",
                twin && (t.Title || `Version ${n + 1}`),
                twin && (isPgs(t) ? "Picture" : "Text"),
              ]
                .filter((x, i, all) => x && all.indexOf(x) === i)
                .join(" · ")
            : language(t.Language) + (kind && ` · ${kind}`)}
          {unreadable && " · Native app only"}
        </span>
        <Menu.ItemIndicator>
          <Check size={16} />
        </Menu.ItemIndicator>
      </Menu.RadioItem>
    );
  };
  return (
    <>
      {container && (
        <button
          className="icon-button captions-button"
          aria-label="Subtitle choices"
          data-tip="Subtitles"
          aria-haspopup="menu"
          onClick={() => {
            onOpenChange(true);
            setMenuPane("subtitles");
            setSpread(chosen);
          }}
        >
          <Captions size={24} />
        </button>
      )}
      <Menu.Root
        open={open}
        onOpenChange={(v) => {
          onOpenChange(v);
          setMenuPane("root");
        }}
      >
        {/* Touch opens on release: the sheet covers this button, so opening on press would
          let the same tap click whatever lands under the finger. */}
        <Menu.Trigger
          asChild
          onPointerDown={(e) => {
            touched.current = e.pointerType === "touch";
            if (touched.current) e.preventDefault();
          }}
          onClick={() => {
            if (touched.current) onOpenChange(!open);
            touched.current = false;
          }}
        >
          <button
            className="icon-button"
            aria-label="Playback settings"
            data-tip="Settings"
          >
            <MoreHorizontal size={25} />
          </button>
        </Menu.Trigger>
        <Menu.Portal container={container}>
          <Menu.Content
            className="menu playback-menu"
            side="top"
            sideOffset={12}
            align="end"
            aria-label="Audio, subtitles and sound"
          >
            {menuPane === "root" ? (
              <>
                <Menu.Item
                  className="menu-item sheet-row"
                  aria-label={`Audio: ${audioStatus}`}
                  onSelect={(e) => {
                    e.preventDefault();
                    setMenuPane("audio");
                  }}
                >
                  <AudioLines size={20} />
                  <span className="sheet-copy">
                    <strong>Audio</strong>
                    <small data-testid="audio-status">{audioStatus}</small>
                    <small data-testid="sound-status">{soundStatus}</small>
                  </span>
                  <ChevronRight size={16} />
                </Menu.Item>
                <Menu.Item
                  className="menu-item sheet-row"
                  aria-label={`Subtitles: ${subtitleStatus}`}
                  onSelect={(e) => {
                    e.preventDefault();
                    setMenuPane("subtitles");
                    setSpread(chosen);
                  }}
                >
                  <Captions size={20} />
                  <span className="sheet-copy">
                    <strong>Subtitles</strong>
                    <small data-testid="subtitle-status">
                      {subtitleStatus}
                    </small>
                  </span>
                  <ChevronRight size={16} />
                </Menu.Item>
                <Menu.Item
                  className="menu-item sheet-row"
                  aria-label={`Quality: ${qualityStatus}`}
                  onSelect={(e) => {
                    e.preventDefault();
                    setMenuPane("quality");
                  }}
                >
                  <Gauge size={20} />
                  <span className="sheet-copy">
                    <strong>Quality</strong>
                    <small data-testid="quality-status">{qualityStatus}</small>
                  </span>
                  <ChevronRight size={16} />
                </Menu.Item>
                <Menu.Item
                  className="menu-item sheet-row"
                  aria-label={`Speed: ${rate}×`}
                  onSelect={(e) => {
                    e.preventDefault();
                    setMenuPane("speed");
                  }}
                >
                  <FastForward size={20} />
                  <span className="sheet-copy">
                    <strong>Speed</strong>
                    <small>{rate === 1 ? "Normal" : `${rate}×`}</small>
                  </span>
                  <ChevronRight size={16} />
                </Menu.Item>
                <Menu.Item
                  className="menu-item sheet-row"
                  aria-label="Sleep timer"
                  onSelect={(e) => {
                    e.preventDefault();
                    setMenuPane("sleep");
                  }}
                >
                  <Timer size={20} />
                  <span className="sheet-copy">
                    <strong>Sleep timer</strong>
                    <small>
                      {sleep == null
                        ? "Off"
                        : sleep === "end"
                          ? "When this ends"
                          : `${Math.max(1, Math.ceil((sleep - Date.now()) / 60000))} min left`}
                    </small>
                  </span>
                  <ChevronRight size={16} />
                </Menu.Item>
                {spokenTracks(source).length > 0 && (
                  <Menu.Item
                    className="menu-item sheet-row"
                    onSelect={onSearch}
                  >
                    <TextSearch size={20} />
                    <span className="sheet-copy">
                      <strong>Find a line</strong>
                      <small>Jump to a scene by what is said</small>
                    </span>
                  </Menu.Item>
                )}
                <Menu.Separator className="menu-separator" />
                <Menu.Item
                  className="menu-item sheet-advanced"
                  onSelect={(e) => {
                    e.preventDefault();
                    setMenuPane("advanced");
                  }}
                >
                  Advanced
                  <ChevronRight size={16} />
                </Menu.Item>
              </>
            ) : (
              <>
                <Menu.Item
                  className="menu-item"
                  onSelect={(e) => {
                    e.preventDefault();
                    setMenuPane("root");
                  }}
                >
                  <ChevronLeft size={17} /> Back
                </Menu.Item>
                <Menu.Separator className="menu-separator" />
                {menuPane === "audio" ? (
                  <>
                    <Menu.Label className="menu-label">Audio</Menu.Label>
                    <div className="menu-scroll">
                      <Menu.RadioGroup
                        value={String(currentAudio)}
                        onValueChange={onAudio}
                      >
                        {audioTracks.map((t, index) => (
                          <Menu.RadioItem
                            key={t.Index}
                            value={String(index)}
                            className="menu-item"
                          >
                            <span className="sheet-copy">
                              <strong>{language(t.Language)}</strong>
                              <small>{soundOf(t)}</small>
                            </span>
                            <Menu.ItemIndicator>
                              <Check size={16} />
                            </Menu.ItemIndicator>
                          </Menu.RadioItem>
                        ))}
                      </Menu.RadioGroup>
                    </div>
                    <Menu.Separator className="menu-separator" />
                    <Menu.CheckboxItem
                      className="menu-item sheet-row"
                      aria-label={`Sound: ${soundStatus}`}
                      checked={night}
                      disabled={!audioTracks.length}
                      onCheckedChange={(checked) => onNight(checked === true)}
                      onSelect={(e) => e.preventDefault()}
                    >
                      <Moon size={20} />
                      <span className="sheet-copy">
                        <strong>Sound</strong>
                        <small data-testid="sound-status">{soundStatus}</small>
                      </span>
                      <span
                        className={`sheet-switch ${night ? "is-on" : ""}`}
                        aria-hidden="true"
                      />
                    </Menu.CheckboxItem>
                  </>
                ) : menuPane === "subtitles" ? (
                  <>
                    <Menu.Label className="menu-label">Subtitles</Menu.Label>
                    <div className="menu-scroll">
                      <Menu.RadioGroup
                        value={String(subtitleIndex ?? -1)}
                        onValueChange={onSubtitle}
                      >
                        <Menu.RadioItem className="menu-item" value="-1">
                          Off
                          <Menu.ItemIndicator>
                            <Check size={16} />
                          </Menu.ItemIndicator>
                        </Menu.RadioItem>
                        {ownSubtitles && (
                          <Menu.RadioItem
                            className="menu-item"
                            value={String(OWN_SUBTITLES)}
                          >
                            <span className="menu-file">
                              {ownSubtitles.name}
                            </span>
                            <Menu.ItemIndicator>
                              <Check size={16} />
                            </Menu.ItemIndicator>
                          </Menu.RadioItem>
                        )}
                        {groups.map(([code, list]) =>
                          grouped && list.length > 1 ? (
                            <Fragment key={code}>
                              <Menu.Item
                                className="menu-item menu-language"
                                aria-expanded={spread === code}
                                onSelect={(e) => {
                                  e.preventDefault();
                                  setSpread(spread === code ? "" : code);
                                }}
                              >
                                <span>{language(code)}</span>
                                <small>{list.length} versions</small>
                                <ChevronDown size={16} />
                              </Menu.Item>
                              {spread === code &&
                                list.map((t, n) => track(t, list, n))}
                            </Fragment>
                          ) : (
                            list.map((t) => track(t))
                          ),
                        )}
                      </Menu.RadioGroup>
                    </div>
                    <Menu.Separator className="menu-separator" />
                    <Menu.Item
                      className="menu-item"
                      onSelect={(e) => {
                        e.preventDefault();
                        change({
                          subtitleSize:
                            sizes[
                              (sizes.indexOf(subtitleSize) + 1) % sizes.length
                            ],
                        });
                      }}
                    >
                      <Type size={18} />
                      <span className="sheet-copy">
                        <strong>Text size</strong>
                        <small>
                          {subtitleSize[0].toUpperCase() +
                            subtitleSize.slice(1)}
                        </small>
                      </span>
                    </Menu.Item>
                    {subtitleIndex != null && (
                      <div className="menu-stepper" role="none">
                        <span className="sheet-copy">
                          <strong>Timing</strong>
                          <small aria-live="polite">
                            {subtitleDelay
                              ? `${Math.abs(subtitleDelay).toFixed(1)} s ${subtitleDelay > 0 ? "later" : "earlier"}`
                              : "As in the file"}
                          </small>
                        </span>
                        <Menu.Item
                          className="menu-item"
                          aria-label="Subtitles earlier"
                          onSelect={(e) => {
                            e.preventDefault();
                            patch({
                              subtitleDelay:
                                Math.round(subtitleDelay * 10 - 5) / 10,
                            });
                          }}
                        >
                          −0.5 s
                        </Menu.Item>
                        <Menu.Item
                          className="menu-item"
                          aria-label="Subtitles later"
                          onSelect={(e) => {
                            e.preventDefault();
                            patch({
                              subtitleDelay:
                                Math.round(subtitleDelay * 10 + 5) / 10,
                            });
                          }}
                        >
                          +0.5 s
                        </Menu.Item>
                      </div>
                    )}
                    <Menu.Item className="menu-item" onSelect={onSubtitleFile}>
                      <FileUp size={18} /> Open a subtitle file
                    </Menu.Item>
                  </>
                ) : menuPane === "speed" ? (
                  <>
                    <Menu.Label className="menu-label">Speed</Menu.Label>
                    <Menu.RadioGroup
                      value={String(rate)}
                      onValueChange={(v) => patch({ rate: Number(v) })}
                    >
                      {speeds.map((n) => (
                        <Menu.RadioItem
                          key={n}
                          className="menu-item"
                          value={String(n)}
                        >
                          {n === 1 ? "Normal" : `${n}×`}
                          <Menu.ItemIndicator>
                            <Check size={16} />
                          </Menu.ItemIndicator>
                        </Menu.RadioItem>
                      ))}
                    </Menu.RadioGroup>
                  </>
                ) : menuPane === "sleep" ? (
                  <>
                    <Menu.Label className="menu-label">Sleep timer</Menu.Label>
                    {naps.map(([value, label]) => (
                      <Menu.Item
                        key={value}
                        className="menu-item"
                        onSelect={() =>
                          patch({
                            sleep:
                              value === "off"
                                ? null
                                : value === "end"
                                  ? "end"
                                  : Date.now() + Number(value) * 60_000,
                          })
                        }
                      >
                        {label}
                        {(value === "off" && sleep == null) ||
                        value === sleep ? (
                          <Check size={16} />
                        ) : null}
                      </Menu.Item>
                    ))}
                  </>
                ) : menuPane === "quality" ? (
                  <>
                    <Menu.Label className="menu-label">Quality</Menu.Label>
                    <Menu.RadioGroup
                      value={quality == null ? "auto" : String(quality)}
                      onValueChange={(v) =>
                        onQuality(v === "auto" ? null : Number(v))
                      }
                    >
                      <Menu.RadioItem className="menu-item" value="auto">
                        <span className="sheet-copy">
                          <strong>Auto</strong>
                          <small>Original quality</small>
                        </span>
                        <Menu.ItemIndicator>
                          <Check size={16} />
                        </Menu.ItemIndicator>
                      </Menu.RadioItem>
                      {qualities
                        .filter(
                          ([height]) => height <= (sourceHeight(video) || 2160),
                        )
                        .map(([height, hint]) => (
                          <Menu.RadioItem
                            key={height}
                            className="menu-item"
                            value={String(height)}
                            disabled={!canTranscode}
                          >
                            <span className="sheet-copy">
                              <strong>{height}p</strong>
                              <small>{hint}</small>
                            </span>
                            <Menu.ItemIndicator>
                              <Check size={16} />
                            </Menu.ItemIndicator>
                          </Menu.RadioItem>
                        ))}
                    </Menu.RadioGroup>
                  </>
                ) : (
                  <>
                    <Menu.Item className="menu-item" onSelect={onFacts}>
                      <Info size={18} /> Playback details
                    </Menu.Item>
                    <Menu.Label className="menu-label">Delivery</Menu.Label>
                    <Menu.RadioGroup
                      value={mode}
                      onValueChange={(v) => onMode(v as StreamMode)}
                    >
                      {(["direct", "remux", "transcode"] as const).map(
                        (option) => (
                          <Menu.RadioItem
                            key={option}
                            className="menu-item"
                            value={option}
                            disabled={
                              option !== "direct" &&
                              !canBuffer(option, item, transcodeAudio)
                            }
                          >
                            {option === "direct"
                              ? "Direct play"
                              : option === "remux"
                                ? "Remux · original quality"
                                : "Transcode · H.264"}
                            <Menu.ItemIndicator>
                              <Check size={16} />
                            </Menu.ItemIndicator>
                          </Menu.RadioItem>
                        ),
                      )}
                    </Menu.RadioGroup>
                    {seamless === "fallback" && (
                      <p className="sheet-note" role="note">
                        Seamless audio was unavailable, so the video was
                        reloaded at the same position.
                      </p>
                    )}
                  </>
                )}
              </>
            )}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    </>
  );
}
