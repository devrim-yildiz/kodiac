import { genreNames } from "./rows";
import type { Title } from "./types";

type Test = (item: Title) => boolean;
const genre =
  (pattern: RegExp): Test =>
  (item) =>
    genreNames(item).some((name) => pattern.test(name));
const without =
  (yes: RegExp, no: RegExp): Test =>
  (item) =>
    genre(yes)(item) && !genre(no)(item);
const about =
  (pattern: RegExp): Test =>
  (item) =>
    pattern.test(`${item.title} ${item.overview || ""}`);
const either =
  (...tests: Test[]): Test =>
  (item) =>
    tests.some((test) => test(item));
const minutes = (item: Title) =>
  item.kind === "movie" && item.runtime_seconds
    ? item.runtime_seconds / 60
    : null;
const GRIM = /horror|thriller|crime|war/i;
/**
 * Beginnings of words people use, in English and German, and what they mean for a title.
 * Umlauts are spelled out before the comparison: "spaß" is "spass", "märchen" is "maerchen".
 */
const WORDS: [RegExp, Test][] = [
  [
    /^(horror|scar[ye]|creep|spook|grusel|gruslig|angst|schock|zombie|geist(er|$)|ghost|daemon|demon|halloween|blutig|bloody|unheimlich)/,
    genre(/horror/i),
  ],
  [
    /^(action|explosi|krach|kampf|kaempf|fight|pruegel|ballern|stunt|adrenalin|knallig)/,
    genre(/action/i),
  ],
  [
    /^(comed|fun$|funny|hilarious|laugh|humou?r|joke|silly|lustig|witzig|komoedi|komisch|lach|spass|spassig|amuesant|albern|unterhalt|party)/,
    genre(/comedy/i),
  ],
  [
    /^(feel-?good|cozy|cosy|cheer|happy|froehlich|gemuetlich|wohlfuehl|gute-laune|laune|leicht|light|relax|entspann|chill)/,
    without(/comedy|family|romance|animation|music/i, GRIM),
  ],
  [
    /^(drama|dramen|sad$|sadness|cry|weinen|heul|traurig|emotional|beruehr|touching|moving|tief|deep|ernst|serious)/,
    genre(/drama/i),
  ],
  [
    /^(thrill|suspens|spannend|spannung|tense|intense|nervenkitzel|packend|gripping|psycho)/,
    genre(/thriller|mystery/i),
  ],
  [
    /^(romanc|romanti|love|lieb|date$|datenight|herz|kiss|kuss|paar|couple|valentin)/,
    genre(/romance/i),
  ],
  [
    /^(animat|animier|cartoon|zeichentrick|trickfilm|pixar|disney)/,
    genre(/animation/i),
  ],
  [
    /^(famil|kid|child|kinder|kind$|klein|jugend|eltern|parents|oma|opa)/,
    without(/family|kids|animation|adventure/i, GRIM),
  ],
  [
    /^(fantas|magi|zauber|maerchen|fairy|drache|dragon|hexe|witch|wizard)/,
    genre(/fantasy/i),
  ],
  [
    /^(sci-?fi|science-?fiction|space|weltraum|weltall|alien|future|futur|zukunft|robot|robo|raumschiff|universum|zeitreise)/,
    genre(/sci/i),
  ],
  [
    /^(crime|krimi|detective|detektiv|polizei|police|gangster|mafia|heist|verbrech|moerder|murder|mord|kommissar)/,
    genre(/crime/i),
  ],
  [
    /^(myster|raetsel|geheimnis|puzzle|verwirr|mindfuck|twist)/,
    genre(/mystery/i),
  ],
  [
    /^(adventur|abenteuer|reise|journey|quest|schatz|treasure|pirat)/,
    genre(/adventure/i),
  ],
  [/^(war|wars|krieg|soldat|soldier|army|armee|militaer)/, genre(/war/i)],
  [/^(western|cowboy)/, genre(/western/i)],
  [/^(documentar|docu|doku|true$|wahr|real$)/, genre(/documentary/i)],
  [/^(histor|geschicht|mittelalter|medieval|antik)/, genre(/history|war/i)],
  [
    /^(music|musik|song|sing|tanz|dance|band$|konzert|concert)/,
    genre(/music/i),
  ],
  [
    /^(superhero|superheld|held|hero|marvel|avenger|dc$|comic)/,
    about(
      /marvel|avenger|superhero|superheld|spider-?man|batman|superman|iron man|captain|x-men|venom|thor\b|hulk/i,
    ),
  ],
  [
    /^(christmas|xmas|weihnacht|advent)/,
    about(/christmas|weihnacht|santa|grinch|polar express|home alone|kevin/i),
  ],
  [
    /^(sport|race|racing|rennen|auto|cars?$|formel|football|fussball|boxen|boxing)/,
    about(
      /\bsport|racing|racer|formula|football|soccer|fußball|boxer|boxing|rennfahr|\bf1\b|street rac/i,
    ),
  ],
  [
    /^(easy|nebenbei|background|kurzweil|snack)/,
    either(
      (t) => t.kind === "show" && genre(/comedy|animation/i)(t),
      (t) => (minutes(t) ?? 999) < 105 && genre(/comedy|family|animation/i)(t),
    ),
  ],
  [/^(movie|film)/, (t) => t.kind === "movie"],
  [/^(serie|series|show|binge|staffel|season)/, (t) => t.kind === "show"],
  [/^(anime|manga|japan)/, (t) => Boolean(t.is_anime)],
  [/^(short|kurz|quick|schnell)/, (t) => (minutes(t) ?? 999) < 100],
  [/^(long|lang(e|$)|epic|episch)/, (t) => (minutes(t) ?? 0) > 140],
  [
    /^(good|best|great|top$|gut|super$|toll|geil|genial|perfekt|perfect|masterpiece|meisterwerk|krass|nice|amazing)/,
    (t) => (t.rating ?? 0) >= 7.5,
  ],
  [/^(old|alt|classic|klassik|retro|vintage)/, (t) => (t.year ?? 9999) < 2000],
  [
    /^(new|neu|recent|aktuell|modern|latest)/,
    (t) => (t.year ?? 0) >= new Date().getFullYear() - 3,
  ],
  [/^(4k|uhd)$/, (t) => Boolean(t.quality?.includes("4K UHD"))],
  [
    /^(hdr|dolby)/,
    (t) => Boolean(t.quality?.some((q) => /HDR|VISION/.test(q))),
  ],
];
const FILLERS =
  /^(a|an|the|and|or|from|of|in|on|at|as|to|is|it|with|without|some|something|anything|any|for|my|me|i|we|us|our|want|wanna|watch|see|show|give|please|very|really|bit|little|tonight|today|evening|night|like|und|oder|aus|den|der|die|das|dem|des|von|vom|mit|im|am|an|zu|zum|zur|fuer|als|ist|ein|eine[nrms]?|etwas|irgendwas|irgendein\w*|was|ich|wir|uns|mir|mich|mein\w*|will|wollen|moechte\w*|mag|schau\w*|anschau\w*|gucken|sehen|zeig\w*|gib|bitte|sehr|richtig|ganz|bisschen|mal|heute|abend\w*|nacht|wochenende|weekend|minutes?|mins?|minuten|jahre?n?|years?|genre|art|bei|so|wo|man|kann|zusammen|together|ganze[nr]?|whole|all|alle|freunde\w*|friends|mama|papa|mom|dad)$/;
