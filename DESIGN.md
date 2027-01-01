---
name: Kodiac
description: A personal screening library with precise controls.
colors:
  bg: "#08080a"
  surface: "#18181b"
  raised: "#26262a"
  text: "#f5f5f7"
  secondary: "#b1b1b8"
  line: "#ffffff18"
  accent: "#a8caff"
typography:
  headline:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif'
    fontSize: "clamp(32px, 3.4vw, 48px)"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.025em"
  title:
    fontSize: "22px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  body:
    fontSize: "15px"
    lineHeight: 1.6
  label:
    fontSize: "14px"
    fontWeight: 600
rounded:
  field: "9px"
  control: "8px"
  poster: "8px"
  card: "12px"
  dialog: "16px"
spacing:
  tight: "8px"
  compact: "12px"
  regular: "20px"
  roomy: "24px"
components:
  button-primary:
    backgroundColor: "{colors.text}"
    textColor: "#161618"
    rounded: "{rounded.control}"
    padding: "11px 20px"
    typography: "{typography.label}"
  button-secondary:
    backgroundColor: "#ffffff12"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "11px 20px"
    typography: "{typography.label}"
  button-icon:
    rounded: "{rounded.control}"
    width: "44px"
    height: "44px"
  input:
    backgroundColor: "#141416"
    textColor: "{colors.text}"
    rounded: "{rounded.field}"
    padding: "10px 12px"
  navigation:
    textColor: "{colors.secondary}"
    padding: "10px 22px"
    rounded: "{rounded.field}"
  season-chip:
    backgroundColor: "#ffffff08"
    textColor: "{colors.secondary}"
    rounded: "8px"
    padding: "12px 20px"
  poster-card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.poster}"
---

# Design System: Kodiac

## Overview

**Creative North Star: "A personal screening library"**

Premium streaming services are the confirmed visual reference: near-black neutrals, edge-to-edge artwork, long shelves, system sans typography and white primary actions, without their logos or brand colours. Media supplies the imagery; the interface supplies stable organization, clear labels and precise playback controls. Modern Jellyfin utility informs the density and completeness of administration.

Depth comes from tonal surfaces and purposeful overlays. Motion responds to opening details, selecting media and revealing playback controls. Desktop and mobile browsers share the system; native TV clients are separate products.

**Key Characteristics:**
- One wide daily pick on Home, then full-width shelves and searchable poster grids.
- Quiet neutral surfaces with white primary actions.
- Readable utility controls and visible keyboard focus.
- Purposeful motion with reduced-motion support.

## Colors

The frontmatter records the reused CSS custom properties from `web/src/style.css`; these values are normative. Area styles live beside it in `home.css`, `library.css`, `settings.css`, `transcoding.css`, `player.css` and `player-menu.css`.

### Primary
- **Soft white (`text`)** supplies primary actions as well as high-emphasis text.
- **Focus blue (`accent`)** identifies keyboard focus, text carets and native checkbox selection.

### Neutral
- **Cinema black (`bg`)** is the page canvas.
- **Charcoal (`surface`)** supports artwork and dialogs.
- **Raised charcoal (`raised`)** names the raised neutral; dropdowns use its near-opaque equivalent.
- **Muted silver (`secondary`)** carries metadata, descriptions and inactive navigation.
- **Quiet white (`line`)** divides navigation, settings rows and technical details.

**The Focus Color Rule.** Keep blue tied to interaction and focus; primary actions use white.

## Typography

The system sans stack in the frontmatter serves every role, including titles. The headline and title roles distinguish hierarchy through size, weight and tight tracking; labels stay compact and readable.

