# Architecture

## Process model

One executable hosts Axum 0.8 on Tokio. Shared `AppState` contains the SQLx pool,
persistent server ID, runtime configuration, search snapshot, concurrency budgets
and cancellation token. The native `/api/v1` and Jellyfin route groups share
account/session validation. Public routes are health, server identity, login and
embedded web assets. The SPA is built ahead of Rust compilation and embedded
with `rust-embed`; FFmpeg/ffprobe run as supervised child processes.

Startup validates the canonical media root, opens/migrates SQLite, bootstraps an
administrator when necessary, and starts scanner, TMDB, frame-artwork and search
workers. SIGINT/SIGTERM cancels work, drains HTTP serving, joins workers and
closes the pool. This is a single-process household server, not a distributed
scheduler. There is no external job broker.

## Media delivery and FIFO buffers

Direct responses use asynchronous file reads and a `ReaderStream`, supporting
HEAD, ETag/Last-Modified, conditional requests and one inclusive byte range.
Malformed or multipart ranges are ignored; valid unsatisfiable ranges return 416.
Canonical paths must stay inside the configured media root. Artwork may also
reside under the canonical metadata cache root.

The stream pipeline is implemented by `streaming::stream` and functions in
`streaming::transcode`, rather than types named StreamPipeline or Transcoder.
Remux uses FFmpeg `-c copy`; conversion selects a hardware encoder or libx264 and
AAC. Stdin is disabled; stdout is an OS FIFO pipe. A four-entry Tokio channel
bridges 64 KiB reads to the HTTP body. This bounds queued output and applies
backpressure without temporary media files. Byte buffers are copied at the bridge,
so packet-copy remuxing should not be described as end-to-end zero-copy.

An owned semaphore permit is acquired atomically without waiting. Exhaustion
returns 429. Both remux and conversion consume permits. The supervisor owns the
permit until child termination and reaping, including disconnect and cancellation.
Startup waits at most 12 seconds and holds no more than 8 MiB until real media
arrives. Steady-state reads and blocked sends have 30-second timeouts; the overall
runtime has a configurable cap. An encoder listed by FFmpeg is only a candidate.
Failure before media output tries another backend; failure after the response
starts terminates that response.

Fragmented MP4 uses `frag_keyframe+empty_moov+default_base_moof`. FFmpeg writes each
track's timescale; AAC uses audio sampling timing, not a forced video clock. The
server does not patch `mdhd` boxes. A copy seek can start before the requested
position at a keyframe; ffprobe determines the decode origin, returned as
`x-media-start-seconds`. The browser maps it with a SourceBuffer timestamp offset.
Safari playback needs real-device validation beyond these timing rules.

HLS is stateless VOD with independently encoded six-second MPEG-TS segments and
discontinuity markers. It has no adaptive ladder, shared on-disk segment cache or
cross-request encoder session. Subtitle extraction has its own two-process budget;
supported text codecs become bounded WebVTT. Blu-ray (PGS) tracks are served
unchanged in three-minute passages and drawn by the web player; nothing is burned in.

## SQLite pool and relational catalog

SQLx opens up to eight pooled SQLite connections with WAL, NORMAL synchronization,
foreign keys, a five-second busy timeout and five-second acquisition timeout.
Explicit mmap pragmas are not configured. WAL permits concurrent readers and one
writer; writes still serialize. Embedded migrations run before HTTP startup.
Fresh Unix database files are created with mode 0600; existing modes are preserved.

| Table | Responsibility |
| --- | --- |
| `media_items` | Lossless source inventory, stable file IDs, probe JSON and availability |
| `shows` | Library-scoped series identities and presentation metadata |
| `seasons` | Ordered show children; 0 is specials, -1 represents unknown |
| `episodes` | Source-backed episode records referencing seasons |
| `movies` | Source-backed movie presentation records |
| `profiles` | Account-owned named profiles with one default per account |
| `playback_history` | Profile/media resume ticks and completion state |
| `user_preferences` | Account-private playback defaults and ordered Home rows |
| `playback_sessions` | Legacy account-scoped progress adapter |
| `collections` and join tables | Movie/show groupings |
| `tmdb_jobs`, `frame_jobs` | Durable metadata and fallback-artwork jobs |
| `subtitle_track_roles`, `subtitle_analysis` | Classified role and cue statistics per subtitle stream |
| `wishes` | Titles from TMDB that accounts asked for; shared by the server |
| `playback_rules` | Per-profile audio, subtitle and night-mode rules at global, genre and series scope |
| `artwork_palettes` | ThumbHash and contrast-checked palette per artwork file |
| `media_container_status` | Read-only container diagnosis per source file |

