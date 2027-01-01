import { useState } from "react";
import type { ReactNode } from "react";
import { accents, usePrefs } from "../prefs";
import type { Prefs } from "../prefs";
import type { Title } from "../types";
import { hiRes } from "./shared";

function Toggle({
  title,
  help,
  name,
}: {
  title: string;
  help: ReactNode;
  name:
    | "previews"
    | "skipIntro"
    | "autoplayNext"
    | "ambient"
    | "glow"
    | "screensaver";
}) {
  const prefs = usePrefs();
  return (
    <label className="settings-row">
      <span className="settings-row-text">
        <strong>{title}</strong>
        <span className="field-hint">{help}</span>
      </span>
      <span className="settings-row-control">
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={prefs[name]}
          onChange={(e) => prefs.change({ [name]: e.target.checked })}
        />
      </span>
    </label>
  );
}
/** Colour and motion. Saved on this device as they are changed. */
export function LookSettings() {
  const { accent, change } = usePrefs();
  return (
    <>
      <p className="settings-lede">
        Saved on this device right away, so the phone and the TV can differ.
      </p>
      <div className="settings-group">
        <div className="settings-row">
          <span className="settings-row-text">
            <strong>Accent colour</strong>
            <span className="field-hint">
              Progress bars, marks and the focus ring.
            </span>
          </span>
          <div
            className="accent-choices"
            role="group"
            aria-label="Accent colour"
          >
            {(Object.keys(accents) as Prefs["accent"][]).map((id) => (
              <button
                key={id}
                aria-label={accents[id][0]}
                title={accents[id][0]}
                aria-pressed={accent === id}
                style={{ background: accents[id][1] }}
                onClick={() => change({ accent: id })}
              />
            ))}
          </div>
        </div>
        <Toggle
          name="previews"
          title="Moving previews"
          help="Play a short scene when you rest on a poster and on the opening picture."
        />
        <Toggle
          name="glow"
          title="Light around the film"
          help="The picture glows softly into the black bars of the player."
        />
        <Toggle
          name="screensaver"
          title="Screensaver"
          help="After five quiet minutes, scenes from your library fill the screen."
        />
        <Toggle
          name="ambient"
          title="Colour from the picture"
          help="Home takes a hint of colour from the title on screen."
        />
      </div>
    </>
  );
}
const sizes: [Prefs["subtitleSize"], string][] = [
  ["small", "Small"],
  ["medium", "Medium"],
  ["large", "Large"],
  ["huge", "Very large"],
];
const backgrounds: [Prefs["subtitleBackground"], string][] = [
  ["none", "Outline only"],
  ["shade", "Shaded"],
  ["solid", "Solid black"],
];
/** All options side by side; a menu would hide what there is. */
function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}) {
  return (
    <div className="settings-row">
      <span className="settings-row-text">
        <strong>{label}</strong>
      </span>
      <div className="choice" role="group" aria-label={label}>
        {options.map(([id, name]) => (
          <button
            key={id}
            aria-pressed={id === value}
            onClick={() => onChange(id)}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}
/** What the player does by itself on this device. */
export function WatchingSettings({ titles }: { titles: Title[] }) {
  const { subtitleSize, subtitleBackground, change } = usePrefs();
  const [scene] = useState(() => {
    const scenes = titles.filter((t) => t.backdrop_url);
    return scenes[Math.floor(Math.random() * scenes.length)];
  });
  return (
    <>
      <h3>On this device</h3>
      <div className="settings-group">
        <Toggle
          name="skipIntro"
          title="Skip intros automatically"
          help="Intros and recaps are found from chapters or by comparing episodes. Seek back to watch one anyway."
        />
        <Toggle
          name="autoplayNext"
          title="Start the next episode"
          help="Count down during the credits and continue. Off shows only the button."
        />
      </div>
      <h3>Subtitle look</h3>
      <div className="settings-group subtitle-look">
        <div
          className={`subtitle-sample is-${subtitleSize} on-${subtitleBackground}`}
          aria-hidden="true"
        >
          {scene && <img src={hiRes(scene.backdrop_url)!} alt="" />}
          <span>We are not alone up here.</span>
          {scene && <small>{scene.title}</small>}
        </div>
        <Choice
          label="Subtitle size"
          value={subtitleSize}
          options={sizes}
          onChange={(value) => change({ subtitleSize: value })}
        />
        <Choice
          label="Subtitle background"
          value={subtitleBackground}
          options={backgrounds}
          onChange={(value) => change({ subtitleBackground: value })}
        />
      </div>
    </>
  );
}
