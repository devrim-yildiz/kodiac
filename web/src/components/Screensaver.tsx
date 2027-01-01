import { useEffect, useRef, useState } from "react";
import { usePrefs } from "../prefs";
import { usePlayer } from "../store";
import type { Title } from "../types";
import { Lettering } from "./Lettering";
import { hiRes } from "./shared";

const IDLE = 5 * 60_000;
const SHOWN = 14_000;
const signs = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"];

/** Slowly moving scenes from the library once nobody has touched the page for a while. */
export function Screensaver({ titles }: { titles: Title[] }) {
  const on = usePrefs((s) => s.screensaver);
  const playing = usePlayer((s) => s.playing);
  const [awake, setAwake] = useState(true);
  const asleep = useRef(false);
  asleep.current = !awake;
  const [step, setStep] = useState(0);
  const [now, setNow] = useState(() => new Date());
  const scenes = titles.filter((t) => t.backdrop_url);
  const ready = on && !playing && scenes.length > 2;
  useEffect(() => {
    if (!ready) {
      setAwake(true);
      return;
    }
    let timer = 0;
    const wait = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => setAwake(false), IDLE);
    };
    let last: [number, number] | null = null;
    const sign = (event: Event) => {
      if (event.type === "pointermove") {
        // A desk that trembles is not a person.
        const { clientX: x, clientY: y } = event as PointerEvent;
        const moved = last && Math.hypot(x - last[0], y - last[1]) > 6;
        last ??= [x, y];
        if (!moved) return;
        last = null;
      }
      // The first touch only wakes the page.
      if (asleep.current && event.type !== "pointermove") {
        event.preventDefault();
        event.stopPropagation();
      }
      setAwake(true);
      wait();
    };
    wait();
    const how = { capture: true, passive: false };
    for (const name of signs) window.addEventListener(name, sign, how);
    return () => {
      clearTimeout(timer);
      for (const name of signs) window.removeEventListener(name, sign, how);
    };
  }, [ready]);
  useEffect(() => {
    if (awake) return;
    setStep(Math.floor(Math.random() * 1000));
    setNow(new Date());
    const timer = setInterval(() => {
      setStep((n) => n + 1);
      setNow(new Date());
    }, SHOWN);
    return () => clearInterval(timer);
  }, [awake]);
  if (awake || !ready) return null;
  const at = (n: number) => scenes[n % scenes.length];
  return (
    <div className="screensaver" aria-hidden="true">
      {/* The next picture is loaded under the current one. */}
      {[step + 1, step].map((n) => (
        <img
          key={n}
          className={n === step ? "is-on" : ""}
          src={hiRes(at(n).backdrop_url) || undefined}
          alt=""
          style={{ transformOrigin: n % 2 ? "20% 30%" : "80% 60%" }}
        />
      ))}
      <div key={step} className="screensaver-title">
        <Lettering item={at(step)} />
      </div>
      <time>
        {now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
      </time>
    </div>
  );
}