Triggers synchronize source records into relational rows and map legacy playback
to default profiles. Migrations preserve source IDs; multiple files for an episode
remain distinct. Title/order/availability and resume indices support common read
paths. A stopped-service copy or SQLite backup is required for consistent backups;
WAL is not a backup mechanism. Restore the corresponding schema snapshot on rollback.

## Discovery and metadata

A single scanner walks directories asynchronously, skips symlinks and trailer
sidecars, and filters recognized extensions. Traversal is sequential, without
parallel directory walking or gitignore-style rules. Unchanged size, nanosecond
mtime and probe version reuse bounded ffprobe results. Sidecars are rediscovered
on every scan. Filename regexes extract release title/year/SxxExx hints; local NFO
XML wins over hints. NFO reads are capped at 2 MiB and reject DTD/entity declarations.
Only a complete scan hides missing files; failures retain prior availability.

One asynchronous TMDB worker consumes SQLite jobs. API and image requests share
a four-token bucket replenished at four requests per second; HTTP 429 applies
Retry-After to the shared budget. Durable retries and revision checks avoid losing
pending work or applying stale enrichment. Local metadata/artwork remains preferred.
A title is only assigned when one of its names matches the file: the search answer
itself, then alternative and translated titles of the first three results. If a movie's
folder does not match, its file name is tried; if a series does not match, its folder.
Series parts whose files carry different names but resolve to the same TMDB series are
joined unless both hold the same episode; `series_aliases` keeps that across rescans. `PUT
/api/v1/match/{id}` lets an administrator name the TMDB entry; for movies the choice is kept
in `chosen_titles` and outranks file names and NFO titles.
A separate FFmpeg worker generates missing artwork. Neither worker requires a key
for basic local library operation.

Cards ask for `size=small` (440 px) and full-width pictures on phones for `size=medium`
(1280 px). FFmpeg makes these copies in the background, two at a time, in `small/` of the metadata
directory; until a copy exists the original is served.

## Browser catalog and persistent playback

React 19, Zustand, Radix UI and Tailwind form the SPA. TanStack Virtual renders
visible catalog rows with overscan instead of mounting every poster. Data paging
and DOM virtualization are separate concerns. Show/season pages use relational API
IDs; source media IDs still drive playback. Fuzzy search reads a shared immutable
snapshot rebuilt outside its write lock every 25 seconds.

The video element and playback engine live above navigable catalog views. Docking
into the mini-player changes presentation while retaining the active decoder.
Direct play uses the media element; remux/conversion uses MediaSource or
ManagedMediaSource when supported. Stream reads are backpressured, buffered history
is pruned, unbuffered seeks restart the source, and progress writes serialize.
Switching profile/source intentionally starts a new playback session.

Home is separate from the complete, virtualized Movies and Series catalogs.
Library search and genre filtering operate on the paginated catalog; title,
release-year and rating sorting have deterministic title/ID tie breakers.
The selected sort is stored per account in this browser. Home rows and preferred
audio/subtitle defaults persist on the server per account through
`GET/PUT /api/v1/preferences`; `/api/v1/playback-defaults` uses those preferences.
Existing server playback defaults seed accounts without saved preferences.

Settings separate personal preferences from server administration. The first
administrator still comes from `ADMIN_PASSWORD_FILE`/`ADMIN_PASSWORD` during
bootstrap; there is no public registration route. Administrators can list/create
accounts through `/api/v1/users` and update another account's role through
`PUT /api/v1/users/{id}/role`. Password hashing uses the existing admission budget.
Roles are checked from persisted data on each request. Own-role changes are
rejected, and the atomic role update also preserves the final administrator.
Regular users cannot read server settings, paths, diagnostics or account lists.

Home collection cards show bounded previews with totals. Full membership is
paginated through `GET /api/v1/collections/{id}`; collections larger than twenty
films are therefore reachable. Administrators can add a movie to an existing or
new named collection through `POST /api/v1/movies/{id}/collection`. This augments
automatic/NFO membership and never guesses matches from a filename. Both nested
`<set><name>…</name></set>` and older `<set>…</set>` NFO forms are supported.

Player controls disappear after idle viewing, remain visible while paused,
loading, scrubbing or using menus, and return on pointer/touch/keyboard input.
Audio/subtitles and playback modes use nested views in one popup so touch users
never have to navigate off-screen flyouts. Intro skipping requires real chapter
metadata. Decoder lifetime, seek recovery and serialized progress are unchanged.

