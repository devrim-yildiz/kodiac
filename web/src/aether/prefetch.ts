// Speculative loading: a small response cache plus a hover/focus intent hook.
//
// A pointer resting on (or keyboard focus entering) a title for 80 ms starts the
// requests its detail view will make. Leaving first aborts them. Requests are
// de-duplicated by URL, at most three run at once and results expire after 30 s,
// so the cache can only make an open faster, never show stale state for long.
import { useCallback, useEffect, useMemo, useRef } from "react";
import { api } from "../api";
import { idPath } from "../types";
import type { Title } from "../types";
import { useSession } from "../store";

const TTL = 30_000;
const MAX_ENTRIES = 48;
const MAX_PARALLEL = 3;
export const INTENT_MS = 80;

interface Entry {
  promise: Promise<unknown>;
  settled: boolean;
  at: number;
  controller: AbortController;
  users: number;
}
const entries = new Map<string, Entry>();
const queue: (() => void)[] = [];
let running = 0;
export const prefetchStats = { started: 0, aborted: 0, hits: 0 };
(window as unknown as { __aetherPrefetch?: unknown }).__aetherPrefetch =
  prefetchStats;

function slot<T>(task: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      if (signal.aborted) {
        reject(new DOMException("Cancelled", "AbortError"));
        return;
      }
      running++;
      task()
        .then(resolve, reject)
        .finally(() => {
          running--;
          queue.shift()?.();
        });
    };
    if (running < MAX_PARALLEL) run();
    else queue.push(run);
  });
}
const key = (path: string, method: string) => `${method} ${path}`;

/** Start (or join) a speculative request. The returned function releases this caller's interest. */
export function prefetch(path: string, method: "GET" | "POST" = "GET") {
  const id = key(path, method);
  const now = Date.now();
  let entry = entries.get(id);
  if (entry && (now - entry.at > TTL || entry.controller.signal.aborted)) {
    entries.delete(id);
    entry = undefined;
  }
  if (!entry) {
    if (entries.size >= MAX_ENTRIES) {
      const oldest = [...entries].find(([, e]) => e.settled)?.[0];
      if (oldest) entries.delete(oldest);
      else return () => {};
    }
    const controller = new AbortController();
    const created: Entry = {
      controller,
      settled: false,
      at: now,
      users: 0,
      promise: slot(
        () => api<unknown>(path, { method, signal: controller.signal }),
        controller.signal,
      ),
    };
    prefetchStats.started++;
    created.promise.then(
      () => {
        created.settled = true;
        created.at = Date.now();
      },
      () => {
        if (entries.get(id) === created) entries.delete(id);
      },
    );
    entries.set(id, created);
    entry = created;
  }
  const current = entry;
  current.users++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    current.users--;
    // Nobody is waiting any more: stop an unfinished request instead of letting it run.
    if (current.users <= 0 && !current.settled) {
      prefetchStats.aborted++;
      current.controller.abort();
      if (entries.get(id) === current) entries.delete(id);
    }
  };
}

/** Use a fresh speculative response when there is one, otherwise fetch normally. */
export function cached<T>(path: string, method: "GET" | "POST" = "GET") {
  const entry = entries.get(key(path, method));
  if (
    entry &&
    Date.now() - entry.at <= TTL &&
    !entry.controller.signal.aborted
  ) {
    prefetchStats.hits++;
    // Keep an in-flight request alive for the real consumer.
    entry.users++;
    return (entry.promise as Promise<T>).catch(() => api<T>(path, { method }));
  }
  return api<T>(path, { method });
}

/** Drop cached decisions for an item after the viewer changed something. */
export function invalidate(itemId: string) {
  const needle = `/items/${idPath(itemId)}/`;
  for (const id of [...entries.keys()])
    if (id.includes(needle) || id.includes(`/Items/${idPath(itemId)}/`))
      entries.delete(id);
}

export const playbackPaths = (id: string, profileId: string) => ({
  item: `/api/v1/items/${idPath(id)}`,
  info: `/Items/${idPath(id)}/PlaybackInfo`,
  prewarm: `/api/v1/items/${idPath(id)}/prewarm?profile_id=${idPath(profileId)}`,
});
function detailPaths(title: Title, profileId: string, play: boolean) {
  const paths: [string, "GET" | "POST"][] = [];
  if (title.kind === "show")
    paths.push([
      `/api/v1/shows/${idPath(title.id)}/seasons?limit=200&offset=0`,
      "GET",
    ]);
  else {
    const playback = playbackPaths(title.id, profileId);
    paths.push([playback.info, "GET"]);
    if (title.kind === "movie")
      paths.push([`/api/v1/movies/${idPath(title.id)}`, "GET"]);
    if (play) paths.push([playback.item, "GET"], [playback.prewarm, "POST"]);
  }
  return paths;
}
const saveData = () =>
  Boolean(
    (navigator as unknown as { connection?: { saveData?: boolean } }).connection
      ?.saveData,
  ) || matchMedia("(prefers-reduced-data: reduce)").matches;

/**
 * Intent handlers for a title. `play: true` marks a control that starts playback
 * and additionally prewarms the file and the Autopilot decision on the server.
 * Nothing is requested on touch devices (no hover) or when the user asked to save data.
 */
export function useAetherPrefetch(
  title: Title | null | undefined,
  play = false,
) {
  const profileId = useSession((s) => s.profileId);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const release = useRef<(() => void)[]>([]);
  const cancel = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
    release.current.forEach((stop) => stop());
    release.current = [];
  }, []);
  const begin = useCallback(() => {
    if (!title || timer.current || release.current.length || saveData()) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      release.current = detailPaths(title, profileId, play).map(
        ([path, method]) => prefetch(path, method),
      );
    }, INTENT_MS);
  }, [title, profileId, play]);
  useEffect(() => cancel, [cancel, title?.id]);
  return useMemo(
    () => ({
      onPointerEnter: (event: { pointerType?: string }) => {
        if (event.pointerType !== "touch") begin();
      },
      onPointerLeave: cancel,
      onFocus: begin,
      onBlur: cancel,
    }),
    [begin, cancel],
  );
}
