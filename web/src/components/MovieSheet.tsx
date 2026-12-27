import { language } from "./PlayerMenu";
import { isPgs } from "../types";
import { Lettering } from "./Lettering";
import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AudioLines,
  Captions,
  Download,
  Film,
  Play,
  RotateCcw,
  X,
} from "lucide-react";
import { useSpatialPresence } from "./useSpatialPresence";
import { api, aborted, message } from "../api";
import type { Title } from "../types";
import { idPath } from "../types";
import { useSession } from "../store";
import { previewsWelcome } from "../prefs";
import { titleId, useTitles, useTitleState } from "../titles";
import { TitleActions } from "./TitleActions";
import { Clip } from "./PreviewCard";
import { People, Scenes, TrailerButton, useExperience } from "./Immersion";
import {
  Genres,
  Meta,
  PlayIntentButton,
  TitleCard,
  hiRes,
  useSource,
} from "./shared";
import { FixMatch } from "./FixMatch";
import { OpticalArtwork, ambientStyle } from "../aether/OpticalArtwork";
import { cached } from "../aether/prefetch";

interface SheetContent {
  movie: Title;
  onPlay: (movie: Title) => void;
  onOpen: (title: Title) => void;
  onPerson: (name: string) => void;
  similar: Title[];
  collections: { id: string; title: string }[];
  onCollectionChanged: () => void;
}
export default function MovieSheet({
  movie,
  open,
  onClose,
  onPlay,
  ...content
}: SheetContent & { open: boolean; onClose: () => void }) {
  const spatial = useSpatialPresence(open);
  // On a phone the sheet follows the finger and closes when it is pulled down.
  const pull = useRef<number | null>(null);
  const pulled = (e: React.TouchEvent) =>
    pull.current === null
      ? 0
      : Math.max(0, e.changedTouches[0].clientY - pull.current);
  const release = (e: React.TouchEvent<HTMLDivElement>) => {
    const far = pulled(e) > 120;
    pull.current = null;
    e.currentTarget.style.transition = "translate 220ms ease-out";
    if (far) onClose();
    else e.currentTarget.style.translate = "";
  };
  const mood = movie.backdrop_url
    ? movie.artwork?.backdrop
    : movie.artwork?.poster;
  return (
    <Dialog.Root
      open={spatial.present}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay ref={spatial.overlay} className="dialog-overlay" />
        <Dialog.Content
          ref={spatial.panel}
          className="movie-sheet glass ambient-surface"
          aria-describedby="movie-synopsis"
          style={ambientStyle(mood)}
          onTouchStart={(e) => {
            const sheet = e.currentTarget;
            pull.current =
              matchMedia("(max-width: 640px)").matches &&
              e.touches.length === 1 &&
              sheet.scrollTop <= 0
                ? e.touches[0].clientY
                : null;
            sheet.style.transition = "none";
          }}
          onTouchMove={(e) => {
            const by = pulled(e);
            e.currentTarget.style.translate = by ? `0 ${by}px` : "";
          }}
          onTouchEnd={release}
          onTouchCancel={(e) => {
            pull.current = null;
            e.currentTarget.style.translate = "";
          }}
        >
          {/* Keyed inside the dialog: a similar title replaces the content, not the sheet. */}
          <Content key={movie.id} movie={movie} onPlay={onPlay} {...content} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
const formats: Record<string, string> = {
  ac3: "Dolby Digital",
  eac3: "Dolby Digital Plus",
  truehd: "Dolby TrueHD",
  hdmv_pgs_subtitle: "PGS",
};
const format = (codec?: string | null) =>
  formats[codec?.toLowerCase() || ""] || codec?.toUpperCase();
const speakers = (n: number) =>
  ({ 1: "Mono", 2: "Stereo", 6: "5.1", 8: "7.1" })[n] || `${n} channels`;
function Content({
  movie,
  onPlay,
  onOpen,
  onPerson,
  similar,
  collections,
  onCollectionChanged,
}: SheetContent) {
  const experience = useExperience(movie.id);
  const position =
    useTitleState(movie).position_ticks || movie.position_ticks || 0;
  const settled = useTitles((s) => titleId(movie) in s.states);
  const [clip, setClip] = useState(false);
  useEffect(() => {
    if (!previewsWelcome()) return;
    const timer = setTimeout(() => setClip(true), 1500);
    return () => clearTimeout(timer);
  }, []);
  const admin = useSession((s) => s.user?.is_admin);
  const [collectionName, setCollectionName] = useState("");
  const [saving, setSaving] = useState(false);
  const [collectionStatus, setCollectionStatus] = useState("");
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    top.current?.parentElement?.scrollTo(0, 0);
  }, []);
  const [detail, setDetail] = useState(movie);
  const [error, setError] = useState("");
  const source = useSource(movie.id);
  useEffect(() => {
    const controller = new AbortController();
    cached<Title>(`/api/v1/movies/${idPath(movie.id)}`)
      .then((detail) => {
        if (!controller.signal.aborted) setDetail(detail);
      })
      .catch((error) => {
        if (!aborted(error)) setError(message(error));
      });
    return () => controller.abort();
  }, [movie.id]);
  // The list response already carries the palette, so the mood is there before the detail loads.
  const mood = detail.backdrop_url
    ? (detail.artwork?.backdrop ?? movie.artwork?.backdrop)
    : (detail.artwork?.poster ?? movie.artwork?.poster);
  const audio =
    source?.MediaStreams.filter((stream) => stream.Type === "Audio") || [];
  const subtitles =
    source?.MediaStreams.filter((stream) => stream.Type === "Subtitle") || [];
  return (
    <>
      <div className="sheet-art" ref={top}>
        <OpticalArtwork
          src={hiRes(detail.backdrop_url) || detail.poster_url}
          info={mood}
          eager
        />
        {clip && <Clip id={movie.id} muted onEnded={() => setClip(false)} />}
        <div className="sheet-shade" />
      </div>
      <Dialog.Close
        className="sheet-close icon-button glass"
        aria-label="Close movie details"
      >
        <X size={21} />
      </Dialog.Close>
      <div className="sheet-body">
        <Dialog.Title>
          <Lettering item={detail} />
        </Dialog.Title>
        <Meta item={detail} source={source} />
        <Genres item={detail} />
        <div className="sheet-actions">
          <PlayIntentButton
            item={detail}
            className="primary-button"
            disabled={Boolean(error)}
            onClick={() =>
              onPlay(
                position ? { ...detail, position_ticks: position } : detail,
              )
            }
          >
            <Play size={18} fill="currentColor" />{" "}
            {position ? "Resume" : "Play"}
          </PlayIntentButton>
          {/* What arrives later joins at the end, so no button moves under a finger. */}
          <TitleActions item={movie} />
          {position > 0 && (
            <button
              className="glass-button"
              onClick={() => onPlay({ ...detail, position_ticks: 0 })}
            >
              <RotateCcw size={17} /> From the start
            </button>
          )}
          {settled && (
            <TrailerButton title={detail.title} experience={experience} />
          )}
        </div>
        <div className="sheet-progress-line">
          {position > 0 && detail.runtime_seconds ? (
            <div className="sheet-progress">
              <span>
                <i
                  style={{
                    width: `${Math.min(100, position / 100000 / detail.runtime_seconds)}%`,
                  }}
                />
              </span>
              {Math.max(
                1,
                Math.ceil((detail.runtime_seconds - position / 1e7) / 60),
              )}{" "}
              min left
            </div>
          ) : null}
          {detail.runtime_seconds ? (
            <span className="sheet-ends">
              {position > 0 ? "Ends" : "Start now and it ends"} at{" "}
              {new Date(
                Date.now() + detail.runtime_seconds * 1000 - position / 1e4,
              ).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </span>
          ) : null}
        </div>
        <Dialog.Description id="movie-synopsis" className="sheet-synopsis">
          {detail.overview || "No synopsis available yet."}
        </Dialog.Description>
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
        <div className="spec-grid">
          <div>
            <span>
              <Film size={15} /> VIDEO
            </span>
            <p>
              {source?.Container?.toUpperCase() || "Source format"}{" "}
              {source?.MediaStreams.find(
                (s) => s.Type === "Video",
              )?.Codec?.toUpperCase()}
            </p>
            <p>
              {source?.MediaStreams.find((s) => s.Type === "Video")?.Width
                ? `${source.MediaStreams.find((s) => s.Type === "Video")?.Width} × ${source.MediaStreams.find((s) => s.Type === "Video")?.Height}`
                : "Details appear when probed"}
            </p>
            <p>
              <a
                className="download-link"
                href={`/api/v1/items/${idPath(movie.id)}/stream?mode=direct`}
                download={`${detail.title.replace(/[\\/:*?"<>|]/g, "")}${detail.year ? ` (${detail.year})` : ""}.${source?.Container?.split(",")[0] || "mkv"}`}
              >
                <Download size={14} /> Download
                {source?.Size
                  ? ` · ${(source.Size / 1024 ** 3).toFixed(1)} GB`
                  : ""}
              </a>
            </p>
          </div>
          <div>
            <span>
              <AudioLines size={15} /> AUDIO
            </span>
            {audio.length ? (
              audio.map((track) => (
                <p key={track.Index}>
                  {language(track.Language)} · {format(track.Codec)}
                  {track.Channels ? ` · ${speakers(track.Channels)}` : ""}
                  {track.IsDefault ? " · Default" : ""}
                </p>
              ))
            ) : (
              <p>No audio metadata</p>
            )}
          </div>
          <div>
            <span>
              <Captions size={15} /> SUBTITLES
            </span>
            {subtitles.length ? (
              subtitles.map((track) => (
                <p key={track.Index}>
                  {language(track.Language)} · {format(track.Codec)}
                  {track.IsForced ? " · Forced" : ""}
                  {!track.IsTextSubtitleStream && !isPgs(track)
                    ? " · Native app only"
                    : ""}
                </p>
              ))
            ) : (
              <p>No subtitle tracks</p>
            )}
          </div>
        </div>
        {/* Everything below waits for its data, so what is being read stays put. */}
        <People people={experience?.people || []} onPerson={onPerson} />
        <Scenes
          id={movie.id}
          chapters={experience?.chapters || []}
          onStart={(seconds) =>
            onPlay({ ...detail, position_ticks: seconds * 1e7 })
          }
        />
        {experience && <FixMatch key={movie.id} item={movie} />}
        {admin && experience && (
          <details className="collection-edit">
            <summary>Manage collection</summary>
            <p>
              Add this movie to an existing collection, or enter a new
              collection name.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setSaving(true);
                setCollectionStatus("");
                void api("/api/v1/movies/" + idPath(movie.id) + "/collection", {
                  method: "POST",
                  body: JSON.stringify({ name: collectionName }),
                })
                  .then(() => {
                    setCollectionStatus("Added to collection.");
                    onCollectionChanged();
                  })
                  .catch((e) => setCollectionStatus(message(e)))
                  .finally(() => setSaving(false));
              }}
            >
              <label>
                Collection name
                <input
                  list="collection-names"
                  value={collectionName}
                  onChange={(e) => setCollectionName(e.target.value)}
                  maxLength={120}
                  required
                  disabled={saving}
                />
              </label>
              <datalist id="collection-names">
                {collections.map((c) => (
                  <option key={c.id} value={c.title} />
                ))}
              </datalist>
              <button
                className="secondary-button"
                disabled={saving || !collectionName.trim()}
              >
                {saving ? "Adding…" : "Add to collection"}
              </button>
              <p role="status">{collectionStatus}</p>
            </form>
          </details>
        )}
        {/* Last: it arrives after the sheet opens, so nothing below may move. */}
        {experience && similar.length > 0 && (
          <section className="similar-titles">
            <h3>More like this</h3>
            <div>
              {similar.map((t) => (
                <TitleCard key={t.id} item={t} onOpen={onOpen} compact />
              ))}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
