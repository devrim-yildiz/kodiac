// Blu-ray picture subtitles (PGS) over the playing video.
//
// The server sends short passages of the untouched track; this file unpacks the pictures
// and draws them at their place on the disc's frame, whatever black bars were cut off.
import { idPath } from "../types";

interface Picture {
  width: number;
  height: number;
  data: Uint8Array;
}
type Palette = Uint8ClampedArray;
/** What is on screen from `time` on; nothing when `items` is empty. */
export interface Frame {
  time: number;
  width: number;
  height: number;
  palette: Palette;
  items: { picture: Picture; x: number; y: number }[];
}

/** Read every screen of a passage. Damaged segments are skipped. */
export function parsePgs(buffer: ArrayBuffer): Frame[] {
  const view = new DataView(buffer);
  const frames: Frame[] = [];
  let palettes = new Map<number, Palette>();
  let pictures = new Map<number, Picture>();
  let parts: {
    id: number;
    width: number;
    height: number;
    chunks: Uint8Array[];
  };
  parts = { id: -1, width: 0, height: 0, chunks: [] };
  let screen: {
    time: number;
    width: number;
    height: number;
    palette: number;
    objects: { id: number; x: number; y: number }[];
  } | null = null;
  let at = 0;
  while (at + 13 <= view.byteLength && view.getUint16(at) === 0x5047) {
    const time = view.getUint32(at + 2) / 90000;
    const type = view.getUint8(at + 10);
    const size = view.getUint16(at + 11);
    const p = at + 13;
    at = p + size;
    if (at > view.byteLength) break;
    if (type === 0x16 && size >= 11) {
      // A new epoch forgets everything that came before.
      if (view.getUint8(p + 7) === 0x80) {
        palettes = new Map();
        pictures = new Map();
      }
      const objects = [];
      let o = p + 11;
      for (let n = view.getUint8(p + 10); n > 0 && o + 8 <= at; n--) {
        objects.push({
          id: view.getUint16(o),
          x: view.getUint16(o + 4),
          y: view.getUint16(o + 6),
        });
        o += view.getUint8(o + 3) & 0x80 ? 16 : 8;
      }
      screen = {
        time,
        width: view.getUint16(p),
        height: view.getUint16(p + 2),
        palette: view.getUint8(p + 9),
        objects,
      };
    } else if (type === 0x14 && size >= 2) {
      const id = view.getUint8(p);
      const palette = palettes.get(id)?.slice() ?? new Uint8ClampedArray(1024);
      // Discs above DVD size use the newer colour matrix.
      const hd = (screen?.height || 1080) >= 720;
      for (let o = p + 2; o + 5 <= at; o += 5) {
        const y = 1.164 * (view.getUint8(o + 1) - 16);
        const cr = view.getUint8(o + 2) - 128;
        const cb = view.getUint8(o + 3) - 128;
        palette.set(
          hd
            ? [
                y + 1.793 * cr,
                y - 0.213 * cb - 0.533 * cr,
                y + 2.112 * cb,
                view.getUint8(o + 4),
              ]
            : [
                y + 1.596 * cr,
                y - 0.391 * cb - 0.813 * cr,
                y + 2.018 * cb,
                view.getUint8(o + 4),
              ],
          view.getUint8(o) * 4,
        );
      }
      palettes.set(id, palette);
    } else if (type === 0x15 && size >= 4) {
      const first = view.getUint8(p + 3) & 0x80;
      if (first && size >= 11)
        parts = {
          id: view.getUint16(p),
          width: view.getUint16(p + 7),
          height: view.getUint16(p + 9),
          chunks: [],
        };
      parts.chunks.push(
        new Uint8Array(buffer, p + (first ? 11 : 4), size - (first ? 11 : 4)),
      );
      if (view.getUint8(p + 3) & 0x40) {
        const data = new Uint8Array(
          parts.chunks.reduce((sum, c) => sum + c.length, 0),
        );
        let o = 0;
        for (const chunk of parts.chunks) {
          data.set(chunk, o);
          o += chunk.length;
        }
        pictures.set(parts.id, {
          width: parts.width,
          height: parts.height,
          data,
        });
      }
    } else if (type === 0x80 && screen) {
      const now = screen;
      frames.push({
        time: now.time,
        width: now.width,
        height: now.height,
        palette: palettes.get(now.palette) || new Uint8ClampedArray(1024),
        items: now.objects.flatMap(({ id, x, y }) => {
          const picture = pictures.get(id);
          return picture ? [{ picture, x, y }] : [];
        }),
      });
      screen = null;
    }
  }
  return frames;
}
/** Unpack the run-length coded picture into RGBA. */
export function unpack({ width, height, data }: Picture, palette: Palette) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  let x = 0;
  let y = 0;
  let o = 0;
  while (o < data.length && y < height) {
    let color = data[o++];
    let run = 1;
    if (!color) {
      const flags = data[o++];
      if (!flags) {
        x = 0;
        y++;
        continue;
      }
      run = flags & 0x3f;
      if (flags & 0x40) run = (run << 8) | data[o++];
      if (flags & 0x80) color = data[o++];
    }
    const rgba = palette.subarray(color * 4, color * 4 + 4);
    for (const end = Math.min(width, x + run); x < end; x++)
      pixels.set(rgba, (y * width + x) * 4);
  }
  return pixels;
}

