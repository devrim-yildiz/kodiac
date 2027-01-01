# Changelog

## Unreleased: Autopilot (AETHER)

Working-tree changes, not a tagged release. Design, measurements and limits are in
[docs/AETHER.md](docs/AETHER.md).

- Classify subtitle tracks (full, signs and songs, forced, SDH, commentary) from
  flags, titles and cue statistics; choose audio and subtitles on the server from
  per-profile rules; remember manual choices per series.
- Add migration 0010 (additive): track roles, playback rules, artwork palettes,
  container status.
- Switch audio tracks and night mode without reloading the video, with a fallback
  to the previous reload; night mode never re-encodes video.
- Render ASS/SSA subtitles with embedded fonts over Direct Play (JASSUB).
- Show ThumbHash and palette placeholders for artwork, tint detail pages from the
  artwork with 7:1 contrast, preload on hover intent.
- Report MP4 files with a trailing `moov` and Matroska files without cues to
  administrators. Media files are never rewritten.
- Run the remux seek-origin probe concurrently with FFmpeg start-up.

## v1.1.0

First public Kodiac source release. The preceding source-import history was
reconstructed; see [release provenance](docs/RELEASE.md).

- Package the Rust HTTP server and embedded React 19 catalog as `kodiac`.
- Support original-file ranges, bounded MP4 remux/conversion and fixed-rendition HLS.
- Preserve source identities in a relational movie/show/season/episode catalog.
- Provide account-owned profiles, resume history and optional TMDB enrichment.
- Expose a documented Jellyfin discovery, navigation and PlaybackInfo subset.
- Include persistent browser playback, virtualized catalog rows and runtime settings.
- Publish public Rust API documentation, contributor/security policies and issue forms.
- Distribute the combined work under GPL-3.0-only with inherited notices retained.

Physical client/device validation and reproducible comparative benchmarks remain
outside the release claims. Consult the compatibility guide for supported contracts.
