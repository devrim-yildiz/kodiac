# AETHER: Kodiac Autopilot

Design record for the Autopilot work (codename AETHER). It states what is built,
what is deliberately not built, how each part fails, and the criteria under which
a part is dropped. The invariants of `CLAUDE.md`, `CONTRIBUTING.md` and
`docs/ARCHITECTURE.md` apply unchanged and are not repeated here.

Status lines at the end of this file are updated after every phase.

## 1. Goals

1. **Autopilot.** Kodiac works out what role each subtitle track plays, chooses
   audio and subtitles from the audio language, and remembers a manual choice per
   series and profile.
2. **Smooth player.** Faster start, audio track and night-mode changes without
   reloading the video, a night mode that never re-encodes video, styled `.ass`
   subtitles over Direct Play.
3. **Calm UI.** No grey placeholders, no layout shift, ambient colour from the
   artwork with guaranteed contrast, speculative loading on hover, and a player
   sheet that says what was decided instead of exposing every switch.

## 2. Audit: what existed and what was missing

| Area | Before | Gap |
| --- | --- | --- |
| Preferences (0008) | One JSON row per **account**: audio language, subtitle mode `off/forced/always`, Home rows | Nothing per profile, series or genre; no night mode |
| Track choice | Done in the browser (`store.ts`): first text track when mode is `always`, forced flag when `forced` | The forced flag is the only signal; a signs track without the flag is invisible to the logic |
| Subtitle delivery | Text tracks converted to WebVTT, 8 MiB / 30 s bound | ASS styling and positioning are lost in the conversion |
| Audio switch | Changes the engine mode, which tears down the source and reloads the video | Visible reload |
| Artwork | `<img>` in a fixed aspect-ratio box over a flat grey surface | Grey until decoded; no colour data |
| Container health | Not recorded | `moov` at end and cue-less MKV are invisible to the administrator |
| Access model | Any authenticated account may read every item; profiles belong to one account | There is **no library ACL** in the schema |

The last row matters for the brief's rule that every new route checks access. The
schema has no per-profile or per-account library permission, so "access" in this
work means exactly what the existing routes enforce, applied consistently:
authenticated session, the profile belongs to the session's account (otherwise
404), the item is available (otherwise 404), and the canonical path stays inside
the media root (otherwise 404). Administrator-only data is gated by
`settings::admin` (403). Inventing a library ACL was out of scope and would have
been a schema and product decision of its own.

## 3. Data model (`migrations/0010_aether.sql`, additive only)

0008 stays the account-level store for Home rows and the legacy defaults. Nothing
in it is duplicated: the new rules are per **profile** and per scope.

| Table | Purpose |
| --- | --- |
| `subtitle_track_roles` | One row per media item and subtitle stream index: role, cue count, lines per minute, share of positioned and SDH cues, what decided the role, classifier version, source stamp |
| `playback_rules` | Per profile and scope (`global`, `genre`, `series`): audio language, subtitle behaviour (`auto_smart`, `always_full`, `signs_only`, `off`), subtitle language, night mode, and whether the rule was set explicitly or learned from a manual change |
| `artwork_palettes` | Keyed by artwork file path: ThumbHash, three OKLCH colours (background, accent, text), their sRGB hex forms and measured contrast, source stamp |
| `media_container_status` | Per media item: `ok`, `moov_at_end`, `mkv_no_cues`, `unknown`, with detail and source stamp |
| `subtitle_analysis` | Marks an item as analysed (including items without subtitles) with the stamp it was analysed at |

Background work needs no job table: pending work is "a catalog row without a
matching analysis row", so it resumes by itself after a restart.

All media-keyed tables cascade on item deletion. Nothing in 0001 to 0009 changes.

Not added: a keyframe index (section 6.2) and a cache-remux registry (section 5.3).

## 4. Autopilot

### 4.1 Classifier (`src/aether/subtitles.rs`, `classify.rs`)

Parsers for SRT, WebVTT and ASS/SSA, written against the formats and bounded by
input size. No external service. They produce cues with start, end, text and a
`positioned` flag (`\pos`, `\move`, `\an` other than bottom-centre, a non-bottom
ASS style alignment, WebVTT `line:`/`position:` settings).

Roles: `full`, `signs_songs`, `forced`, `sdh`, `commentary`. The decision order:

1. Track title names commentary: `commentary`.
2. Forced flag or a title naming forced/signs/songs: `forced` or `signs_songs`,
   **unless** the content is as dense as a dialogue track, in which case the label
   is distrusted and the role is `full`.
3. Title names SDH/CC, or at least 8 % of cues (and at least five) are sound
   descriptions such as `[Tür knallt]`, `(seufzt)` or `♪`: `sdh`.