const plain = (text: string) =>
  text
    .toLocaleLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/science fiction/g, "scifi")
    .replace(/feel good/g, "feelgood")
    .replace(/gute laune/g, "froehlich")
    .replace(/date night/g, "datenight");
/** Films, series and anime in turn, so no kind fills the answer by itself. */
function mixed(items: Title[]) {
  const piles = new Map<string, Title[]>();
  for (const t of items) {
    const pile = t.is_anime ? "anime" : t.kind;
    piles.set(pile, [...(piles.get(pile) || []), t]);
  }
  const lists = [...piles.values()].sort(
    (a, b) => (b[0].rating ?? 0) - (a[0].rating ?? 0),
  );
  const out: Title[] = [];
  for (let n = 0; out.length < items.length; n++)
    for (const list of lists) if (list[n]) out.push(list[n]);
  return out;
}

/**
 * Reads a wish such as "funny 90s", "kurzer horror" or "Spaß für die Familie". Only when every
 * word is understood; anything else is a normal search for a name.
 */
export function wish(text: string, titles: Title[], finished: Set<string>) {
  const words = plain(text)
    .split(/[\s,.!?]+/)
    .filter(Boolean);
  const tests: Test[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const limit =
      /^(under|unter|below|max|maximal|hoechstens)$/.test(word) &&
      Number(words[i + 1]);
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
    } else if (/^(unwatched|unseen|ungesehen|unbekannt)/.test(word)) {
      tests.push((t) => !finished.has(t.id));
    } else if (!FILLERS.test(word)) {
      const known = WORDS.find(([pattern]) => pattern.test(word));
      if (!known) return [];
      tests.push(known[1]);
    }
  }
  if (!tests.length) return [];
  // A good film nobody has seen yet beats a slightly better one everybody knows.
  const worth = (t: Title) =>
    (t.rating ?? 5) - (finished.has(t.id) ? 2 : 0) + (t.poster_url ? 0 : -3);
  return mixed(
    titles
      .filter((t) => tests.every((test) => test(t)))
      .sort((a, b) => worth(b) - worth(a)),
  ).slice(0, 18);
}
