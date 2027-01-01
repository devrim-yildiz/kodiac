import { create } from "zustand";

/** Choices that belong to this device, not to the account. */
export interface Prefs {
  /** Moving scenes on Home and on hover. */
  previews: boolean;
  /** Skip intros and recaps without asking. */
  skipIntro: boolean;
  /** Start the next episode by itself. */
  autoplayNext: boolean;
  subtitleSize: "small" | "medium" | "large" | "huge";
  subtitleBackground: "none" | "shade" | "solid";
  accent: "ice" | "ember" | "rose" | "mint" | "gold" | "violet";
  /** Colour the page after the picture on screen. */
  ambient: boolean;
  /** The picture glows into the black bars of the player. */
  glow: boolean;
  /** Scenes from the library while nobody is there. */
  screensaver: boolean;
}
const defaults: Prefs = {
  previews: true,
  skipIntro: false,
  autoplayNext: true,
  subtitleSize: "medium",
  subtitleBackground: "none",
  accent: "ice",
  ambient: true,
  glow: true,
  screensaver: true,
};
const KEY = "kodiac-device";
function load(): Prefs {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    return defaults;
  }
}
export const accents: Record<Prefs["accent"], [string, string]> = {
  ice: ["Ice", "#a8caff"],
  ember: ["Ember", "#ffb27a"],
  rose: ["Rose", "#ffa9b8"],
  mint: ["Mint", "#9be7c4"],
  gold: ["Gold", "#f2cf7d"],
  violet: ["Violet", "#cbb5ff"],
};
export const usePrefs = create<
  Prefs & { change: (values: Partial<Prefs>) => void }
>((set) => ({ ...load(), change: set }));
function apply(prefs: Prefs) {
  const root = document.documentElement;
  root.style.setProperty("--accent", (accents[prefs.accent] || accents.ice)[1]);
  root.dataset.subtitleSize = prefs.subtitleSize;
  root.dataset.subtitleBackground = prefs.subtitleBackground;
}
apply(usePrefs.getState());
usePrefs.subscribe((state) => {
  apply(state);
  const { change: _, ...values } = state;
  try {
    localStorage.setItem(KEY, JSON.stringify(values));
  } catch {
    /* private browsing */
  }
});
/** Decorative motion and extra traffic only where they are welcome. */
/** A scene needs about 4 Mbit/s that the pictures of the page would miss. */
const slowLine = () => {
  const line = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; downlink?: number };
    }
  ).connection;
  return Boolean(line?.saveData || (line?.downlink ?? 10) < 5);
};
export const previewsWelcome = () =>
  usePrefs.getState().previews &&
  !matchMedia("(prefers-reduced-motion: reduce)").matches &&
  !matchMedia("(prefers-reduced-data: reduce)").matches &&
  !slowLine() &&
  matchMedia("(hover: hover) and (pointer: fine)").matches;
