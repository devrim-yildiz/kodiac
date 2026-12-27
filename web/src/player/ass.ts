// Styled ASS/SSA subtitles over the playing video, rendered by libass in WebAssembly.
//
// The renderer is loaded only when an ASS track is shown. Embedded fonts come from
// the server's bounded font cache; anything missing falls back to the font bundled
// with the renderer. Callers fall back to the WebVTT track if this rejects.
import { api } from "../api";
import { idPath } from "../types";

export interface AssOverlay {
  delay(seconds: number): void;
  destroy(): void;
}

export async function attachAss(
  video: HTMLVideoElement,
  itemId: string,
  streamIndex: number,
  signal: AbortSignal,
): Promise<AssOverlay> {
  if (
    typeof OffscreenCanvas === "undefined" ||
    typeof WebAssembly === "undefined" ||
    !("requestVideoFrameCallback" in HTMLVideoElement.prototype)
  )
    throw new Error("ASS rendering is not supported in this browser.");
  const [text, fonts, module] = await Promise.all([
    fetch(`/api/v1/items/${idPath(itemId)}/subtitles/${streamIndex}/ass`, {
      signal,
      credentials: "same-origin",
    }).then((response) => {
      if (!response.ok)
        throw new Error("The styled subtitle track is unavailable.");
      return response.text();
    }),
    api<{ items: { url: string }[] }>(`/api/v1/items/${idPath(itemId)}/fonts`, {
      signal,
    }).catch(() => ({ items: [] })),
    import("jassub"),
  ]);
  if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
  const instance = new module.default({
    video,
    subContent: text,
    fonts: fonts.items.map((font) => new URL(font.url, location.href).href),
    queryFonts: false,
  });
  let destroyed = false;
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    void instance.destroy().catch(() => {});
  };
  try {
    await Promise.race([
      instance.ready,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("The subtitle renderer timed out.")),
          10_000,
        ),
      ),
    ]);
  } catch (error) {
    destroy();
    throw error;
  }
  if (signal.aborted) {
    destroy();
    throw new DOMException("Cancelled", "AbortError");
  }
  (window as unknown as { __aetherAss?: unknown }).__aetherAss = {
    index: streamIndex,
    fonts: fonts.items.length,
  };
  return {
    delay: (seconds) => {
      instance.timeOffset = -seconds;
    },
    destroy: () => {
      (window as unknown as { __aetherAss?: unknown }).__aetherAss = undefined;
      destroy();
    },
  };
}