- Page headings use the headline role; at mobile width they settle at (30px).
- Section headings use the title role, reduced to (19px) on mobile. Settings detail headings use (28px) beside their section icon, (30px) on mobile; its page title uses `clamp(32px, 3.4vw, 46px)`.
- Body copy uses the body role; the root size becomes (14px) on mobile. Descriptive text is usually muted; synopsis copy extends to (70ch), settings introductions to (65ch).
- Poster titles use (14px), weight (550), line-height (1.4), and a two-line clamp; mobile titles use (13px). Supporting metadata uses (12px).
- The Home billboard title uses `clamp(40px, 5.2vw, 84px)`, on mobile `clamp(34px, 10.5vw, 46px)`. Series detail titles use `clamp(36px, 5vw, 76px)`, becoming (36px) on mobile. Movie dialog titles use `clamp(34px, 4vw, 52px)`, becoming (30px).
- Playback times and episode ordinals use tabular numerals.

## Layout

Every page shares the gutter `--page`: at least (48px), growing so content never exceeds (1840px), then (32px) at (1000px) and (20px) at (640px). Desktop navigation is fixed at the top with height (72px); mobile uses a (64px) top bar and a bottom destination bar of (62px) plus the safe-area inset.

The Home billboard is `min(84vh, 56vw)` high, at least (560px), on mobile (78svh); the first shelf overlaps its lower edge. Shelves run off both screen edges while their first card aligns with the gutter. They scroll horizontally with proximity snapping and gaps of (10px), (8px) on mobile, and never show a scrollbar. Posters keep a (2:3) aspect ratio; resume and collection artwork keep (16:9). Shelf posters span `clamp(150px, 12.6vw, 210px)`, (30vw) on mobile. Resume cards span `clamp(260px, 22vw, 380px)`, collection cards `clamp(260px, 25vw, 420px)`, both (68vw) on mobile. Cards align at the top, so a two-line title never moves its artwork.

Movies, Series and Anime open with a feature band: page title, count and one well rated title with Play and More info over its backdrop. Search and sorting follow in one row, then genres as a horizontally scrollable row of chips; this toolbar stays below the navigation while the grid scrolls, on a solid background. The active genre chip is white. The band disappears while a search or genre is active. The virtualized library retains a (22px) grid gap and at least two columns. Its column count follows available container width, with denser sizing below (600px) container width.

Settings cap the page width at (1280px), with a (248px) sticky sidebar, a flexible remaining content track and a (64px) gap. At (1000px) the sidebar becomes (200px) and the gap (40px). At (640px), grouped category rows fill the width; choosing a destination opens its detail view with an explicit Settings back link. The sidebar and duplicate page title are hidden in mobile detail views. Server facts use two columns on desktop and one on mobile. The save footer appears only for unsaved edits and sticks above mobile navigation at (62px) plus the safe-area inset.

Movie details center in a (960px) maximum-width dialog on desktop; mobile uses a full-width bottom sheet capped at (94dvh), with safe-area padding. Similar titles form a grid of six columns, three on mobile. Technical specifications collapse from three columns to one. Player transport leads the control row on desktop and centers over the viewport on mobile.

## Elevation & Depth

Tonal surfaces lead; shadows establish temporary elevation. Menus use `0 12px 40px #0007`, dialogs `0 24px 80px #0008`, toast feedback `0 8px 28px #0006`, and the docked player `0 10px 32px #0006`. Poster hover adds `0 14px 30px #000a` with a small lift; mobile removes that lift and shadow.

The shared glass surface and the mobile destination bar use backdrop blur (24px). Navigation is transparent over artwork; once the page scrolls a blurred haze that fades out downwards comes in over (600ms), never a hard black bar. Video chrome uses black-to-transparent gradients to protect media legibility. Reduced-transparency preferences remove destination-bar and shared glass blur in favor of an opaque surface; increased-contrast preferences strengthen muted text and separators.

## Shapes

Controls, fields, cards and dialogs use the distinct radius roles in the frontmatter. Season selectors use (8px); quality badges use (4px). Avatars are rounded squares (6px), profile tiles use (10px); playback toggles are circular. Artwork is clipped within its rounded frame, without a surrounding decorative card panel. Mobile movie sheets retain rounded top corners and square bottom corners. Settings groups reuse the card radius for neutral row containers with clipped separators.

