import { create } from "zustand";
import { api } from "./api";
import { useSession } from "./store";
import type { Title } from "./types";
import { idPath } from "./types";

/** An episode stands for its series on the list and in reactions. */
export const titleId = (item: Title) =>
  item.kind === "episode" && item.show_id ? item.show_id : item.id;
export interface TitleState {
  listed: boolean;
  /** -1 not for me, 0 none, 1 like, 2 love. */
  reaction: number;
  watched: boolean;
  watched_count: number;
  total_count: number;
  /** Where an unfinished movie stopped. */
  position_ticks: number;
}
const blank: TitleState = {
  listed: false,
  reaction: 0,
  watched: false,
  watched_count: 0,
  total_count: 0,
  position_ticks: 0,
};
interface Store {
  states: Record<string, TitleState>;
  /** Finished films and series of this profile. */
  finished: Set<string>;
  loadFinished: () => void;
  /** Titles with their own lettering as a picture. */
  logos: Set<string>;
  loadLogos: () => void;
  /** Take over the list as the server has it. */
  seed: (listed: Title[]) => void;
  /** Another profile has its own list and opinions. */
  forget: () => void;
  load: (item: Title) => void;
  change: (
    item: Title,
    values: { listed?: boolean; reaction?: number },
  ) => Promise<void>;
  watched: (item: Title, watched: boolean) => Promise<void>;
}
const path = (id: string, part: string) =>
  `/api/v1/titles/${idPath(id)}/${part}?profile_id=${idPath(useSession.getState().profileId)}`;
const changed = () => window.dispatchEvent(new Event("history-changed"));
export const useTitles = create<Store>((set, get) => {
  const put = (id: string, state: TitleState) =>
    set((s) => ({ states: { ...s.states, [id]: state } }));
  return {
    states: {},
    finished: new Set(),
    logos: new Set(),
    loadLogos: () =>
      void api<{ items: string[] }>("/api/v1/logos")
        .then(({ items }) => set({ logos: new Set(items) }))
        .catch(() => {}),
    loadFinished: () => {
      const profile = useSession.getState().profileId;
      api<{ items: string[] }>(`/api/v1/watched?profile_id=${idPath(profile)}`)
        .then(({ items }) => {
          if (profile === useSession.getState().profileId)
            set({ finished: new Set(items) });
        })
        .catch(() => {});
    },
    seed: (listed) =>
      set(({ states }) => {
        // Reactions and watched marks already on screen stay: only the list is news.
        const next = Object.fromEntries(
          Object.entries(states).map(([id, s]) => [
            id,
            { ...s, listed: false },
          ]),
        );
        for (const { id } of listed)
          next[id] = { ...(next[id] || blank), listed: true };
        return { states: next };
      }),
    forget: () => set({ states: {}, finished: new Set() }),
    load: (item) => {
      const id = titleId(item);
      api<TitleState>(path(id, "state"))
        .then((state) => put(id, state))
        // Known to be unknown: nothing waits for an answer that will not come.
        .catch(() => put(id, get().states[id] || blank));
    },
    change: async (item, values) => {
      const id = titleId(item);
      const before = get().states[id] || blank;
      put(id, { ...before, ...values });
      try {
        put(
          id,
          await api<TitleState>(path(id, "state"), {
            method: "PUT",
            body: JSON.stringify(values),
          }),
        );
        // An opinion counts from the next visit on: no shelf moves under the pointer.
        if (values.listed !== undefined) changed();
      } catch (error) {
        put(id, before);
        throw error;
      }
    },
    watched: async (item, watched) => {
      await api(path(item.id, "watched"), {
        method: "PUT",
        body: JSON.stringify({ watched }),
      });
      get().load(item);
      changed();
    },
  };
});
export const useTitleState = (item: Title) =>
  useTitles((s) => s.states[titleId(item)]) || blank;
