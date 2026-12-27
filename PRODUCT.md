# Kodiac

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People watching their own media on desktop and mobile browsers. Administrators also configure and maintain the server here. TV clients will be separate native apps; a native mobile client may follow later.

## Product Purpose

Make a personal movie and series library easy to browse, search and watch, with dependable playback and understandable administration.

## Capabilities and Constraints

Preserve existing media, profiles, progress, playback recovery and Jellyfin compatibility. Keep the initial administrator bootstrap on first deployment; administrators can create administrator and regular accounts. Regular accounts receive personal settings, never server controls or server data. Enforce permissions on the server.

Provide searchable, filterable and sortable libraries, collections, Continue Watching and a configurable home with deliberate ordering, followed by at most four shelves derived from the catalog (series, anime, genres, short films, decades). Home opens with a few daily suggestions that are not in progress. Details list similar titles, and Home recommends unwatched titles from the profile's recent viewing; both use only the library's own metadata, on the server. Accounts with several profiles are asked who is watching once per browser tab. Recently Added is optional and never a navigation destination. Missing collection identification must be investigated rather than hidden by design.

Player controls hide during viewing, remain accessible by touch and keyboard, use accurately centered transport controls, and expose audio, subtitles, quality and sound through one sheet that states what is active. Administrators set the encoder, maximum resolution, bitrates and speed for conversions; a viewer can choose a lower quality for the current title but never exceed the server limit.

Autopilot chooses tracks so the viewer does not have to. Subtitle tracks are classified as full, signs and songs, forced, SDH or commentary from their flags, titles and content; the classification only steers the default and never hides a track. With the default behaviour, audio in the viewer's language gets signs and songs only, audio in another language gets full subtitles in the viewer's language. A manual audio or subtitle change during a series is remembered for that series and profile and applies to its following episodes; movies are not remembered. Rules exist per profile at global, genre and series scope and are resolved on the server. The settings page exposes the global behaviour and the list of remembered series; genre rules are available through the API only. Jellyfin clients keep choosing their own tracks.

Audio tracks and night mode change without reloading the picture where the browser supports it (verified in Chromium only) and fall back to reloading at the same position otherwise. Night mode lifts dialogue and reduces loudness range; it processes audio only. ASS and SSA subtitles render with their styling and embedded fonts over Direct Play; other text tracks remain WebVTT; Blu-ray picture subtitles (PGS) are drawn by the player from short passages of the untouched track; DVD bitmap subtitles are not rendered.

With TMDB configured, the server fetches title lettering, portraits of the cast and the next air date of running series once nothing more important waits. Two or more browsers can watch the same title together through a link: play, pause and position follow each other, and six reactions are shared. Each account changes its password and signs out other devices itself; profiles can carry a picture from the library. The database is copied daily beside itself, and administrators can copy it at any time.

Inside a film the viewer can search the dialogue ("Find a line") and jump to the scene, load an own SRT or VTT file for this browser only, and fill the screen by pinching or pressing Z. A TV signs in with a six-digit code confirmed on a phone. A film series has its own page with the parts in order, progress and the parts the library does not have; a season names its missing episodes. A title Kodiac did not recognize, or recognized wrongly, is put right by an administrator with "Wrong film?" on its page; Settings, Metadata lists all unrecognized titles. The choice outranks file names and NFO files and survives scans. Series are rated by the average of their episodes. Settings, Libraries names files that are empty and cannot be played. "Surprise me" spins through unseen titles and stops on one.

Artwork shows a placeholder derived from the image itself until it has loaded, detail pages take a restrained ambient colour from their artwork with text contrast of at least 7:1, and resting the pointer or keyboard focus on a title starts loading what opening it needs.

Administrators see which files start or seek slower than necessary (MP4 with the index at the end, Matroska without cues). Kodiac reports this and never rewrites media files; there is no optimised cache copy.

## Brand Commitments

Premium streaming services (Netflix, Disney+, Apple TV) are the visual reference for a private home cinema, without copying their branding; a modern Jellyfin is the functional reference. Remove promotional filler, decorative bottom text and vague labels. The user approved building directly in the frontend after agreeing the layout. Existing English interface language is retained pending a different language request.

## Product Principles

- Media leads; controls explain themselves.
- Stable organization beats random shelves.
- Separate watching preferences from server administration.
- Build useful complete workflows, without a plugin framework or speculative features.

## Evidence on Hand

Existing React/TypeScript frontend, Rust API, synthetic browser fixtures and HTTP tests. No production deployment or private catalog data is part of this rework.

> Capabilities extended on 2026-11-10 for the Autopilot (AETHER) work; they describe the working tree, verified with synthetic media in headless Chromium only. See docs/AETHER.md for what was not verified.
>
> Recorded by Codex on 2026-10-27 from Devrim's confirmed rework brief; language retention is an explicit implementation assumption.
