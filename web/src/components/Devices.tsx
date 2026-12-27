import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  MonitorSmartphone,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipForward,
  Volume2,
  X,
} from "lucide-react";
import { message } from "../api";
import { command, openHere, stopHere, useDevices } from "../devices";
import type { Device, RemoteCommand } from "../devices";
import { usePlayer } from "../store";

const clock = (n: number) => {
  const s = Math.max(0, Math.floor(n));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return `${h ? `${h}:` : ""}${h ? String(m).padStart(2, "0") : m}:${String(s % 60).padStart(2, "0")}`;
};
/** Appears only while Kodiac is open somewhere else too. */
export function DevicesButton() {
  const others = useDevices((s) => s.others);
  if (!others.length) return null;
  const playing = others.some((d) => d.playback.item_id);
  return (
    <button
      className={`icon-button devices-button ${playing ? "is-live" : ""}`}
      data-tip="Play on another device"
      data-tip-side="below left"
      aria-label={playing ? "Other devices, one is playing" : "Other devices"}
      onClick={async () => {
        if (document.fullscreenElement)
          await document.exitFullscreen().catch(() => {});
        useDevices.setState({ open: true });
      }}
    >
      <MonitorSmartphone size={20} />
    </button>
  );
}
function Remote({
  device,
  onError,
}: {
  device: Device;
  onError: (text: string) => void;
}) {
  const at = useDevices((s) => s.at);
  const here = usePlayer((s) => s.item);
  const [, tick] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const [volume, setVolume] = useState<number | null>(null);
  const p = device.playback;
  useEffect(() => {
    if (!p.playing) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [p.playing]);
  useEffect(() => {
    setDrag(null);
    setVolume(null);
  }, [p]);
  const now = Math.min(
    p.duration || Infinity,
    p.position + (p.playing ? (Date.now() - at) / 1000 : 0),
  );
  const send = (body: RemoteCommand) =>
    void command(device.id, body).catch((e) => onError(message(e)));
  const close = () => useDevices.setState({ open: false });
  if (!p.item_id)
    return (
      <section className="remote" aria-label={device.name}>
        <h3>{device.name}</h3>
        <p className="field-hint">Nothing is playing there.</p>
        {here && (
          <button
            className="secondary-button"
            onClick={() => {
              const { position } = usePlayer.getState();
              void command(device.id, {
                action: "open",
                item_id: here.id,
                value: position,
              })
                .then(stopHere)
                .then(close)
                .catch((e) => onError(message(e)));
            }}
          >
            <Play size={17} fill="currentColor" /> Move “{here.title}” there
          </button>
        )}
      </section>
    );
  return (
    <section className="remote" aria-label={device.name}>
      <h3>{device.name}</h3>
      <div className="remote-title">
        {p.picture && (
          <img
            src={p.picture}
            alt=""
            onError={(e) => {
              e.currentTarget.hidden = true;
            }}
          />
        )}
        <div>
          <strong>{p.title}</strong>
          {p.subtitle && <span className="field-hint">{p.subtitle}</span>}
        </div>
      </div>
      <input
        type="range"
        aria-label={`Position on ${device.name}`}
        aria-valuetext={`${clock(drag ?? now)} of ${clock(p.duration)}`}
        min={0}
        max={Math.max(1, p.duration)}
        step={1}
        value={drag ?? now}
        onChange={(e) => setDrag(Number(e.target.value))}
        onPointerUp={() =>
          drag != null && send({ action: "seek", value: drag })
        }
        onKeyUp={() => drag != null && send({ action: "seek", value: drag })}
      />
      <div className="remote-times">
        <span>{clock(drag ?? now)}</span>
        <span>{clock(p.duration)}</span>
      </div>
      <div className="remote-buttons">
        <button
          className="icon-button"
          aria-label="Back 10 seconds"
          onClick={() => send({ action: "seek", value: Math.max(0, now - 10) })}
        >
          <RotateCcw size={24} />
        </button>
        <button
          className="icon-button remote-play"
          aria-label={p.playing ? "Pause" : "Play"}
          onClick={() => send({ action: p.playing ? "pause" : "play" })}
        >
          {p.playing ? (
            <Pause size={28} fill="currentColor" />
          ) : (
            <Play size={28} fill="currentColor" />
          )}
        </button>
        <button
          className="icon-button"
          aria-label="Forward 10 seconds"
          onClick={() => send({ action: "seek", value: now + 10 })}
        >
          <RotateCw size={24} />
        </button>
        {p.has_next && (
          <button
            className="icon-button"
            aria-label="Next episode"
            onClick={() => send({ action: "next" })}
          >
            <SkipForward size={24} />
          </button>
        )}
      </div>
      <label className="remote-volume">
        <Volume2 size={18} aria-hidden="true" />
        <input
          type="range"
          aria-label={`Volume on ${device.name}`}
          min={0}
          max={1}
          step={0.05}
          value={volume ?? p.volume}
          onChange={(e) => {
            setVolume(Number(e.target.value));
            send({ action: "volume", value: Number(e.target.value) });
          }}
        />
      </label>
      <div className="remote-foot">
        <button
          className="primary-button"
          onClick={() =>
            void openHere(p.item_id!, now)
              .then(() => command(device.id, { action: "stop" }))
              .then(close)
              .catch((e) => onError(message(e)))
          }
        >
          Continue here
        </button>
        <button
          className="secondary-button"
          onClick={() => send({ action: "stop" })}
        >
          Stop
        </button>
      </div>
    </section>
  );
}
export function Devices() {
  const { open, others } = useDevices();
  const [error, setError] = useState("");
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(open) => {
        setError("");
        useDevices.setState({ open });
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay over-player" />
        <Dialog.Content
          className="profile-dialog devices-dialog glass over-player"
          aria-describedby={undefined}
        >
          <Dialog.Title>Other devices</Dialog.Title>
          <Dialog.Close className="sheet-close icon-button" aria-label="Close">
            <X size={19} />
          </Dialog.Close>
          {error && (
            <p role="alert" className="inline-error">
              {error}
            </p>
          )}
          {others.length ? (
            others.map((d) => (
              <Remote key={d.id} device={d} onError={setError} />
            ))
          ) : (
            <p className="field-hint">
              Open Kodiac on your phone or another computer with this account,
              and it can be controlled from here.
            </p>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