## Components

### Buttons

Primary and secondary buttons share a minimum height (48px), compact label weight and a (9px) icon gap. Primary hover becomes pure white; secondary and glass button hover strengthens the translucent white fill. Pressing scales these buttons to (0.98). Icon buttons use a (44px) square target and a subtle hover fill. Disabled buttons use opacity (0.42). Keyboard focus uses a blue outline (3px) with offset (4px).

### Chips

Season selectors are horizontally scrollable, muted and translucent at rest. Active selectors strengthen both text and fill. Technical quality badges are small outlined labels, separate from interactive season selectors.

### Cards / Containers

Poster cards pair clipped artwork with a two-line title and muted metadata beneath. Hover or keyboard focus lifts artwork by (4px), scales it to (1.03) over (220ms) and reveals up to two genres on the artwork; press scales it to (0.98). There is no floating preview. Rating stays visible on the artwork, picture and sound quality where the catalog supplies it. The Top rated shelf holds ten titles, each with a large outlined rank behind the poster. Continue Watching uses landscape artwork, a remaining-time label and a white progress line. Collections combine available media artwork. Missing artwork has a neutral text fallback; synthetic review posters and video color bars are test fixtures, never a design asset vocabulary.

### Optical artwork

Every piece of artwork renders through `OpticalArtwork`. Its box takes its size from the surrounding layout (poster (2:3), landscape (16:9), or fill) and never from the image, so loading cannot move anything. Until the image has decoded, the box shows the artwork's own ThumbHash, drawn to a canvas, over the artwork's computed background colour; artwork without computed data shows a neutral dark surface (`#1c1c21`). The image fades in over (320ms) and the hash fades out over (420ms); both are instant under reduced motion. An image already loaded in the session appears without a fade when a virtualized row remounts.

The server derives three OKLCH colours per image: a dark ambient background in the image's dominant hue (lightness at most 0.24, chroma at most 0.06), a light accent from its most chromatic tenth, and a near-white text colour tinted towards the dominant hue. Lightness is adjusted until text on background and accent on background both measure at least 7:1 on the 8-bit sRGB values that are sent. Billboards, feature bands and hero images request the backdrop with `?size=large`, which serves the full-size TMDB copy when one was downloaded and the standard copy otherwise. These colours are data, not design tokens: they never replace the neutral palette or the white primary action.

### Ambient detail surfaces

The series page and the movie dialog mix the artwork's ambient background into their existing dark surfaces with `color-mix(in oklab, …)`: (34%) in the movie dialog and its lower shade, (55%) behind the series hero image, (40%) to (30%) in the hero's left shade and (18%) fading out over (420px) at the top of the episode list. Text keeps the system text colours; the tint only ever darkens toward a colour that was checked against them. Browsers without `color-mix` keep the neutral surface. Home and library pages are not tinted.

### Home billboard and shelves

The billboard moves through a handful of daily suggestions, one every (9s), chosen from titles that are not in progress, with Play, More info and My List. It stops while someone pauses it, points at it, focuses it or asks for reduced motion, and it never repeats Continue Watching. After (3.2s) it may play a short muted scene; the Moving previews setting turns that off. The rows chosen in settings follow, then shelves derived from the catalog: series, anime, genres (German and English names merged), films under 100 minutes and decades. At most four derived shelves are shown: Series and Anime (from four titles), then one length or decade shelf and genres (from six titles). A title sits on at most two of them, and a shelf sharing more than half its titles with another is skipped. Shelves show up to 24 titles; their order changes daily and stays fixed within the day. Round arrow buttons at the screen edges appear for mouse and keyboard only where there is more to see. The billboard is a row of slides: it follows the finger or the dragged mouse and glides on from there; previous and next sit beside its dots.

### Title lettering

