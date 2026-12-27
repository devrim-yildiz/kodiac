import { useEffect, useRef, useState } from "react";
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
const RUSH = 30;
const poster = (t: Title) => card(t.poster_url)!;
/** Cannot decide? A wheel of posters stops at something unwatched that suits this profile. */
export default function Roulette({
  kind: first,
  titles,
  onOpen,
  onPlay,
  onClose,
}: {
  kind: string;
  titles: Title[];
  onOpen: (item: Title) => void;
  onPlay: (item: Title) => void;
  onClose: () => void;
}) {
  const profileId = useSession((s) => s.profileId);
  const [kind, setKind] = useState(first);
  const [round, setRound] = useState(0);
  const [strip, setStrip] = useState<Title[]>([]);
  const [landed, setLanded] = useState(false);
  const [error, setError] = useState("");
  // The library keeps loading behind the wheel and must not turn it again.
  const all = useRef(titles);
  all.current = titles;
  const again = useRef<HTMLButtonElement>(null);
  useEffect(() => {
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
        if (
          !others.length ||
          matchMedia("(prefers-reduced-motion: reduce)").matches
        )
          setLanded(true);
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
                onClick={() => setKind(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="roulette-wheel" data-landed={landed || undefined}>
            {strip.length > 0 && (
              <div
                key={`${winner?.id}:${round}`}
                style={{ "--stop": stop } as React.CSSProperties}
                onAnimationEnd={(e) => {
                  if (e.target === e.currentTarget) setLanded(true);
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
            <button
              ref={again}
              className="glass-button"
              onClick={() => setRound((n) => n + 1)}
            >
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
