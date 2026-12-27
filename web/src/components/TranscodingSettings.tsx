import "../transcoding.css";

const DEFAULTS: Record<string, string> = {
  hw_accel: "auto",
  transcode_preset: "ultrafast",
  transcode_max_height: "1080",
  transcode_bitrate: "auto",
  transcode_audio_bitrate: "192",
};

const HARDWARE: [string, string][] = [
  ["qsv", "Intel Quick Sync"],
  ["nvenc", "NVIDIA NVENC"],
  ["amf", "AMD AMF"],
  ["vaapi", "VAAPI"],
  ["videotoolbox", "Apple VideoToolbox"],
];
const HEIGHTS: [string, string][] = [
  ["original", "Original (no limit)"],
  ["2160", "2160p (4K)"],
  ["1440", "1440p"],
  ["1080", "1080p"],
  ["720", "720p"],
  ["480", "480p"],
];
const BITRATES = ["2", "4", "8", "12", "20"];
const AUDIO = ["128", "192", "256", "320"];
const SPEEDS: [string, string][] = [
  ["ultrafast", "Fastest, lower quality"],
  ["superfast", "Fast, lower quality"],
  ["veryfast", "Balanced"],
  ["fast", "Slow, better quality"],
  ["medium", "Slower, better quality"],
];
export const TRANSCODE_PRESETS: {
  name: string;
  values: Record<string, string>;
}[] = [
  {
    name: "Save data",
    values: {
      transcode_max_height: "720",
      transcode_bitrate: "auto",
      transcode_audio_bitrate: "128",
    },
  },
  {
    name: "Balanced",
    values: {
      transcode_max_height: "1080",
      transcode_bitrate: "auto",
      transcode_audio_bitrate: "192",
    },
  },
  {
    name: "Best quality",
    values: {
      transcode_max_height: "2160",
      transcode_bitrate: "20",
      transcode_audio_bitrate: "320",
    },
  },
];

// Fills missing or empty keys with the defaults.
const resolve = (values: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(DEFAULTS).map(([k, d]) => [k, values[k] || d]),
  );

// Automatic bitrate in Mbit/s for a max height ("original" means no limit).
export function autoBitrate(maxHeight: string): number {
  const h = maxHeight === "original" ? Infinity : Number(maxHeight);
  return h <= 480 ? 2 : h <= 720 ? 4 : h <= 1080 ? 8 : h <= 1440 ? 12 : 20;
}

// Hours of video take gigabytes: Mbit/s * 3600 s / 8 bits / 1000 MB per GB.
export function gbPerHour(videoMbit: number, audioKbit: number): number {
  return ((videoMbit + audioKbit / 1000) * 3600) / 8 / 1000;
}

// Name of the preset whose three values equal the current ones, or null.
export function matchingPreset(values: Record<string, string>): string | null {
  const current = resolve(values);
  return (
    TRANSCODE_PRESETS.find((preset) =>
      Object.entries(preset.values).every(([k, v]) => current[k] === v),
    )?.name ?? null
  );
}

export function TranscodingSettings({
  values,
  encoders,
  onChange,
}: {
  values: Record<string, string>;
  encoders: string[];
  onChange: (key: string, value: string) => void;
}) {
  const v = resolve(values);
  const hw = v.hw_accel;
  const hardwareChosen = hw !== "auto" && hw !== "software";
  const height = v.transcode_max_height;
  const videoMbit =
    v.transcode_bitrate === "auto"
      ? autoBitrate(height)
      : Number(v.transcode_bitrate);
  const audioKbit = Number(v.transcode_audio_bitrate);
  const active = matchingPreset(v);
  const large = height === "original" || Number(height) >= 1440;
  const summary = `Converted video: up to ${height === "original" ? "original resolution" : `${height}p`} at ${videoMbit} Mbit/s, about ${gbPerHour(videoMbit, audioKbit).toFixed(1)} GB per hour.`;

  return (
    <div className="settings-fields settings-group transcoding-settings">
      <p>
        Converted copies are only made when a browser cannot play the original
        file. Original files are never changed.
      </p>
      <div
        className="transcoding-presets"
        role="group"
        aria-label="Quick presets"
      >
        {TRANSCODE_PRESETS.map((preset) => (
          <button
            key={preset.name}
            type="button"
            className="secondary-button"
            aria-pressed={active === preset.name}
            onClick={() =>
              Object.entries(preset.values).forEach(([k, val]) =>
                onChange(k, val),
              )
            }
          >
            {preset.name}
          </button>
        ))}
      </div>
      <label>
        Video encoder
        <select
          value={hw}
          onChange={(e) => onChange("hw_accel", e.target.value)}
        >
          <option value="auto">Automatic</option>
          <option value="software">Software</option>
          {HARDWARE.filter(
            ([id]) => !encoders.length || encoders.includes(id) || id === hw,
          ).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
              {encoders.length > 0 && !encoders.includes(id)
                ? " (Not found on this server)"
                : ""}
            </option>
          ))}
        </select>
      </label>
      <label>
        Maximum resolution
        <select
          value={height}
          onChange={(e) => onChange("transcode_max_height", e.target.value)}
        >
          {HEIGHTS.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Video bitrate
        <select
          value={v.transcode_bitrate}
          onChange={(e) => onChange("transcode_bitrate", e.target.value)}
        >
          <option value="auto">Automatic ({autoBitrate(height)} Mbit/s)</option>
          {BITRATES.map((b) => (
            <option key={b} value={b}>
              {b} Mbit/s
            </option>
          ))}
        </select>
      </label>
      <label>
        Audio bitrate
        <select
          value={v.transcode_audio_bitrate}
          onChange={(e) => onChange("transcode_audio_bitrate", e.target.value)}
        >
          {AUDIO.map((a) => (
            <option key={a} value={a}>
              {a} kbit/s
            </option>
          ))}
        </select>
      </label>
      <label>
        Software speed
        <select
          disabled={hardwareChosen}
          value={v.transcode_preset}
          onChange={(e) => onChange("transcode_preset", e.target.value)}
        >
          {SPEEDS.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <span className="field-hint">
          {hardwareChosen
            ? "Not used when a hardware encoder is selected."
            : "Slower presets use more CPU and can reduce bandwidth."}
        </span>
      </label>
      <label className="transcoding-switch">
        <span>
          Natural colours from HDR
          <span className="field-hint">
            Converts HDR films to normal brightness and colour instead of a
            grey, washed-out picture.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={values.tone_mapping !== "false"}
          onChange={(e) => onChange("tone_mapping", String(e.target.checked))}
        />
      </label>
      <label className="transcoding-switch">
        <span>
          Moving previews
          <span className="field-hint">
            Short scenes on Home. Only made when a hardware encoder works, and
            never more than two at once.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={values.preview_clips !== "false"}
          onChange={(e) => onChange("preview_clips", String(e.target.checked))}
        />
      </label>
      <div className="transcoding-summary" aria-live="polite">
        <p>{summary}</p>
        {large && (
          <p className="field-hint">
            Browsers and small servers, such as a Raspberry Pi, may not keep up
            at this resolution.
          </p>
        )}
      </div>
    </div>
  );
}
