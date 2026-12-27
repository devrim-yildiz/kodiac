// Watching together: every window of a round follows one shared playback state.
import { create } from "zustand";
import { api } from "./api";
import { openHere, ownId } from "./devices";
import type { RemoteCommand } from "./devices";
import { usePlayer, useSession } from "./store";
import { idPath } from "./types";

export const CHEERS = ["😂", "😱", "❤️", "😢", "👏", "🔥"];
interface Now {
  item_id: string;
  playing: boolean;
  position: number;
}
export const useParty = create<{
  code: string;
  names: string[];
  open: boolean;
  note: { text: string; id: number } | null;
  cheers: { id: number; emoji: string; name: string; x: number }[];
}>(() => ({ code: "", names: [], open: false, note: null, cheers: [] }));

let source: EventSource | null = null;
let shared: (Now & { at: number }) | null = null;
/** Set while this window follows someone else, so it does not answer with an echo. */
let following = false;
/** A title opened for the round starts by itself; its state is matched once it runs. */
let settling = false;
let corrected = 0;
let count = 0;
let stops: (() => void)[] = [];

const expected = () =>
  shared
    ? shared.position + (shared.playing ? (Date.now() - shared.at) / 1000 : 0)
    : 0;
function say(text: string) {
  const id = ++count;
  useParty.setState({ note: { text, id } });
  setTimeout(() => {
    if (useParty.getState().note?.id === id) useParty.setState({ note: null });
  }, 3500);
}
function remote(detail: RemoteCommand) {
  following = true;
  window.dispatchEvent(new CustomEvent("kodiac-remote", { detail }));
  following = false;
}
function follow() {
  if (!shared) return;
  const s = usePlayer.getState();
  if (s.item?.id !== shared.item_id) {
    settling = true;
    const wanted = shared.item_id;
    void openHere(wanted, expected()).catch(() =>
      say("This title could not be opened here."),
    );
    return;
  }
  if (settling) return;
  if (Math.abs(s.position - expected()) > 1.5) {
    corrected = Date.now();
    remote({ action: "seek", value: expected() });
  }
  if (s.playing !== shared.playing)
    remote({ action: shared.playing ? "play" : "pause" });
}
/** Tell the others what this window does now. */
function lead(now: Now) {
  const { code } = useParty.getState();
  if (!code) return;
  shared = { ...now, at: Date.now() };
  void api(`/api/v1/party/${code}`, {
    method: "PUT",
    body: JSON.stringify({ device: ownId, ...now }),
  }).catch(() => {});
}
const clock = (n: number) =>
  `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, "0")}`;

function heard(event: MessageEvent) {
  const body = JSON.parse(event.data);
  if (body.names) useParty.setState({ names: body.names });
  if (body.type === "joined" || body.type === "left")
    say(`${body.name} ${body.type === "joined" ? "is here" : "has left"}`);
  if (body.type === "cheer") {
    const id = ++count;
    useParty.setState((s) => ({
      cheers: [
        ...s.cheers.slice(-20),
        {
          id,
          emoji: CHEERS[body.emoji],
          name: body.name,
          x: Math.random(),
        },
      ],
    }));
    setTimeout(
      () =>
        useParty.setState((s) => ({
          cheers: s.cheers.filter((c) => c.id !== id),
        })),
      4000,
    );
  }
  if (body.type !== "state" || body.by === ownId) return;
  const before = shared && { ...shared, position: expected() };
  shared = { ...body.now, at: Date.now() };
  if (body.name && before?.item_id === body.now.item_id)
    say(
      before!.playing !== body.now.playing
        ? `${body.name} ${body.now.playing ? "pressed play" : "paused"}`
        : `${body.name} jumped to ${clock(body.now.position)}`,
    );
  follow();
}
export function leaveParty(note = "") {
  source?.close();
  source = null;
  shared = null;
  settling = false;
  stops.forEach((stop) => stop());
  stops = [];
  useParty.setState({ code: "", names: [], open: false, cheers: [] });
  if (note) say(note);
}
export function joinParty(code: string) {
  leaveParty();
  const { profiles, profileId, user } = useSession.getState();
  const name =
    profiles.find((p) => p.id === profileId)?.name || user?.username || "Guest";
  useParty.setState({ code });
  source = new EventSource(
    `/api/v1/party/${idPath(code)}/events?device=${ownId}&name=${encodeURIComponent(name)}`,
  );
  source.onmessage = heard;
  source.onerror = () => {
    // A lost connection comes back by itself; a refused one does not.
    if (source?.readyState === EventSource.CLOSED)
      leaveParty("This round has ended.");
  };
  const moved = (event: Event) => {
    const s = usePlayer.getState();
    if (following || settling || !s.item) return;
    lead({
      item_id: s.item.id,
      playing: s.playing || Boolean(shared?.playing),
      position: (event as CustomEvent<number>).detail,
    });
  };
  window.addEventListener("kodiac-moved", moved);
  // Slow devices and conversions drift; pull them back, but not all the time.
  const drift = setInterval(() => {
    const s = usePlayer.getState();
    if (!shared || !s.item || settling || s.loading) return;
    if (s.rate !== 1) s.patch({ rate: 1 });
    if (
      s.playing &&
      shared.playing &&
      Date.now() - corrected > 15_000 &&
      Math.abs(s.position - expected()) > 1.5 &&
      expected() < s.duration - 5
    )
      follow();
  }, 4000);
  stops = [
    () => window.removeEventListener("kodiac-moved", moved),
    () => clearInterval(drift),
    usePlayer.subscribe((s, before) => {
      if (!s.item) {
        if (before.item) leaveParty("You left the round.");
        return;
      }
      if (s.item.id !== before.item?.id) {
        if (s.item.id !== shared?.item_id) {
          settling = false;
          lead({ item_id: s.item.id, playing: true, position: s.position });
        }
        return;
      }
      if (s.playing === before.playing) return;
      if (settling) {
        if (!s.playing) return;
        settling = false;
        follow();
        return;
      }
      // Buffering and reloads look like a pause but keep the spinner.
      if (!shared || s.loading || s.playing === shared.playing) return;
      if (s.duration && s.position >= s.duration - 1) return;
      lead({ item_id: s.item.id, playing: s.playing, position: s.position });
    }),
  ];
}
export async function startParty() {
  const s = usePlayer.getState();
  if (!s.item) return;
  const now = { item_id: s.item.id, playing: s.playing, position: s.position };
  const { code } = await api<{ code: string }>("/api/v1/party", {
    method: "POST",
    body: JSON.stringify(now),
  });
  joinParty(code);
  useParty.setState({ open: true });
}
export const cheer = (emoji: number) =>
  void api(`/api/v1/party/${useParty.getState().code}/cheer`, {
    method: "POST",
    body: JSON.stringify({ device: ownId, emoji }),
  }).catch(() => {});
