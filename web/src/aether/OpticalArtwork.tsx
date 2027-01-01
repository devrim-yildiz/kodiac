import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { ArtworkInfo } from "../types";
import { paintThumbHash } from "./thumbhash";

// Images that already finished loading in this session fade in instantly when a
// virtualized row remounts, so scrolling back never replays the placeholder.
const seen = new Set<string>();

/**
 * Artwork in a box whose size never depends on the image. The box shows the
 * ambient colour and ThumbHash of the artwork at once and the image fades in
 * when decoded. The aspect ratio comes from the surrounding layout class
 * (poster 2:3, landscape 16:9, fill) and is reserved before any byte arrives.
 */
export function OpticalArtwork({
  src,
  info,
  title = "",
  className = "",
  eager = false,
  standIn,
}: {
  src?: string | null;
  info?: ArtworkInfo | null;
  title?: string;
  className?: string;
  eager?: boolean;
  /** Shown dimmed while there is no picture of its own, such as the series behind an episode. */
  standIn?: string | null;
}) {
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState(() => Boolean(src && seen.has(src)));
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!failed || !src) return;
    const timer = setTimeout(() => {
      setRetry((n) => n + 1);
      setFailed(false);
    }, 15000);
    return () => clearTimeout(timer);
  }, [failed, src]);
  useEffect(() => {
    setFailed(false);
    setLoaded(Boolean(src && seen.has(src)));
  }, [src]);
  useLayoutEffect(() => {
    if (canvas.current && info?.hash) paintThumbHash(canvas.current, info.hash);
  }, [info?.hash]);
  useLayoutEffect(() => {
    // A cached image can be complete before React attaches onLoad.
    if (image.current?.complete && image.current.naturalWidth > 0) {
      if (src) seen.add(src);
      setLoaded(true);
    }
  }, [src, retry]);
  const empty = !src || failed;
  const style = info
    ? ({
        "--art-bg": info.palette.background.hex,
        "--art-fg": info.palette.text.hex,
      } as CSSProperties)
    : undefined;
  return (
    <div
      className={`artwork optical ${className} ${empty ? "artwork-empty" : ""} ${loaded ? "is-loaded" : ""} ${info ? "has-palette" : ""}`}
      style={style}
      data-optical={info?.hash ? "hash" : info ? "color" : "neutral"}
    >
      {info?.hash && (
        <canvas ref={canvas} className="optical-hash" aria-hidden="true" />
      )}
      {!empty ? (
        <img
          ref={image}
          src={
            retry
              ? `${src}${src.includes("?") ? "&" : "?"}artwork_retry=${retry}`
              : src
          }
          alt=""
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          onLoad={() => {
            if (src) seen.add(src);
            setLoaded(true);
          }}
          onError={() => setFailed(true)}
        />
      ) : standIn ? (
        <img className="artwork-stand-in" src={standIn} alt="" loading="lazy" />
      ) : (
        <div className="artwork-fallback">
          <span className="artwork-preparing">No artwork</span>
          {title && <span>{title}</span>}
        </div>
      )}
    </div>
  );
}

/** Inline custom properties that tint a detail surface with the artwork's ambient colour. */
export function ambientStyle(
  info?: ArtworkInfo | null,
): CSSProperties | undefined {
  if (!info) return undefined;
  return {
    "--ambient": info.palette.background.hex,
    "--ambient-accent": info.palette.accent.hex,
    "--ambient-text": info.palette.text.hex,
  } as CSSProperties;
}
