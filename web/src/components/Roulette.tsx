import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Dices, Info, Play, X } from "lucide-react";
import { ApiError, api } from "../api";
import { useSession } from "../store";
import type { Title } from "../types";
import { idPath } from "../types";
import { Lettering } from "./Lettering";
import { Meta, PlayIntentButton, card } from "./shared";

const KINDS = [
  ["", "Anything"],
  ["movie", "Movies"],
  ["show", "Series"],
  ["anime", "Anime"],
];
/** Posters that rush past before the wheel stops. */
const RUSH = 46;
const SPIN_MS = 4800;
/** One turn that has landed: opening a title and coming back shows the same one again. */
export interface Turn {
  kind: string;
  strip?: Title[];
}
/** Which poster is in the middle at `p` of the way: a swing back, a rush, a little too far. */
function swing(p: number, stop: number) {
  const back = 0.9;
  const beyond = 0.42;
  const soft = (x: number) => x * x * (3 - 2 * x);
  if (p < 0.1) return -back * soft(p / 0.1);
  if (p < 0.88) {
    const q = 1 - (p - 0.1) / 0.78;
    return -back + (stop + back + beyond) * (1 - q ** 3.4);
  }
  return stop + beyond * (1 - soft((p - 0.88) / 0.12));
}
/** Posters turn towards the middle and grow there, like cards on a drum. */
function place(track: HTMLElement, at: number) {
  track.style.setProperty("--at", String(at));
  [...track.children].forEach((node, n) => {
    const d = Math.max(-3, Math.min(3, n - at));
    (node as HTMLElement).style.transform =
      `perspective(900px) rotateY(${d * -13}deg) scale(${1.06 - Math.abs(d) * 0.09})`;
  });
}
const poster = (t: Title) => card(t.poster_url)!;
/** Cannot decide? A wheel of posters stops at something unwatched that suits this profile. */
export default function Roulette({
  turn,
  titles,
  onLanded,
  onOpen,
  onPlay,
  onClose,
}: {
  turn: Turn;
  titles: Title[];
  onLanded: (turn: Turn) => void;
  onOpen: (item: Title) => void;
  onPlay: (item: Title) => void;
  onClose: () => void;
}) {
  const profileId = useSession((s) => s.profileId);
  const [kind, setKind] = useState(turn.kind);
  const [round, setRound] = useState(0);
  const [kept] = useState(turn.strip);
  const [strip, setStrip] = useState<Title[]>(kept || []);
  const [landed, setLanded] = useState(Boolean(kept));
  const track = useRef<HTMLDivElement>(null);
  const grab = useRef<number | null>(null);
  const spin = () => setRound((n) => n + 1);
  const [error, setError] = useState("");
  // The library keeps loading behind the wheel and must not turn it again.
  const all = useRef(titles);
  all.current = titles;
  const again = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (kept && round === 0) return;
    const a = new AbortController();
    setLanded(false);
    setError("");
    api<Title>(
      `/api/v1/random?profile_id=${idPath(profileId)}&kind=${kind}&round=${round}`,
      { signal: a.signal },
    )
      .then((winner) => {
        const others = all.current
          .filter(
            (t) =>
              t.poster_url &&
              t.id !== winner.id &&
              (!kind || (kind === "anime" ? t.is_anime : t.kind === kind)),
          )
          .sort(() => Math.random() - 0.5);
        const fill = (n: number, from: number) =>
          others.length
            ? Array.from(
                { length: n },
                (_, i) => others[(from + i) % others.length],
              )
            : [];
        setStrip([...fill(RUSH, 0), winner, ...fill(5, RUSH)]);
      })
      .catch((e) => {
        if (a.signal.aborted) return;
        setStrip([]);
        setError(
          e instanceof ApiError && e.status === 404
            ? "You have seen everything here. Try another kind."
            : "The wheel is stuck. Try again.",
        );
      });
    return () => a.abort();
  }, [kind, round, profileId]);
  const stop = strip.length > 1 ? RUSH : 0;
  const winner = strip[stop];
  useLayoutEffect(() => {
    const node = track.current;
    if (!node) return;
    if (
      landed ||
      !stop ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      place(node, stop);
      setLanded(true);
      return;
    }
    place(node, 0);
    const start = performance.now();
    let last = 0;
    let frame = requestAnimationFrame(function step(now) {
      const p = Math.max(0, Math.min(1, (now - start) / SPIN_MS));
      const at = swing(p, stop);
      node.classList.toggle("is-fast", Math.abs(at - last) > 0.22);
      last = at;
      place(node, at);
      if (p < 1) frame = requestAnimationFrame(step);
      else setLanded(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [strip]);
  useEffect(() => {
    if (landed && strip.length) onLanded({ kind, strip });
  }, [landed, strip]);
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Content
          className="roulette"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            again.current?.focus();
          }}
        >
          {landed && winner?.backdrop_url && (
            <img
              key={winner.id}
              className="roulette-backdrop"
              src={`${winner.backdrop_url}?size=large`}
              alt=""
            />
          )}
          <Dialog.Title>
            {landed ? "Tonight it is" : "What will it be?"}
          </Dialog.Title>
          <div className="roulette-kinds" role="group" aria-label="Kind">
            {KINDS.map(([value, label]) => (
              <button
                key={value}
                aria-pressed={kind === value}
                onClick={() => {
                  setKind(value);
                  spin();
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div
            className="roulette-wheel"
            data-landed={landed || undefined}
            onPointerDown={(e) => {
              grab.current = landed ? e.clientX : null;
            }}
            onPointerUp={(e) => {
              // A push with the hand turns the wheel, too.
              if (
                grab.current !== null &&
                Math.abs(e.clientX - grab.current) > 40
              )
                spin();
              grab.current = null;
            }}
          >
            {strip.length > 0 && (
              <div
                ref={(node) => {
                  track.current = node;
                  // The dialog mounts after the effect above when a turn comes back.
                  if (node && landed) place(node, stop);
                }}
              >
                {strip.map((t, n) => (
                  <img
                    key={n}
                    src={poster(t)}
                    alt=""
                    draggable={false}
                    data-winner={n === stop || undefined}
                  />
                ))}
              </div>
            )}
          </div>
          <div className="roulette-result" aria-live="polite">
            {error ? (
              <p>{error}</p>
            ) : (
              landed &&
              winner && (
                <>
                  <h2>
                    <Lettering item={winner} />
                  </h2>
                  <Meta item={winner} />
                </>
              )
            )}
          </div>
          <div className="roulette-actions">
            {landed && winner && !error && (
              <>
                <PlayIntentButton
                  item={winner}
                  className="primary-button"
                  aria-label={`Play ${winner.title}`}
                  onClick={() => onPlay(winner)}
                >
                  <Play size={18} fill="currentColor" /> Play
                </PlayIntentButton>
                <button
                  className="glass-button"
                  aria-label={`More info: ${winner.title}`}
                  onClick={() => onOpen(winner)}
                >
                  <Info size={18} /> More info
                </button>
              </>
            )}
            <button ref={again} className="glass-button" onClick={spin}>
              <Dices size={18} /> Spin again
            </button>
          </div>
          <Dialog.Close
            className="icon-button roulette-close"
            aria-label="Close"
          >
            <X size={22} />
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
