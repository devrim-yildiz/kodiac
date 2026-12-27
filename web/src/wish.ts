import { genreNames } from "./rows";
import type { Title } from "./types";

type Test = (item: Title) => boolean;
const genre =
  (pattern: RegExp): Test =>
  (item) =>
    genreNames(item).some((name) => pattern.test(name));
const minutes = (item: Title) =>
  item.kind === "movie" && item.runtime_seconds
    ? item.runtime_seconds / 60
    : null;
/** Words people use, in English and German, and what they mean for a title. */
const WORDS: [RegExp, Test][] = [
  [
    /^(horror(film\w*|movies?)?|scary|creepy|grusel\w*|gruslig(e[nrs]?)?)$/,
    genre(/horror/i),
  ],
  [/^action(film\w*|movies?)?$/, genre(/action/i)],
  [
    /^(comed(y|ies)|funny|lustig(e[nrs]?)?|witzig(e[nrs]?)?|kom(ö|oe)die\w*)$/,
    genre(/comedy/i),
  ],
  [/^(dramas?|dramen|sad|traurig(e[nrs]?)?)$/, genre(/drama/i)],
  [/^(thrillers?|suspense|spannend(e[nrs]?)?)$/, genre(/thriller|mystery/i)],
  [/^(romance|romantic|romanti\w*|love|liebes?\w*)$/, genre(/romance/i)],
  [/^(animation|animated|cartoons?|zeichentrick\w*)$/, genre(/animation/i)],
  [/^(family|kids|familie\w*|kinder\w*)$/, genre(/family|kids/i)],
  [/^fantasy$/, genre(/fantasy/i)],
  [/^(sci-?fi|science-?fiction|space|weltraum)$/, genre(/sci/i)],
  [/^(crime|krimis?)$/, genre(/crime/i)],
  [/^(mystery|mysteries|r(ä|ae)tsel\w*)$/, genre(/mystery/i)],
  [/^(adventures?|abenteuer\w*)$/, genre(/adventure/i)],
  [/^(war|krieg\w*)$/, genre(/war/i)],
  [/^westerns?$/, genre(/western/i)],
  [/^(documentar(y|ies)|doku\w*)$/, genre(/documentary/i)],
  [/^(movies?|films?|filme[ns]?)$/, (t) => t.kind === "movie"],
  [/^(series|shows?|serien?)$/, (t) => t.kind === "show"],
  [/^animes?$/, (t) => Boolean(t.is_anime)],
  [/^(short|kurz(e[nrs]?)?)$/, (t) => (minutes(t) ?? 999) < 100],
  [/^(long|lang(e[nrs]?)?)$/, (t) => (minutes(t) ?? 0) > 140],
  [
    /^(good|best|great|gut(e[nrs]?)?|beste[nrs]?)$/,
    (t) => (t.rating ?? 0) >= 7.5,
  ],
];
const FILLERS =
  /^(a|an|the|and|or|from|of|in|with|some|something|und|oder|aus|den|der|die|das|dem|von|vom|mit|ein|eine[nrs]?|etwas|was|minutes?|mins?|minuten|jahren?)$/;

/**
 * Reads a wish such as "funny 90s", "kurzer horror" or "anime unwatched". Only when every word
 * is understood; anything else is a normal search for a name.
 */
export function wish(text: string, titles: Title[], finished: Set<string>) {
  const words = text
    .toLocaleLowerCase()
    .replace(/science fiction/g, "scifi")
    .split(/[\s,]+/)
    .filter(Boolean);
  const tests: Test[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const limit = /^(under|unter|below)$/.test(word) && Number(words[i + 1]);
    const decade = /^(?:19|20)?(\d)0(?:'?s|er|ern)$/.exec(word);
    if (limit) {
      tests.push((t) => (minutes(t) ?? 999) < limit);
      i++;
    } else if (decade) {
      const digit = Number(decade[1]);
      const from = (digit < 4 ? 2000 : 1900) + digit * 10;
      tests.push((t) =>
        Boolean(t.year && t.year >= from && t.year < from + 10),
      );
    } else if (/^(unwatched|unseen|ungesehen\w*)$/.test(word)) {
      tests.push((t) => !finished.has(t.id));
    } else {
      const known = WORDS.find(([pattern]) => pattern.test(word));
      if (known) tests.push(known[1]);
      else if (!FILLERS.test(word)) return [];
    }
  }
  if (!tests.length) return [];
  return titles
    .filter((t) => tests.every((test) => test(t)))
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
    .slice(0, 12);
}