const PASSAGE = 180;
/** Seconds read twice, so a passage never begins in the middle of a line. */
const LEAD = 10;
/** Draw the track until the returned function is called. */
export function attachPgs(
  video: HTMLVideoElement,
  itemId: string,
  index: number,
  delay: () => number,
  failed: () => void,
) {
  const canvas = document.createElement("canvas");
  canvas.className = "pgs-subtitles";
  video.after(canvas);
  const context = canvas.getContext("2d")!;
  const stop = new AbortController();
  let passages: { from: number; frames: Frame[] }[] = [];
  let busy = false;
  let quietUntil = 0;
  let failures = 0;
  let shown: Frame | undefined;
  let size = "";
  let request = 0;
  const load = (from: number) => {
    busy = true;
    fetch(
      `/api/v1/videos/${idPath(itemId)}/subtitles/${index}.sup?from=${from.toFixed(1)}`,
      { signal: stop.signal, credentials: "same-origin" },
    )
      .then(async (answer) => {
        if (!answer.ok) throw new Error(String(answer.status));
        const frames = parsePgs(await answer.arrayBuffer());
        failures = 0;
        passages = [...passages.slice(-2), { from, frames }];
      })
      .catch(() => {
        if (stop.signal.aborted) return;
        quietUntil = performance.now() + 5000;
        if (++failures === 3) failed();
      })
      .finally(() => (busy = false));
  };
  const covers = (p: { from: number }, time: number) =>
    time >= (p.from ? p.from + LEAD : 0) && time < p.from + PASSAGE;
  const draw = (frame: Frame | undefined, width: number, height: number) => {
    canvas.width = width;
    canvas.height = height;
    if (!frame?.items.length || !video.videoWidth) return;
    // The video keeps its shape inside the stage; the disc's frame is as wide as the video.
    const fit = Math.min(width / video.videoWidth, height / video.videoHeight);
    const scale = (video.videoWidth * fit) / frame.width;
    const left = (width - frame.width * scale) / 2;
    const top = (height - frame.height * scale) / 2;
    for (const { picture, x, y } of frame.items) {
      if (!picture.width || !picture.height) continue;
      const sheet = new OffscreenCanvas(picture.width, picture.height);
      sheet
        .getContext("2d")!
        .putImageData(
          new ImageData(
            unpack(picture, frame.palette),
            picture.width,
            picture.height,
          ),
          0,
          0,
        );
      const high = picture.height * scale;
      context.imageSmoothingQuality = "high";
      context.drawImage(
        sheet,
        left + x * scale,
        Math.max(0, Math.min(height - high, top + y * scale)),
        picture.width * scale,
        high,
      );
    }
  };
  const step = () => {
    request = requestAnimationFrame(step);
    const time = Math.max(0, video.currentTime - delay());
    const here = passages.filter((p) => covers(p, time)).pop();
    if (!busy && performance.now() > quietUntil && video.readyState) {
      const ahead = time + 40;
      if (!here) load(Math.max(0, time - LEAD));
      else if (
        ahead < video.duration &&
        !passages.some((p) => covers(p, ahead))
      )
        load(here.from + PASSAGE - 2 * LEAD);
    }
    const frame = here?.frames.filter((f) => f.time <= time).pop();
    const width = Math.round(canvas.clientWidth * devicePixelRatio);
    const height = Math.round(canvas.clientHeight * devicePixelRatio);
    if (frame === shown && size === `${width}:${height}`) return;
    shown = frame;
    size = `${width}:${height}`;
    draw(frame, width, height);
  };
  step();
  return () => {
    stop.abort();
    cancelAnimationFrame(request);
    canvas.remove();
  };
}
