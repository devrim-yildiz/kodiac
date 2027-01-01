import { useCallback, useEffect, useRef, useState } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Film,
  LoaderCircle,
  Star,
  Tv,
} from "lucide-react";
import { aborted, message } from "../api";
import { OpticalArtwork } from "../aether/OpticalArtwork";
import { cached, useAetherPrefetch } from "../aether/prefetch";
import { closePreview, previewIntent } from "../preview";
import { useTitles } from "../titles";
import type { Source, Title } from "../types";
import { idPath, runtime } from "../types";

/** A button that starts playback; resting on it prewarms the item (see useAetherPrefetch). */
const count = (n = 0, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
export function PlayIntentButton({
  item,
  children,
  ...props
}: { item: Title } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const intent = useAetherPrefetch(item, true);
  return (
    <button {...props} {...intent}>
      {children}
    </button>
  );
}
export function Loading({
  label = "Loading your library…",
}: {
  label?: string;
}) {
  return (
    <div className="loading-state" role="status">
      <LoaderCircle size={22} className="spin" />
      {label}
    </div>
  );
}
export function Empty({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <Film size={32} strokeWidth={1} />
      <h3>{title}</h3>
      <p>{children}</p>
      {action}
    </div>
  );
}
export function Quality({ source }: { source?: Source | null }) {
  const video = source?.MediaStreams.find((stream) => stream.Type === "Video");
  return (
    <>
      {video?.Width && video.Width >= 3840 ? (
        <span className="quality-badge">4K UHD</span>
      ) : video?.Height && video.Height >= 1080 ? (
        <span className="quality-badge">HD</span>
      ) : null}
      {video?.VideoRange &&
        ["HDR10", "HLG", "HDR", "DolbyVision"].includes(video.VideoRange) && (
          <span className="quality-badge">
            {video.VideoRange === "DolbyVision"
              ? "DOLBY VISION"
              : video.VideoRange}
          </span>
        )}
    </>
  );
}
/** 4K, HDR and Dolby marks the catalogue already knows, without asking for the file. */
export function Marks({ item }: { item: Title }) {
  return item.quality?.map((name) => (
    <span key={name} className="quality-badge">
      {name}
    </span>
  ));
}
export function useSource(id?: string) {
  const [source, setSource] = useState<Source | null>(null);
  useEffect(() => {
    setSource(null);
    if (!id) return;
    const controller = new AbortController();
    cached<{ MediaSources: Source[] }>(`/Items/${idPath(id)}/PlaybackInfo`)
      .then((data) => {
        if (!controller.signal.aborted) setSource(data.MediaSources[0] || null);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [id]);
  return source;
}
export function Meta({
  item,
  source,
}: {
  item: Title;
  source?: Source | null;
}) {
  return (
    <div className="metadata">
      {item.year ? <span>{item.year}</span> : null}
      <span>
        {item.kind === "show"
          ? `${count(item.season_count, "season")} · ${count(item.episode_count, "episode")}`
          : runtime(item.runtime_seconds)}
      </span>
      {item.rating != null && (
        <span className="metadata-rating">
          <Star size={13} fill="currentColor" aria-hidden="true" />
          <span className="sr-only">Rating</span>
          {item.rating.toFixed(1)}
        </span>
      )}
      {item.quality?.length ? (
        <Marks item={item} />
      ) : (
        <Quality source={source} />
      )}
    </div>
  );
}
export function Genres({ item }: { item: Title }) {
  return (
    <div className="genres">
      <span>
        {item.kind === "show"
          ? "SERIES"
          : item.kind === "episode"
            ? "EPISODE"
            : "FILM"}
      </span>
      {item.genres?.map((genre) => (
        <span key={genre.id}>{genre.name}</span>
      ))}
    </div>
  );
}
/** Full-width artwork asks for the high-resolution file, on phones for one that fits them. */
export const hiRes = (url?: string | null, width = innerWidth) =>
  url &&
  `${url}${url.includes("?") ? "&" : "?"}size=${width < 768 ? "medium" : "large"}`;

/** Cards show a small copy: a home page of posters weighs a tenth. */
export const card = (url?: string | null) =>
  url?.endsWith("/poster") ? `${url}?size=small` : url;
export function TitleCard({
  item,
  onOpen,
  compact = false,
}: {
  item: Title;
  onOpen: (item: Title) => void;
  compact?: boolean;
}) {
  const intent = useAetherPrefetch(item);
  const finished = useTitles((s) => s.finished.has(item.id));
  return (
    <button
      className="title-card group"
      data-title-id={item.id}
      onClick={() => {
        closePreview();
        onOpen(item);
      }}
      aria-label={`Details for ${item.title}`}
      {...intent}
      {...previewIntent(item)}
    >
      <div className="poster-wrap">
        <OpticalArtwork
          info={item.artwork?.poster}
          src={card(
            item.poster_url ||
              (item.kind === "show"
                ? `/api/v1/shows/${idPath(item.id)}/images/poster`
                : `/api/v1/items/${idPath(item.id)}/poster`),
          )}
          title={item.title}
        />
        {item.rating != null && (
          <span className="rating-badge">
            <Star size={10} className="inline-block" aria-hidden="true" />{" "}
            {item.rating.toFixed(1)}
          </span>
        )}
        {!compact && item.quality?.length ? (
          <div className="poster-quality">
            <Marks item={{ ...item, quality: item.quality.slice(0, 2) }} />
          </div>
        ) : null}
        {!compact && item.genres?.length ? (
          <span className="poster-tags" aria-hidden="true">
            {item.genres
              .slice(0, 2)
              .map((g) => g.name)
              .join(" · ")}
          </span>
        ) : null}
        {finished && (
          <span className="poster-seen">
            <Check size={13} strokeWidth={3} aria-hidden="true" />
            <span className="sr-only">Watched</span>
          </span>
        )}
        <span className="poster-type">
          {item.kind === "show" ? (
            <>
              <Tv size={13} /> SERIES
            </>
          ) : (
            <>
              <Film size={13} /> FILM
            </>
          )}
        </span>
      </div>
      <h3>{item.title}</h3>
      <p>
        {item.kind === "show"
          ? count(item.season_count, "season")
          : [item.year, runtime(item.runtime_seconds)]
              .filter(Boolean)
              .join(" · ")}
      </p>
    </button>
  );
}
/** A full-width shelf that runs off the screen edge, with arrows for the mouse. */
export function ScrollRow({
  title,
  className,
  trackClass,
  children,
}: {
  title: string;
  className: string;
  trackClass: string;
  children: ReactNode;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = track.current;
    if (!el) return;
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setEdges((e) =>
      e.left === left && e.right === right ? e : { left, right },
    );
  }, []);
  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure, children]);
  const move = (direction: number) =>
    track.current?.scrollBy({
      left: direction * track.current.clientWidth * 0.8,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  return (
    <section className={`shelf ${className}`}>
      <SectionHeading title={title} />
      <div className="shelf-viewport">
        <div
          className={`shelf-track ${trackClass}`}
          ref={track}
          onScroll={measure}
        >
          {children}
        </div>
        {edges.left && (
          <button
            className="shelf-arrow is-left"
            aria-label={`Scroll ${title} left`}
            onClick={() => move(-1)}
          >
            <ChevronLeft size={24} />
          </button>
        )}
        {edges.right && (
          <button
            className="shelf-arrow is-right"
            aria-label={`Scroll ${title} right`}
            onClick={() => move(1)}
          >
            <ChevronRight size={24} />
          </button>
        )}
      </div>
    </section>
  );
}
export function SectionHeading({
  title,
  count,
  children,
}: {
  eyebrow?: string;
  title: string;
  count?: string;
  children?: ReactNode;
}) {
  return (
    <div className="section-heading">
      <div>
        <h2>
          {title}
          {count && <span className="heading-count">{count}</span>}
        </h2>
      </div>
      {children}
    </div>
  );
}
export function Action({
  onClick,
  children,
  secondary = false,
  disabled = false,
}: {
  onClick: () => void;
  children: ReactNode;
  secondary?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      className={secondary ? "secondary-button" : "primary-button"}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
      {secondary && <ArrowRight size={17} />}
    </button>
  );
}
export const handle = (
  promise: Promise<unknown>,
  onError: (message: string) => void,
) => {
  promise.catch((error) => {
    if (!aborted(error)) onError(message(error));
  });
};