4. Sparse content (at most 2.5 cues per minute) that is either mostly positioned
   or at most a quarter as dense as a sibling track of the same language:
   `signs_songs`.
5. Everything else: `full`.

Conservative by construction: the fall-through is `full`, a track is never hidden,
and the role only influences the *default* choice. Every track stays selectable
and the sheet shows the role next to it. `decided_by` records `metadata`,
`content`, or `default` so a wrong call can be traced.

Analysis runs in the artwork worker role, one track at a time, never in the scan
path. Embedded tracks are extracted with FFmpeg (8 MiB, 120 s); if extraction
fails or times out the role comes from flags and title alone.

### 4.2 Resolver (`src/aether/resolver.rs`)

Rule precedence: `series` > `genre` > `global` > legacy account preference > built-in
`auto_smart`. A stored 0008 preference maps `off` to `off`, `forced` to `signs_only`,
`always` to `always_full`. An account that never saved 0008 preferences gets
`auto_smart`. This keeps a deliberate "off" off.

Audio: the first track in the wanted language, else the container default.

Subtitles in `auto_smart`, with wanted language *W*:

- Audio language equals *W* (dub, or native content): the `signs_songs` or `forced`
  track in *W* if one exists, otherwise none.
- Audio language differs from *W* (original audio): the `full` track in *W*, then
  `sdh` in *W*, otherwise none. `commentary` is never chosen automatically.

Memory: `POST /api/v1/items/{id}/autopilot/choice` records what the viewer changed
by hand. For an episode the server stores a `learned` rule for that series and
profile, derived on the server from the chosen track (language and role), never
from client-supplied labels. The next episode resolves through that rule. Movies
have no series, so a manual choice there is not remembered.

The resolver runs on the server for the native client. Jellyfin clients choose
their own tracks; that contract is unchanged.

### 4.3 Container diagnosis (`src/aether/container.rs`)

Reads box headers of MP4/MOV (is `moov` after `mdat`?) and the EBML head of MKV
(does the SeekHead reference Cues, or do Cues appear before the first Cluster?).
A few small reads per file, bounded element counts, in the background worker.
Results are shown to administrators as library hints. **Nothing is written to the
media directory.**

## 5. Failure modes

| Case | Behaviour |
| --- | --- |
| Subtitle extraction fails, times out or exceeds 8 MiB | Role from flags and title; `decided_by=metadata`; retried only when the file stamp changes |
| Unparseable subtitle text | Zero cues, role `full` unless metadata says otherwise |
| No rule, no preference | `auto_smart` with the server default language |
| Profile not owned by the session | 404 on every AETHER route |
| Item missing/unavailable, path outside media root | 404 |
| Prewarm over budget | 429 with `retry-after`; nothing is opened |
| Audio stream: no permit | 503, client falls back to reload |
| Audio stream: client disconnects | Supervisor kills and reaps FFmpeg, then releases the permit (same supervisor as remux) |
| Aux audio drifts or stalls repeatedly | Client drops the second element and reloads at the same position through the previous path |
| Artwork cannot be decoded (for example SVG without librsvg) | No palette row content; the UI uses the neutral surface colour |
| Font extraction fails or exceeds limits | ASS renders with the bundled fallback font |
| ASS renderer fails to initialise | The WebVTT track is used as before |

### 5.3 Cache remux: not built

The brief makes the optimised cache copy optional and off by default. It is
**not built** in this pass. It needs a free-space check, a verified stream-hash
comparison, I/O priority control and a second path through Direct Play that must
never serve a stale copy; that is a feature of its own and would have taken the
time from the parts that are mandatory. The diagnosis ships, so the administrator
can see which files would benefit, and the table design leaves room for it.

## 6. Player

### 6.1 Prewarm

`POST /api/v1/items/{id}/prewarm` opens the file, reads the first and last 256 KiB
(where `moov`, the EBML head and MKV cues live) and keeps the handle in an
eight-entry LRU. Per-account budget: 12 requests per 10 s. The response carries
the Autopilot decision so the client has it before Play is pressed.

Honest expectation: on a warm SSD the file part is close to free. Its purpose is a
spun-down or cold disk, which cannot be measured here. The measurable gain comes
from the client holding the item, PlaybackInfo and Autopilot responses before the
click.

### 6.2 Keyframe index: not built, replaced

Baseline measurement on this machine (`docs/aether-measurements/baseline-browser.json`):
remux first byte 52 ms at position 0 and 96 ms at position 45 s. The difference,
about 40 ms, is the `ffprobe` call that finds the keyframe origin before FFmpeg
starts. That is the entire cost a keyframe index could remove on the remux path.
HLS segments are transcoded from an accurate seek and gain nothing.

