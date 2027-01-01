// ThumbHash decoder for opaque images. Mirrors src/aether/thumbhash.rs; the
// format is Evan Wallace's ThumbHash (public domain reference implementation).
// Hashes with an alpha channel are not produced by the server and decode to null.

export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length < 10 || hex.length % 2 || /[^0-9a-f]/i.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

export function thumbHashToRGBA(
  hash: Uint8Array,
): { w: number; h: number; rgba: Uint8ClampedArray<ArrayBuffer> } | null {
  if (hash.length < 5) return null;
  const header24 = hash[0] | (hash[1] << 8) | (hash[2] << 16);
  const header16 = hash[3] | (hash[4] << 8);
  if (header24 >> 23) return null;
  const lDc = (header24 & 63) / 63;
  const pDc = ((header24 >> 6) & 63) / 31.5 - 1;
  const qDc = ((header24 >> 12) & 63) / 31.5 - 1;
  const lScale = ((header24 >> 18) & 31) / 31;
  const pScale = ((header16 >> 3) & 63) / 63;
  const qScale = ((header16 >> 9) & 63) / 63;
  const landscape = header16 >> 15;
  const stored = header16 & 7;
  if (!stored) return null;
  const lx = Math.max(3, landscape ? 7 : stored);
  const ly = Math.max(3, landscape ? stored : 7);
  let index = 0;
  const channel = (nx: number, ny: number, scale: number) => {
    const ac: number[] = [];
    for (let cy = 0; cy < ny; cy++)
      for (let cx = cy ? 0 : 1; cx * ny < nx * (ny - cy); cx++) {
        const byte = hash[5 + (index >> 1)] ?? 0;
        ac.push((((byte >> ((index++ & 1) << 2)) & 15) / 7.5 - 1) * scale);
      }
    return ac;
  };
  const lAc = channel(lx, ly, lScale);
  // Chroma is boosted slightly to compensate for quantization, as in the reference decoder.
  const pAc = channel(3, 3, pScale * 1.25);
  const qAc = channel(3, 3, qScale * 1.25);
  const ratio = (landscape ? 7 : stored) / (landscape ? stored : 7);
  const w = Math.round(ratio > 1 ? 32 : 32 * ratio);
  const h = Math.round(ratio > 1 ? 32 / ratio : 32);
  const rgba = new Uint8ClampedArray(w * h * 4);
  const fx: number[] = [];
  const fy: number[] = [];
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i += 4) {
      let l = lDc;
      let p = pDc;
      let q = qDc;
      for (let cx = 0; cx < Math.max(lx, 3); cx++)
        fx[cx] = Math.cos((Math.PI / w) * (x + 0.5) * cx);
      for (let cy = 0; cy < Math.max(ly, 3); cy++)
        fy[cy] = Math.cos((Math.PI / h) * (y + 0.5) * cy);
      for (let cy = 0, j = 0; cy < ly; cy++)
        for (let cx = cy ? 0 : 1; cx * ly < lx * (ly - cy); cx++, j++)
          l += lAc[j] * fx[cx] * fy[cy] * 2;
      for (let cy = 0, j = 0; cy < 3; cy++)
        for (let cx = cy ? 0 : 1; cx < 3 - cy; cx++, j++) {
          const f = fx[cx] * fy[cy] * 2;
          p += pAc[j] * f;
          q += qAc[j] * f;
        }
      const b = l - (2 / 3) * p;
      const r = (3 * l - b + q) / 2;
      const g = r - q;
      rgba[i] = 255 * r;
      rgba[i + 1] = 255 * g;
      rgba[i + 2] = 255 * b;
      rgba[i + 3] = 255;
    }
  return { w, h, rgba };
}

// Paint a hash onto a canvas. A canvas is used instead of a data: image so the
// Content-Security-Policy can stay at img-src 'self'.
export function paintThumbHash(canvas: HTMLCanvasElement, hex: string) {
  const bytes = hexToBytes(hex);
  const image = bytes && thumbHashToRGBA(bytes);
  if (!image) return false;
  canvas.width = image.w;
  canvas.height = image.h;
  const context = canvas.getContext("2d");
  if (!context) return false;
  context.putImageData(new ImageData(image.rgba, image.w, image.h), 0, 0);
  return true;
}
