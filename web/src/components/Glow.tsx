import { useEffect, useRef } from "react";
import type { RefObject } from "react";

/** Light from the picture's edges in the black bars, like a lamp behind the television. */
export function Glow({ video }: { video: RefObject<HTMLVideoElement | null> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext("2d", { alpha: false });
    const paint = () => {
      const v = video.current;
      if (!context || !v || v.readyState < 2 || document.hidden) return;
      // Each picture is mixed in, so a cut fades instead of flashing.
      context.globalAlpha = 0.22;
      context.drawImage(v, 0, 0, 32, 18);
    };
    const timer = setInterval(paint, 100);
    return () => clearInterval(timer);
  }, [video]);
  return (
    <canvas
      ref={canvas}
      className="glow"
      width={32}
      height={18}
      aria-hidden="true"
    />
  );
}