## Storage failures and independent workers

Run the production Compose stack with separate `server`, `scanner`, `artwork`, and
`metadata` roles. Keep `/data` (SQLite, WAL, and artwork cache) on reliable local
storage; media mounts remain read-only. A failing media disk can still prevent
playback, but a blocked scanner or FFmpeg worker has its own process, memory/PID
budget, and restart policy. The default `all` role preserves standalone behavior;
use the separate roles when process isolation is required.

Both scan APIs enqueue a durable request in `server` mode. The single scanner
process consumes requests and reports progress through `worker_status`; run only
one scanner per database. Artwork/metadata jobs have a five-minute deadline;
scans allow six hours overall, with 30 seconds per directory operation and
90 seconds per media item. Worker shutdown is
bounded because kernel disk I/O cannot always be cancelled. Search remains with
the server because its snapshot is in memory. Password verification has a
separate two-thread admission budget so media I/O cannot starve logins.

`/api/v1/live` checks the HTTP process without reading storage. `/api/v1/health`
checks SQLite with a two-second deadline. Response initialization has a
15-second deadline (streaming bodies keep their existing lifetime limits).
Logs contain request IDs, path without query strings, status, duration, and
worker/error categories and OS/SQLite codes. Secrets, authorization headers,
and remote error URLs are excluded. Compose rotates logs at 10 MB, three files.
The admin diagnostics show worker states/heartbeat ages; an unavailable artwork
size is reported as null instead of starting unlimited blocked directory walks.

Docker RAM caps require host memory-cgroup support. Hosts without that support
ignore `mem_limit`; process separation alone cannot prevent a host-wide OOM.
PID/thread budgets and job/request deadlines still apply independently.

### Anime classification and numbering

Migration 0007 adds anime classification, source episode ranges/labels and optional
verified TMDB numbering to `media_items`. The first startup reclassifies existing
anime filename hints atomically from SQLite without touching media files. It
retains source IDs, local NFO metadata, playback rows and collection membership;
samples become unavailable without deleting their records. Regular scanning also
uses show/season directories, inherited show NFOs, explicit movie NFOs and artwork.

Absolute source labels remain independent of canonical season numbering. Metadata
uses one unambiguous TMDB Absolute episode group; incomplete or ambiguous mappings
stay unassigned. Fractional/range ordering drives native next-episode discovery.
Both browser discovery and Jellyfin expose the mixed Anime collection; unknown
seasons remain separate from specials.

## Autopilot (AETHER)

`src/aether` and `src/api/v1/aether.rs` add track classification, server-side
track selection, artwork placeholders and container diagnosis; the design record
is [AETHER.md](AETHER.md). In short:

- The artwork worker role also runs `aether::worker::run_once`: it classifies
  subtitle tracks (sidecars are read directly, embedded text tracks are
  extracted in one bounded FFmpeg pass), inspects container structure with a few
  header reads, and decodes artwork with FFmpeg to compute a ThumbHash and
  palette. None of this runs in the scan path and nothing is written to the
  media root. Pending work is derived from missing rows, so it resumes after a
  restart without a job table.
- `GET /api/v1/items/{id}/autopilot` resolves audio and subtitles for a profile
  from `playback_rules` (series, then genre, then global), the 0008 account
  preference and the stored roles. `POST …/autopilot/choice` stores a manual
  change as a learned series rule. Rules are edited through
  `/api/v1/profiles/{id}/playback-rules`.
- `GET /api/v1/items/{id}/audio` supervises an audio-only AAC stream with the
  same supervisor as remux, on its own admission budget (twice the transcode
  limit, between 2 and 16). `night=true` on that route or on the stream route
  inserts the night-mode filter chain; video packets are still copied.
- `POST /api/v1/items/{id}/prewarm` reads the first and last 256 KiB of a file
  into the OS cache, keeps at most eight handles and allows twelve requests per
  account in ten seconds.
- `GET /api/v1/items/{id}/subtitles/{index}/ass` returns an embedded ASS track
  unchanged; `/fonts` and `/fonts/{n}` serve embedded font attachments from a
  bounded cache under the metadata directory.
- Catalog list and detail responses carry `artwork.poster` and
  `artwork.backdrop` (hash and palette) when they have been computed.
- The remux seek-origin probe runs concurrently with FFmpeg start-up.

The schema has no per-library permission. Every route above requires a session,
resolves profiles through the session's account (another account's profile is
404), requires an available item whose canonical path is inside the media root,
and gates library hints behind the administrator flag.
