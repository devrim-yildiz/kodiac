import type { Source } from "../types";

/** Tracks whose words can be searched. Forced ones hold a handful of lines. */
export const spokenTracks = (source: Source | null) =>
  source?.MediaStreams.filter(
    (s) => s.Type === "Subtitle" && s.IsTextSubtitleStream && !s.IsForced,
  ) || [];
export interface Line {
  at: number;
  text: string;
}
const seconds = (clock: string) =>
  clock.split(":").reduce((sum, part) => sum * 60 + parseFloat(part), 0);
const names: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  nbsp: " ",
  lrm: "",
  rlm: "",
};
/** Stands for a subtitle file from this device instead of a track of the film. */
export const OWN_SUBTITLES = -2;
/** Turn an SRT or WebVTT file into WebVTT. Old files are often not UTF-8. */
export function subtitleFile(bytes: ArrayBuffer): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("windows-1252").decode(bytes);
  }
  text = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!text.startsWith("WEBVTT"))
    text = `WEBVTT\n\n${text.replace(/(\d+:\d\d:\d\d),(\d{1,3})/g, "$1.$2")}`;
  return parseLines(text).length ? text : null;
}
/** What is said in a WebVTT track, in order, without markup and repeats. */
export function parseLines(vtt: string): Line[] {
  const lines: Line[] = [];
  for (const block of vtt.replace(/\r/g, "").split(/\n\n+/)) {
    const rows = block.split("\n");
    const timing = rows.findIndex((r) => r.includes("-->"));
    if (timing < 0) continue;
    const text = rows
      .slice(timing + 1)
      .join(" ")
      .replace(/<[^>]*>|\{[^}]*\}/g, "")
      .replace(/&(\w+);/g, (all, name) => names[name] ?? all)
      .replace(/\s+/g, " ")
      .trim();
    const at = seconds(rows[timing].split("-->")[0].trim());
    if (text && Number.isFinite(at) && text !== lines.at(-1)?.text)
      lines.push({ at, text });
  }
  return lines.sort((a, b) => a.at - b.at);
}
/** Case, accents and punctuation do not matter: nobody remembers a line exactly. */
export const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
/** Lines with every word, those with the exact phrase first. A sentence may run over two lines. */
export function findLines(lines: Line[], query: string, most = 60): Line[] {
  const phrase = plain(query);
  if (phrase.length < 2) return [];
  const words = phrase.split(" ");
  const exact: Line[] = [];
  const loose: Line[] = [];
  lines.forEach((line, n) => {
    const own = plain(line.text);
    const next = lines[n + 1];
    if (own.includes(phrase)) exact.push(line);
    else if (words.every((w) => own.includes(w))) loose.push(line);
    else if (words.length > 1 && next && next.at - line.at < 8) {
      const both = plain(next.text);
      if (!both.includes(phrase) && `${own} ${both}`.includes(phrase))
        exact.push({ at: line.at, text: `${line.text} ${next.text}` });
    }
  });
  return [...exact, ...loose].slice(0, most);
}
