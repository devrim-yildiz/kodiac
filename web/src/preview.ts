import { create } from "zustand";
import type { Title } from "./types";
import { usePlayer } from "./store";

const OPEN_MS = 550;
export const usePreview = create<{
  item: Title | null;
  anchor: DOMRect | null;
}>(() => ({ item: null, anchor: null }));
let opening: ReturnType<typeof setTimeout> | undefined;
/** Rest on a poster with a mouse and it opens in place. */
export const previewIntent = (item: Title) => ({
  onMouseEnter: (event: { currentTarget: HTMLElement }) => {
    clearTimeout(opening);
    if (!matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    const card =
      event.currentTarget.querySelector<HTMLElement>(".poster-wrap") ||
      event.currentTarget;
    // A modal dialog keeps everything outside it out of reach.
    if (card.closest('[role="dialog"]')) return;
    opening = setTimeout(() => {
      if (!card.isConnected || usePlayer.getState().expanded) return;
      usePreview.setState({ item, anchor: card.getBoundingClientRect() });
    }, OPEN_MS);
  },
  onMouseLeave: () => clearTimeout(opening),
});
export const closePreview = () => {
  clearTimeout(opening);
  if (usePreview.getState().item)
    usePreview.setState({ item: null, anchor: null });
};
