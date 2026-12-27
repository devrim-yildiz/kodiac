import type { ReactNode } from "react";
import { accents, usePrefs } from "../prefs";
import type { Prefs } from "../prefs";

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
/** What the player does by itself on this device. */
export function WatchingSettings() {
  const { subtitleSize, subtitleBackground, change } = usePrefs();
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
        <label className="settings-row">
          <span className="settings-row-text">
            <strong>Subtitle size</strong>
          </span>
          <span className="settings-row-control">
            <select
              value={subtitleSize}
              onChange={(e) =>
                change({
                  subtitleSize: e.target.value as Prefs["subtitleSize"],
                })
              }
            >
              {sizes.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </span>
        </label>
        <label className="settings-row">
          <span className="settings-row-text">
            <strong>Subtitle background</strong>
          </span>
          <span className="settings-row-control">
            <select
              value={subtitleBackground}
              onChange={(e) =>
                change({
                  subtitleBackground: e.target
                    .value as Prefs["subtitleBackground"],
                })
              }
            >
              {backgrounds.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </span>
        </label>
      </div>
      <div
        className={`subtitle-sample is-${subtitleSize} on-${subtitleBackground}`}
        aria-hidden="true"
      >
        <span>So this is how it reads from the sofa.</span>
      </div>
    </>
  );
}