Titles appear in the film's own lettering wherever one title leads: billboard, library bands, series page, movie dialog, hover preview, start curtain, pause text and screensaver. `Lettering` draws the picture inside the existing heading with the title as its alternative text, in a box of fixed height, so nothing moves when it arrives. Near-black lettering is inverted. Titles without a picture keep the heading's text. Cards in rows keep plain text below the artwork.

### New episodes soon

Running series of the library appear in one landscape row with the day as the main line (`Today`, `Tomorrow`, a weekday, a date) and the episode in muted text. The series page repeats the date under its facts in the accent colour. The row is absent when nothing is announced.

### Screensaver

After five quiet minutes without playback, library backdrops fill the page with a slow drift (14s each), the title's lettering at the lower left and the time at the lower right. The first touch or key only wakes the page. Reduced motion keeps the pictures still, and Appearance has a switch.

### Profile choice

Accounts with more than one profile see a full-page choice after signing in and once per browser tab. Each profile is a large tile with its initial on one of five muted colours, or with a picture chosen from the library; adding a profile is the last tile. These colours identify profiles only.

Behind the choice and the sign-in page, tilted columns of the library's own posters drift slowly under a dark veil. Reduced motion keeps them still.

### Search

Search opens as a wide dialog (up to 1040px), on phones over the whole screen. Titles are posters, six in a row (three on phones); people show their portrait in a circle, collections and episodes stay rows. Before anything is typed it offers Quick start, a few wishes as pills ("Horror from the 80s"), recent searches and what is popular at home. A wish made only of words Kodiac knows (genre, decade, length, unwatched; English or German) shows its results first, best rated first. The arrow keys go where they point; a white outline marks the choice.

### Episode ratings

A series page shows every episode as a field with its rating, one row per season, in five colours from dark red to teal; the number is always written in the field, so colour is never the only signal. The three best episodes stand above. Choosing one opens its season at that episode. Series with a single rating for everything leave this out.

### Pausing

After 1.5 seconds of pause the player shows the lettering, the synopsis and up to four cast portraits at the lower left. Phones keep the picture clean. The captions button opens the same sheet as the settings button, directly at the subtitles; upright phones leave it out.

### Film series

A collection opens with one backdrop, its name, how many films and hours it holds, "Start with part 1" or "Continue with part N", and one thin bar per film for progress. The parts follow in release order with their number on the picture. Parts missing from the library come last as plain dashed boxes without pictures.

### Surprise me

A full-page reel of posters slows down on one title. Play, More info and Spin again appear only once it rests. Reduced motion shows the result at once.

### Inputs / Fields

Fields use dark inset backgrounds, a translucent white border and minimum height (44px). Search wraps its icon and field within one outlined group; focus-within uses a blue outline (2px) at offset (2px). A choice from a list uses `Select`, a button with a menu in our own style; two to four options sit side by side in a `.choice` group instead. Native selects are not used. Passwords use `PasswordInput`, which can show what was typed, and `PasswordRules`, which ticks off what is met while typing. Explicit labels remain visible. Error text uses a warm pale red, and disabled controls retain the global disabled treatment.

### Navigation

Destinations are Home, Movies, Series, Anime, My List and Discover. Desktop destinations sit beside the logo as plain text; the active one is brighter and heavier. Mobile moves the same destinations, with icons, to the safe-area-aware bottom bar. Profile and search remain in the top bar. Settings navigation pairs the desktop sidebar with an overview of account identity and grouped destinations, each with a short summary and chevron. Mobile uses that overview for category drill-down and explicit back navigation. Personal and Server administration remain separate; only administrators receive Server destinations.

### Settings groups

The overview shows destinations as tiles, two or three beside each other, below the profile with its picture. Every section has one icon colour, repeated in the sidebar, the tile and the page heading; colour appears nowhere else in Settings. Groups have a radius of (16px) and a hairline edge. Hover adds a quiet translucent fill; the focus outline sits inside clipped groups. The subtitle look is judged on a real scene from the library, with size and background as side-by-side choices below it.

