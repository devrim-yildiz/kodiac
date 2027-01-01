import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Play, Volume2, VolumeX } from "lucide-react";
import type { Title } from "../types";
import { idPath } from "../types";
import { previewsWelcome } from "../prefs";
import { closePreview, usePreview } from "../preview";
import { Lettering } from "./Lettering";
import { useTitles } from "../titles";
import { OpticalArtwork, ambientStyle } from "../aether/OpticalArtwork";
import { genreNames } from "../rows";
import { ListButton, Reactions } from "./TitleActions";
import { Meta, PlayIntentButton } from "./shared";

const CLIP_MS = 700;

/**
 * A muted scene over a still. It appears only once it really plays, so a server without
 * a hardware encoder, a busy one or a broken file simply keeps showing the picture.
 */
export function Clip({
  id,
  muted,
  onEnded,
  onPlaying,
}: {
  id: string;
  muted: boolean;
  onEnded?: () => void;
  onPlaying?: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = video.current!;
    element.src = `/api/v1/titles/${idPath(id)}/clip`;
    element.play().catch(() => {});
    return () => {
      // Ends the request at once, which stops the encoder on the server.
      element.pause();
      element.removeAttribute("src");
      element.load();
    };
  }, [id]);
  useEffect(() => {
    video.current!.muted = muted;
  }, [muted]);
  return (
    <video
      ref={video}
      className={`clip ${visible ? "is-visible" : ""}`}
      muted
      playsInline
      aria-hidden="true"
      tabIndex={-1}
      onPlaying={() => {
        setVisible(true);
        onPlaying?.();
      }}
      onEnded={() => {
        setVisible(false);
        onEnded?.();
      }}
      onError={() => setVisible(false)}
    />
  );
}

export function PreviewCard({
  onOpen,
  onPlay,
}: {
  onOpen: (item: Title) => void;
  onPlay: (item: Title) => void;
}) {
  const { item, anchor } = usePreview();
  const card = useRef<HTMLDivElement>(null);
  const load = useTitles((s) => s.load);
  const [clip, setClip] = useState(false);
  const [moving, setMoving] = useState(false);
  const [muted, setMuted] = useState(true);
  useEffect(() => {
    setClip(false);
    setMoving(false);
    if (!item) return;
    load(item);
    const timer = previewsWelcome()
      ? setTimeout(() => setClip(true), CLIP_MS)
      : undefined;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closePreview();
    };
    window.addEventListener("scroll", closePreview, { passive: true });
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", closePreview);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("scroll", closePreview);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", closePreview);
    };
  }, [item, load]);
  useLayoutEffect(() => {
    const node = card.current;
    if (!node || !anchor) return;
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    const left = Math.min(
      innerWidth - width - 16,
      Math.max(16, anchor.left + anchor.width / 2 - width / 2),
    );
    const top = Math.min(
      innerHeight - height - 16,
      Math.max(80, anchor.top + anchor.height / 2 - height / 2),
    );
    node.style.left = `${left}px`;
    node.style.top = `${top}px`;
    // Captions of the posters underneath would stick out from behind the card.
    const covered = [
      ...document.querySelectorAll(".title-card, .resume-card"),
    ].filter((other) =>
      [...other.querySelectorAll("h3, p")].some((text) => {
        const box = text.getBoundingClientRect();
        return (
          box.right > left - 8 &&
          box.left < left + width + 8 &&
          box.bottom > top - 8 &&
          box.top < top + height + 8
        );
      }),
    );
    covered.forEach((other) => other.classList.add("is-covered"));
    const uncover = () =>
      covered.forEach((other) => other.classList.remove("is-covered"));
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return uncover;
    // Grows out of the poster it belongs to.
    const x = anchor.left + anchor.width / 2 - (left + width / 2);
    const y = anchor.top + anchor.height / 2 - (top + height / 2);
    node.animate(
      [
        {
          transform: `translate(${x}px,${y}px) scale(${anchor.width / width})`,
          opacity: 0,
        },
        { transform: "none", opacity: 1 },
      ],
      { duration: 260, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
    return uncover;
  }, [item, anchor]);
  if (!item || !anchor) return null;
  const run = (action: (item: Title) => void) => () => {
    closePreview();
    action(item);
  };
  return (
    <div
      ref={card}
      className="preview-card ambient-surface"
      style={ambientStyle(item.artwork?.backdrop ?? item.artwork?.poster)}
      onMouseLeave={closePreview}
      role="group"
      aria-label={`Preview of ${item.title}`}
    >
      {/* The poster below keeps its own button for keyboard and screen reader users. */}
      <button
        className="preview-art"
        tabIndex={-1}
        aria-hidden="true"
        onClick={run(onOpen)}
      >
        <OpticalArtwork
          src={item.backdrop_url || item.poster_url}
          info={item.artwork?.backdrop ?? item.artwork?.poster}
          eager
        />
        {clip && (
          <Clip
            id={item.id}
            muted={muted}
            onPlaying={() => setMoving(true)}
            onEnded={() => setMoving(false)}
          />
        )}
        <strong>
          <Lettering item={item} />
        </strong>
      </button>
      {moving && (
        <button
          className="round-button preview-sound"
          aria-label={muted ? "Turn sound on" : "Turn sound off"}
          onClick={() => setMuted((m) => !m)}
        >
          {muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
        </button>
      )}
      <div className="preview-body">
        <div className="preview-actions">
          <PlayIntentButton
            item={item}
            className="round-button is-primary"
            aria-label={`Play ${item.title}`}
            onClick={run(onPlay)}
          >
            <Play size={19} fill="currentColor" />
          </PlayIntentButton>
          <ListButton item={item} />
          <Reactions item={item} />
          <button
            className="round-button preview-more"
            aria-label={`More about ${item.title}`}
            data-tip="More info"
            onClick={run(onOpen)}
          >
            <ChevronDown size={21} />
          </button>
        </div>
        <Meta item={item} />
        <p className="preview-genres">
          {genreNames(item).slice(0, 3).join(" · ")}
        </p>
      </div>
    </div>
  );
}