Building the index means demuxing every packet of every file once, which is a
full read of the library, and storing and invalidating a blob per file. For at
most ~40 ms per unbuffered remux seek that is the wrong trade.

**Replacement:** the origin probe now runs concurrently with FFmpeg start-up
instead of before it. That removes most of the same latency with no index, no
storage and no background I/O. Result in section 9.

### 6.3 Night mode

Video stays `-c:v copy`. Audio runs through a filter chain (centre-weighted
downmix for surround, compressor, limiter) and is encoded to AAC. Filter syntax
and values are verified against the FFmpeg builds available during this work
(6.1.1 and 4.4.2) and justified by `ebur128` measurements on synthetic 5.1; see
`docs/aether-measurements/night-mode.md`.

### 6.4 Seamless audio and mode switch

The video element keeps playing; its own audio is faded to volume 0 (not
`muted`: toggling `muted` made Chromium rebuild its audio clock and stutter the
picture). The new audio arrives as a separate audio-only fragmented MP4 from
`GET /api/v1/items/{id}/audio` starting at the current position and plays in a
second media element through MediaSource. The video is the clock: every 250 ms
the client measures drift, leaves up to 40 ms alone, corrects up to 350 ms by
playback rate (at most ±8 %) and anything larger by seeking the audio. A seek
lands late by the element's start-up latency, so the seek target is moved ahead
by a lead that is re-estimated after every jump. Pause, play, seek, rate and
buffering follow the video. The swap is a 240 ms crossfade.

If the second element cannot start within 6 s, needs more than five hard
resynchronisations in 30 s, or MediaSource for `audio/mp4` is unavailable, the
client falls back to the previous behaviour (the video stream is reloaded at the
same position with the wanted audio, night mode included) and says so under
Advanced in the sheet. The first non-default audio choice when a title opens
still uses that reload path; seamless switching applies to changes made while
watching and to night mode.

### 6.5 ASS without transcoding

`GET /api/v1/items/{id}/subtitles/{index}/ass` returns the original ASS text
(bounded as the WebVTT route). `GET /api/v1/items/{id}/fonts` lists embedded
font attachments and `/fonts/{n}` serves them from a bounded cache under the
metadata directory (16 MiB per font, 64 MiB and 64 fonts per item, 512 MiB
total with oldest-first eviction). The client renders with JASSUB (libass in
WebAssembly) on a canvas over the Direct Play video.

## 7. UI

- **Artwork pipeline.** Background worker; FFmpeg decodes to a tiny RGB frame
  (no new image dependency). ThumbHash is chosen over BlurHash: it carries the
  aspect ratio, keeps more detail at the same size (about 25 bytes), and the
  encoder and decoder are small enough to own in-tree. Three OKLCH colours are
  derived and clamped until text-on-background and accent-on-background both
  reach 7:1 (WCAG relative luminance). Palettes ride along in list and detail
  responses.
- **`OpticalArtwork`.** Fixed aspect ratio, ThumbHash drawn to a canvas (no
  `data:` image, so the CSP is unchanged), image fades in on decode.
- **`useAetherPrefetch`.** 80 ms hover/focus intent, abort on leave,
  de-duplication, at most three requests in flight, disabled under
  `prefers-reduced-data`; fades respect reduced motion.
- **Player sheet.** One floating sheet with status lines (`Auto · Signs & Songs`,
  `Original audio · Remembered for this series`, `Studio Original` / `Night mode`).
  Delivery mode moves under Advanced.
- **Detail mood.** Detail surfaces take the computed ambient colour at low
  strength behind the existing shade; text colours come from the clamped pair.

The interface language stays English, as recorded in `PRODUCT.md`.

## 8. Explicitly not built

- Cache remux (5.3) and keyframe index (6.2).
- A library ACL (section 2).
- Adaptive bitrate: unchanged. (PGS rendering and HDR tone mapping exist outside Autopilot.)
- Autopilot for Jellyfin clients.
- Machine-learning or network-based language or role detection.
- Per-genre rule editor UI. The rule scope exists in the API and resolver
  (`anime` and TMDB genre ids); the settings UI exposes the global rule and lists
  and clears remembered series.

## 9. Targets, results and stop criteria

Targets were set after the baseline. "This machine" is a 2-core Linux cloud
container with FFmpeg 6.1.1 and headless Chromium over loopback. It is neither
the Mac nor the Raspberry Pi. Browser figures are medians of seven runs from
`web/tests/measure/aether-measure.mjs`; before and after ran back to back on the
same fixture (`docs/aether-measurements/*.json`). Run-to-run noise on this
machine is roughly ±30 ms, so differences below that mean "no measurable change".