Playback settings hold the preferred language and an Autopilot group for the active profile: subtitle behaviour (Automatic, Always on, Signs only, Off) with a one-line explanation of the selected value, night mode by default, and the list of remembered series, each with a Forget action. Autopilot changes save immediately and confirm with a status line; they do not use the save footer. The Libraries page adds read-only library hints: a one-line verdict, counts, and a disclosure listing affected titles.

Transcoding has its own page: three presets (Save data, Balanced, Best quality), then encoder, maximum resolution, video and audio bitrate and software speed, closed by one sentence that states the resulting quality and data use per hour. On/off settings use a switch with a (44px) target.

Form groups place labels beside controls in rows with minimum height (76px); mobile stacks labels and controls. Supporting hints span the row. Unsaved changes reveal a sticky save action and status; an untouched form has no save footer. Account creation expands inline through a disclosure.

Server overview uses quiet label/value rows with tabular values for uptime, media files, streams, metadata queue, database and artwork cache, followed by worker states and current streams. Missing measurements remain explicit. Diagnostics and server events have their own destination.

### Movie details and playback

Movie details open as a dialog over the page they came from, never as a second billboard. They present title, metadata, genres, playback action, synopsis, technical details, the cast as round portraits (92px) when at least four are known, chapters, then similar titles. A person opens in the search dialog with portrait, biography and their titles from the library. Similar titles are ranked by the server from shared collection, genres, director, cast, plot words, year and rating; unrelated titles are left out rather than filling the row. They sit last because they arrive after the dialog opens and must not move anything. Choosing one replaces the content of the open dialog. Opening and closing use opacity plus scale (0.96–1), duration (350ms), and `cubic-bezier(0.16, 1, 0.3, 1)`; an interrupted transition resumes from its current presentation. Reduced motion keeps scale fixed and uses a (150ms) fade.

Starting a title lowers a curtain at once: its backdrop at (38%) opacity with a slow drift and the lettering in the centre, until the first picture plays. Later loading shows only a spinner.

The black bars around a film glow with a blurred, darkened copy of the picture that follows it ten times a second. It never covers the picture; Appearance has a switch.

Expanded playback chrome hides after (2800ms) of uninterrupted viewing and fades over (220ms). The title sits top left; a full-width timeline with chapter gaps, buffered range and a time bubble sits above one row of controls: transport, volume and time on the left, next episode, playback settings, picture in picture, fullscreen and close on the right. Phones keep one large transport in the centre. On touch, one tap shows or hides the controls and a double tap on the left or right third seeks ten seconds. Keyboard: Space or K, J and L or arrows, up and down for volume, M, F, N, 0–9 and ? for the list. Input reveals controls; pause, loading, error, keyboard focus, scrubbing and open menus keep them visible.

### Player sheet

Audio, subtitles, quality and sound live in one floating sheet (width up to (360px), radius (14px), padding (8px), opaque) opened from the playback settings button. It opens on release for touch, because it can cover its own button. Its first view has rows of minimum height (54px), each with an icon, a label and a status line in muted (13px) text that says what is active and why: for example `German`, `Original audio · Japanese · Remembered for this series`, `Auto · Signs & Songs`, `Auto · None needed`, `Off · Manual`. Audio and Subtitles open a list of tracks; subtitle tracks carry their role (`Deutsch · Signs & Songs`, `Deutsch · SDH`) Blu-ray picture subtitles are drawn at their place on the disc, and the remaining bitmap formats stay listed but disabled. Quality offers Auto (original quality) and the heights up to the source's own, each with an approximate data use per hour; choosing one converts the video from the current position. Long track lists scroll by themselves while Back, text size and timing stay put. More than eight subtitle tracks are sorted into languages, named in their own language, the chosen and the browser's languages first; a language with several versions opens in place. Sound sits below the audio tracks and is a switch between `Studio Original` and `Night mode`; the switch thumb uses the focus blue when on. Delivery mode (Direct play, Remux, Transcode) sits under a quieter Advanced row, because it is normally decided automatically. If seamless audio was unavailable, Advanced says that the video was reloaded at the same position.

