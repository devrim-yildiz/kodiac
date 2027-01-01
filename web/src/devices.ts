// The account's other open windows: what they play, and commands to and from them.
import { useEffect } from "react";
import { create } from "zustand";
import { api, message } from "./api";
import { flushProgress } from "./player/engine";
import { playTitle, usePlayer } from "./store";
import type { Title } from "./types";
import { episodeCode, idPath } from "./types";

export interface Playback {
  item_id: string | null;
  title: string;
  subtitle: string;
  picture: string;
  playing: boolean;
  position: number;
  duration: number;
  volume: number;
  has_next: boolean;
}
export interface Device {
  id: string;
  name: string;
  playback: Playback;
}
export interface RemoteCommand {
  action: "play" | "pause" | "seek" | "volume" | "next" | "stop" | "open";
  value?: number | null;
  item_id?: string | null;
}
/** One id per tab: two tabs are two screens. */
export const ownId = (() => {
  // randomUUID needs a secure page, which a home server on plain HTTP is not.
  const fresh = () =>
    [...crypto.getRandomValues(new Uint8Array(12))]
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("");
  try {
    const id = sessionStorage.getItem("kodiac-device") || fresh();
    sessionStorage.setItem("kodiac-device", id);
    return id;
  } catch {
    return fresh();
  }
})();
function ownName() {
  const agent = navigator.userAgent;
  const first = (names: [RegExp, string][], other: string) =>
    names.find(([test]) => test.test(agent))?.[1] || other;
  const system = first(
    [
      [/iPhone/, "iPhone"],
      [/iPad/, "iPad"],
      [/Android.*TV|SmartTV|Tizen|Web0S/i, "TV"],
      [/Android/, "Android"],
      [/Windows/, "Windows"],
      [/Mac OS/, "Mac"],
      [/Linux/, "Linux"],
    ],
    "another device",
  );
  const browser = first(
    [
      [/Edg\//, "Edge"],
      [/OPR\//, "Opera"],
      [/Firefox|FxiOS/, "Firefox"],
      [/Chrome|CriOS/, "Chrome"],
      [/Safari/, "Safari"],
    ],
    "Browser",
  );
  return `${browser} on ${system}`;
}
export const useDevices = create<{
  others: Device[];
  /** When the list arrived; positions run on from here. */
  at: number;
  open: boolean;
  hasNext: boolean;
}>(() => ({ others: [], at: 0, open: false, hasNext: false }));

export const command = (device: string, body: RemoteCommand) =>
  api(`/api/v1/devices/${idPath(device)}/command`, {
    method: "POST",
    body: JSON.stringify(body),
  });
export async function openHere(id: string, position?: number) {
  await playTitle(await api<Title>(`/api/v1/titles/${idPath(id)}`), position);
}
export async function stopHere() {
  window.dispatchEvent(new Event("player-save"));
  await flushProgress().catch(() => {});
  usePlayer.getState().close();
}
function obey(c: RemoteCommand) {
  if (c.action === "open" && c.item_id)
    void openHere(c.item_id, c.value ?? undefined).catch((error) =>
      window.dispatchEvent(
        new CustomEvent("kodiac-notice", { detail: message(error) }),
      ),
    );
  else if (c.action === "stop") void stopHere();
  else window.dispatchEvent(new CustomEvent("kodiac-remote", { detail: c }));
}
function ownPlayback(): Playback {
  const s = usePlayer.getState();
  const item = s.item;
  return {
    item_id: item?.id || null,
    title: item?.title || "",
    subtitle: item
      ? [
          item.show_title,
          episodeCode(
            item.season_number,
            item.episode_number,
            item.episode_label,
          ),
        ]
          .filter(Boolean)
          .join(" · ")
      : "",
    picture: item
      ? item.still_url ||
        item.backdrop_url ||
        `/api/v1/items/${idPath(item.id)}/poster`
      : "",
    playing: s.playing,
    position: s.position || 0,
    duration: s.duration || 0,
    volume: s.muted ? 0 : s.volume,
    has_next: useDevices.getState().hasNext,
  };
}
/** Keep this window reachable while it is looked at or playing. */
export function useDeviceLink(user?: string) {
  useEffect(() => {
    if (!user) return;
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let position = 0;
    const tell = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        // Nobody is listening when this is the only window.
        if (source && useDevices.getState().others.length)
          void api(`/api/v1/devices/${ownId}/state`, {
            method: "PUT",
            body: JSON.stringify(ownPlayback()),
          }).catch(() => {});
      }, 250);
    };
    const link = () => {
      const wanted = !document.hidden || Boolean(usePlayer.getState().item);
      if (wanted === Boolean(source)) return;
      if (!wanted) {
        // A browser allows six connections per server; hidden tabs give theirs back.
        source?.close();
        source = null;
        return;
      }
      source = new EventSource(
        `/api/v1/devices/events?device=${ownId}&name=${encodeURIComponent(ownName())}`,
      );
      source.onmessage = (event) => {
        const body = JSON.parse(event.data);
        if (body.type === "command") obey(body);
        else {
          const before = useDevices.getState().others.length;
          const others = (body.items as Device[]).filter((d) => d.id !== ownId);
          useDevices.setState({ others, at: Date.now() });
          // A window that just appeared has not heard what plays here.
          if (others.length > before) tell();
        }
      };
      source.onerror = () => useDevices.setState({ others: [] });
    };
    link();
    document.addEventListener("visibilitychange", link);
    const stop = usePlayer.subscribe((s, before) => {
      if (s.item !== before.item) link();
      const jumped = Math.abs(s.position - position) > 4;
      position = s.position;
      if (
        jumped ||
        s.item !== before.item ||
        s.playing !== before.playing ||
        s.volume !== before.volume ||
        s.muted !== before.muted ||
        s.duration !== before.duration
      )
        tell();
    });
    const stopNext = useDevices.subscribe((s, before) => {
      if (s.hasNext !== before.hasNext) tell();
    });
    return () => {
      clearTimeout(timer);
      stop();
      stopNext();
      document.removeEventListener("visibilitychange", link);
      source?.close();
      useDevices.setState({ others: [], open: false });
    };
  }, [user]);
}