| Part | Before | Target | After | Verdict |
| --- | --- | --- | --- | --- |
| Track roles and the three scenarios on the synthetic MKV | not available | all correct | all correct (Rust and browser tests) | met |
| First frame, loopback | 90 ms | no regression | 75 ms | no measurable change |
| First frame, 150 ms API round trip, pointer rested on Play | 239 ms | at most 200 ms | 84 ms | met; see caveat |
| Seek, direct play | 134 ms | unchanged path | 119 ms | no measurable change |
| Seek, remux | 183 ms | lower | 155 ms | small gain, within noise |
| Remux first byte at 45 s | 113 ms | at most 70 ms | 95 ms | **not met**; gain about 18 ms |
| Cost of the seek-origin probe (first byte at 45 s minus at 0 s) | 53 ms | near 0 | 30 ms | partly |
| Layout shift home / library / movie detail | 0 / 0 / 0 | 0 | 0 / 0 / 0 | already fine before |
| Layout shift series detail (throttled, after the click) | 0.0119 | 0 | 0 | met |
| Cold scan of 60 files incl. start-up / warm rescan | 2.99 s / 0.10 s | no regression | 2.92 s / 0.08 s | no change; analysis is not in the scan path |
| Night mode LRA / dialogue segment | 16.6 LU / -30.1 LUFS | lower / louder | 6.4 LU / -23.1 LUFS | met; video stream hash identical |
| Night mode speed | n/a | measured | about 46 times real time | measured here only |
| Seamless switch | reload | no reload, drift within 80 ms | no reload; settles within ±80 ms; up to 0.4 s transient after a seek or stall | met in headless Chromium |
| ASS rendering | WebVTT only | styled render with embedded font | renders; 12.7 % of the sign region changes with the overlay | met |
| Palette contrast | n/a | every pair at least 7:1 | at least 7:1 for 227 synthetic images and four real JPEGs | met |
| Embedded binary size | 12.4 MB | n/a | 17.7 MB | cost of bundling the ASS renderer |

Caveats that matter for reading the table:

- The first-frame gain depends on the pointer resting on the Play control (the
  script waits 450 ms, as a person does). A click without hover gains nothing.
  The emulated latency delays API requests; it did not visibly delay the media
  request itself, so the absolute numbers are optimistic for a slow link.
- The prewarm file read could not be shown to matter here: the fixture file is
  small and always in the page cache. Its purpose is a cold or sleeping disk.
- Layout shift was already zero on three of four pages. The visible change of
  `OpticalArtwork` is what is shown while loading, not a better score.
- The concurrent probe missed its target. Most of the remaining difference is
  FFmpeg's own seek, which no index on our side removes.

Stop criteria that were applied: keyframe index (6.2) and cache remux (5.3) were
dropped. No other part was dropped.

## 10. Phase status

**Phase 1, audit and migration: done.** `0010_aether.sql` is additive; 0001 to
0009 are byte-identical (`git diff`). Migration test passes.

**Phase 2, Autopilot backend: done.** 44 unit tests (19 of them AETHER), 6 AETHER
integration tests and the migration test pass without FFmpeg; 5 FFmpeg-backed
tests pass (`--ignored`), including all roles and the three scenarios on a real
Matroska file, `moov`-at-end and cue-less detection, and palettes from JPEGs.

**Phase 3, player: done, with two substitutions.** Prewarm, audio-only stream,
night mode, seamless switch with fallback, ASS with embedded fonts. Keyframe
index replaced by the concurrent probe. Permit release on disconnect, on
exhaustion and on shutdown is tested.

**Phase 4, UI: done.** `OpticalArtwork` replaces every artwork use,
`useAetherPrefetch`, player sheet, Autopilot settings, library hints, ambient
detail surfaces. 34 of 34 Playwright scenarios pass (9 new, 4 existing ones
updated for the new sheet, the server-side preference and the extra fixture
series).

**Known pre-existing issue found on the way, not changed:** remuxing a file with
AC-3 audio to fragmented MP4 fails in FFmpeg ("Cannot write moov atom before AC3
packets") although the server treats AC-3 as copy-compatible. Night mode avoids
it because it encodes AAC.

## 11. Not verified

Safari and iOS (ManagedMediaSource path of the second audio element, JASSUB,
`color-mix`), Firefox, Infuse and Swiftfin, GPU encoders, HDR displays, the
Raspberry Pi, real media and real artwork, a sleeping or slow disk, long
sessions (drift over hours), and how any of it looks and sounds to a person.
The classifier thresholds were tuned on synthetic tracks only.