Changing audio or sound crossfades over (240ms) and does not interrupt the picture. The docked player sits above mobile destinations and preserves the media title and essential playback actions. CSS transitions and animations are shortened under reduced-motion preferences.

**The Viewing Rule.** Controls recede only while uninterrupted playback can continue; interaction and recovery states remain legible.

### Mini player, names and segments

The docked player is a card (348px) wide: the picture, a thin progress line, then title, episode and minutes left. Its buttons lie on the picture and come with the pointer or the focus; touch screens always show them. On phones it is one bar (68px) above the destinations. Buttons that show only a symbol carry `data-tip`, a small white name on hover and keyboard focus. Intro, recap and credits are tinted on the seek bar and named above it; the bubble names the segment or chapter under the pointer. The episode list scrolls to the running episode once when it opens and never again by itself.

### Discover and the wish list

Discover shows titles from TMDB as a poster grid that loads on while scrolling, with kind, order, genre and search in one sticky row. A label on the poster says "In your library" or "On the wish list". Details open as a dialog with one main action: watch it here, or add it to the wish list. The wish list is shared by the server's accounts and names who asked. The page says plainly that Kodiac does not download anything.

### Profile pictures

Twenty-two characters drawn for Kodiac (`web/public/avatars`, one flat style on a two-colour gradient) come first, posters from the library second. No characters from films or other services.

## Do's and Don'ts

### Do:
- **Do** let library artwork lead and reuse the neutral text fallback when it is unavailable.
- **Do** preserve visible focus, labeled fields, safe-area spacing and reduced-motion behavior.
- **Do** keep personal preferences visibly separate from administrator controls.
- **Do** retain useful media detail backdrops and readable overlays in their existing contexts.

### Don't:
- **Don't** add promotional filler or decorative footer copy.
- **Don't** replace white primary actions with a decorative accent color.
- **Don't** turn synthetic review posters or video color bars into product artwork or palette tokens.
- **Don't** use a computed artwork colour for text or controls outside the checked background, accent and text triple.
- **Don't** let an image decide the size of its box.

<!-- Optical artwork, ambient detail surfaces, player sheet and Autopilot settings recorded on 2026-11-10 from web/src/aether/*, components/Player.tsx, ShowPage.tsx, MovieSheet.tsx and the AETHER block at the end of style.css. Rendering was checked in headless Chromium only; the visual impression on real displays was not reviewed. -->
<!-- Recorded by Codex on 2026-10-27 from the shipped frontend source. Sources: web/src/style.css, App.tsx, components/Library.tsx, Discovery.tsx, Player.tsx, Settings.tsx, MovieSheet.tsx, ShowPage.tsx, shared.tsx and useSpatialPresence.ts. PRODUCT.md and the approved surface contract supply the confirmed visual authority. Settings refinement refreshed by Codex on 2026-10-27 from Settings.tsx, its stylesheet rules and its scoped surface contract. This source documentation does not substitute for the independent finish review. -->
<!-- Upgrade of 2026-12-27 (Lettering.tsx, Curtain.tsx, Glow.tsx, Screensaver.tsx, Upcoming.tsx, Party.tsx, Profiles.tsx, upgrade.css), checked in headless Chromium at 1440x900 and 390x844 with a real library. -->
<!-- Streaming-style rework recorded on 2026-12-26 from the working tree (rows.ts, App.tsx, Discovery.tsx, shared.tsx, LibraryPage.tsx, MovieSheet.tsx, ShowPage.tsx, Settings.tsx, TranscodingSettings.tsx, Player.tsx, PlayerMenu.tsx and their stylesheets), checked in Chromium at 1440x900 and 390x844 with a real library. -->
