import { parsePgs, unpack } from "../src/player/pgs";
import { findLines, parseLines, subtitleFile } from "../src/player/lines";
import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { anyTitle, dailyPick, discoveryRows, passes } from "../src/rows";
import { wish } from "../src/wish";
import { nearest } from "../src/spatial";
import { episodeGaps } from "../src/types";
import type { Title } from "../src/types";
async function login(
  page: Page,
  name = "admin",
  password = "ui-test-password-only",
) {
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill(name);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  // Accounts with a single profile are not asked who is watching.
  if (name === "admin")
    await page.getByRole("button", { name: "admin", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Home", exact: true }),
  ).toBeVisible();
}
const defaults = {
  audio_language_preference: "eng",
  subtitle_mode: "off",
  home_sections: ["continue", "collections", "recommended", "top"],
};
test("home preferences persist, collection opens fully, filters and sorting work", async ({
  page,
}) => {
  await login(page);
  await page.request.put("/api/v1/preferences", { data: defaults });
  await page.reload();
  await expect(page.locator(".site-footer")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Customize Home" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Open settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Home screen", exact: true }).click();
  await page
    .getByRole("checkbox", { name: "Top rated", exact: true })
    .uncheck();
  await page
    .getByRole("button", { name: "Move Collections up", exact: true })
    .click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved.", { exact: true })).toBeVisible();
  // Reloading would open Settings again; the plain address starts at Home.
  await page.goto("/");
  await expect(page.locator("main > .collections-section")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Top rated", exact: true }),
  ).toHaveCount(0);
  const order = await page
    .locator("main > section")
    .evaluateAll((nodes) => nodes.map((n) => n.className));
  expect(order[0]).toContain("collections-section");
  await page.locator(".collection-card").first().click();
  await expect(
    page.getByRole("heading", {
      name: "The Afterlight",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator(".film-parts > li")).toHaveCount(2);
  await expect(page.locator(".film-series-progress")).toContainText("of 2");
  await page.getByRole("tab", { name: "Movies", exact: true }).click();
  await page.getByLabel("Sort by", { exact: true }).selectOption("title-desc");
  await expect(page.locator(".title-card").first()).toContainText(
    "Library Film 5199",
  );
  await page
    .getByRole("group", { name: "Genre", exact: true })
    .getByRole("button", { name: "Science Fiction", exact: true })
    .click();
  await page.getByLabel("Search your library").fill("Afterlight");
  await expect(page.locator(".title-card")).toHaveCount(1);
  await page.reload();
  await page.getByRole("tab", { name: "Movies", exact: true }).click();
  await expect(page.getByLabel("Sort by", { exact: true })).toHaveValue(
    "title-desc",
  );
  await page.request.put("/api/v1/preferences", { data: defaults });
});
test("admin creates a regular account whose settings stay private", async ({
  page,
}) => {
  await login(page);
  await page
    .getByRole("button", { name: "Open settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Users", exact: true }).click();
  await page.locator(".create-account > summary").click();
  await page.getByLabel("Username", { exact: true }).fill("browser-viewer");
  await page
    .getByLabel("Initial password", { exact: true })
    .fill("browser-viewer-password");
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await expect(
    page.getByText("Account created for browser-viewer.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Profile:/ }).click();
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  await login(page, "browser-viewer", "browser-viewer-password");
  const serverRequests: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/v1\/(settings|users)/.test(request.url()))
      serverRequests.push(request.url());
  });
  await page
    .getByRole("button", { name: "Open settings", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Users", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Libraries", exact: true }),
  ).toHaveCount(0);
  expect((await page.request.get("/api/v1/settings")).status()).toBe(403);
  expect((await page.request.get("/api/v1/users")).status()).toBe(403);
  expect((await page.request.get("/api/v1/settings/stats")).status()).toBe(403);
  expect(serverRequests).toEqual([]);
  await page.getByRole("button", { name: "Playback", exact: true }).click();
  await page.getByLabel("Preferred audio language").selectOption("jpn");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved.", { exact: true })).toBeVisible();
  expect(
    (await (await page.request.get("/api/v1/playback-defaults")).json())
      .audio_language_preference,
  ).toBe("jpn");
});
test("player hides chrome, keeps keyboard access, centers transport and seeks", async ({
  page,
}) => {
  await login(page);
  await page
    .getByRole("button", { name: "Resume Afterlight", exact: true })
    .click();
  const video = page.locator("#persistent-video");
  await expect
    .poll(() =>
      video.evaluate((v: HTMLVideoElement) => !v.paused && v.readyState >= 3),
    )
    .toBe(true);
  await page.mouse.move(10, 450);
  await expect(page.locator(".player")).toHaveClass(/controls-hidden/, {
    timeout: 6000,
  });
  await page.keyboard.press("Tab");
  await expect(page.locator(".player")).toHaveClass(/controls-visible/);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.paused))
    .toBe(true);
  await page
    .getByRole("slider", { name: "Playback position", exact: true })
    .focus();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(85);
  await page.setViewportSize({ width: 390, height: 844 });
  const buttons = await Promise.all(
    ["Back 10 seconds", "Play", "Forward 10 seconds"].map((name) =>
      page.getByRole("button", { name, exact: true }).boundingBox(),
    ),
  );
  expect(Math.abs(buttons[1]!.x + buttons[1]!.width / 2 - 195)).toBeLessThan(1);
  expect(
    Math.abs(
      buttons[0]!.y +
        buttons[0]!.height / 2 -
        (buttons[2]!.y + buttons[2]!.height / 2),
    ),
  ).toBeLessThan(1);
  const labels = await page.locator(".skip-icon").evaluateAll((nodes) =>
    nodes.map((n) => {
      const icon = n.getBoundingClientRect();
      const label = n.querySelector("span")!.getBoundingClientRect();
      return Math.abs(icon.x + icon.width / 2 - label.x - label.width / 2);
    }),
  );
  expect(labels.every((n) => n < 1)).toBe(true);
});

test("touch player menus stay in the viewport and settings expose every category", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await login(page);
  await page.getByRole("button", { name: "Open settings", exact: true }).tap();
  await page.getByRole("button", { name: "Open metadata", exact: true }).tap();
  await expect(
    page.getByRole("heading", { name: "Metadata", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).tap();
  await page.getByRole("button", { name: "Open playback", exact: true }).tap();
  await expect(page.getByLabel("Preferred audio language")).toBeVisible();
  await page.getByRole("tab", { name: "Movies", exact: true }).tap();
  await page.getByLabel("Search your library").fill("Afterlight");
  await page
    .getByRole("button", { name: "Details for Afterlight", exact: true })
    .tap();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^(Play|Resume)$/ })
    .tap();
  await expect
    .poll(() =>
      page
        .locator("#persistent-video")
        .evaluate((v: HTMLVideoElement) => !v.paused && v.readyState >= 3),
    )
    .toBe(true);
  await expect(page.locator(".player")).toHaveClass(/controls-hidden/, {
    timeout: 6000,
  });
  await page.locator("#persistent-video").tap();
  await expect(
    page.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Playback settings", exact: true })
    .tap();
  await page.getByRole("menuitem", { name: /^Subtitles:/ }).tap();
  const menu = await page.getByRole("menu").boundingBox();
  expect(menu!.x).toBeGreaterThanOrEqual(0);
  expect(menu!.x + menu!.width).toBeLessThanOrEqual(390);
  await page.getByRole("menuitemradio", { name: "English", exact: true }).tap();
  await expect
    .poll(() =>
      page
        .locator("#persistent-video")
        .evaluate((v: HTMLVideoElement) => v.textTracks[0]?.mode),
    )
    .toBe("showing");
  await context.close();
});

test("server overview shows measured stats, refresh errors and recovers", async ({
  page,
}) => {
  await login(page);
  let fail = false;
  await page.route("**/api/v1/settings/stats", async (route) => {
    if (fail)
      await route.fulfill({
        status: 503,
        json: { error: "Temporary test outage" },
      });
    else
      await route.fulfill({
        json: {
          version: "1.1.0",
          architecture: "aarch64",
          ffmpeg: "FFmpeg fixture",
          uptime_seconds: 90120,
          db_bytes: 2097152,
          artwork_bytes: null,
          media_count: 5202,
          metadata_pending: 7,
          scan: { running: false, indexed: 5202, phase: "idle" },
          active_streams: [{ title: "Afterlight", profile: "Guests" }],
          workers: [
            { name: "scanner", status: "paused", updated_at: 1 },
            { name: "metadata", status: "running", updated_at: 1 },
          ],
          logs: [],
        },
      });
  });
  await page
    .getByRole("button", { name: "Open settings", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Server overview", exact: true })
    .click();
  await expect(page.locator(".server-facts")).toContainText("1d 1h 2m");
  await expect(page.locator(".server-facts")).toContainText("5,202");
  await expect(page.locator(".server-facts")).toContainText("Unavailable");
  await expect(page.locator(".worker-list")).toContainText("Not responding");
  await expect(page.locator(".worker-list")).toContainText("paused");
  await expect(page.locator(".stream-row")).toContainText("Afterlight");
  fail = true;
  await page
    .getByRole("button", { name: "Refresh server stats", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("Temporary test outage");
  fail = false;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("mobile Settings drills into grouped pages and guards unsaved edits", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page
    .getByRole("button", { name: "Open settings", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Settings", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Settings section" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Open playback", exact: true })
    .click();
  await page.getByLabel("Preferred audio language").selectOption("fra");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Preferred audio language")).toHaveValue("fra");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Open playback", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.request.put("/api/v1/preferences", { data: defaults });
});

test("discovery rows merge genre languages, skip thin rows and stay stable for a day", () => {
  const film = (
    id: string,
    genre: string,
    more: Partial<Title> = {},
  ): Title => ({
    id,
    title: id,
    kind: "movie",
    genres: [{ id: 1, name: genre }],
    ...more,
  });
  const films = [
    film("a", "Adventure"),
    film("b", "Abenteuer"),
    film("c", "Adventure"),
    film("d", "Abenteuer"),
    film("e", "Adventure"),
    film("f", "Abenteuer"),
    film("g", "Horror"),
  ];
  const rows = discoveryRows(films, "monday");
  expect(rows.map((r) => r.title)).toEqual(["Adventure"]);
  expect(rows[0].items.map((t) => t.id).sort()).toEqual([
    "a",
    "b",
    "c",
    "d",
    "e",
    "f",
  ]);
  expect(discoveryRows(films, "monday")).toEqual(rows);
  expect(dailyPick(films, "monday")).toBeUndefined();
  // A large library still gets a short Home page.
  const many = ["Drama", "Action", "Crime", "Horror", "War", "Comedy", "Music"]
    .map((genre) =>
      Array.from({ length: 9 }, (_, n) =>
        film(`${genre}${n}`, genre, { year: 1960 + n * 7 }),
      ),
    )
    .flat();
  expect(discoveryRows(many, "monday").length).toBeLessThanOrEqual(4);
});

test("profile choice, daily pick and similar titles lead through the library", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill("ui-test-password-only");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Who’s watching?", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Guests", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Profile: Guests", exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Profile: Guests", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Movies", exact: true }).click();
  await page.getByLabel("Search your library").fill("Afterlight");
  await page
    .getByRole("button", { name: "Details for Afterlight", exact: true })
    .click();
  const sheet = page.getByRole("dialog");
  await expect(
    sheet.getByRole("heading", { name: "More like this", exact: true }),
  ).toBeVisible();
  const next = sheet.locator(".similar-titles .title-card").first();
  const title = await next.locator("h3").innerText();
  await next.click();
  await expect(sheet.locator("h2")).toHaveText(title);
  await expect(page.getByRole("dialog")).toHaveCount(1);
});

test("library filters narrow by decade, length and what was watched", () => {
  const film = {
    id: "a",
    kind: "movie",
    title: "A",
    year: 1994,
    runtime_seconds: 5940,
  } as Title;
  const seen = new Set(["a"]);
  expect(passes(film, anyTitle, seen)).toBe(true);
  expect(passes(film, { ...anyTitle, decade: "1990" }, seen)).toBe(true);
  expect(passes(film, { ...anyTitle, decade: "2000" }, seen)).toBe(false);
  expect(passes(film, { ...anyTitle, length: "medium" }, seen)).toBe(true);
  expect(passes(film, { ...anyTitle, length: "short" }, seen)).toBe(false);
  expect(passes(film, { ...anyTitle, unwatched: true }, seen)).toBe(false);
});

test("arrow keys choose the neighbour in the same row and the nearest row below", () => {
  const box = (left: number, top: number) =>
    ({
      left,
      top,
      right: left + 100,
      bottom: top + 150,
      width: 100,
      height: 150,
    }) as DOMRect;
  const cards = [box(110, 0), box(220, 0), box(0, 200), box(0, 400)].map(
    (box) => ({ box }),
  );
  const at = (key: string) => nearest(box(0, 0), key, cards);
  expect(at("ArrowRight")).toBe(0);
  expect(at("ArrowDown")).toBe(2);
  expect(at("ArrowLeft")).toBe(-1);
  expect(at("ArrowUp")).toBe(-1);
});

test("picture subtitles are unpacked and cleared again", () => {
  const segment = (seconds: number, type: number, body: number[]) => {
    const time = seconds * 90000;
    const bytes = [24, 16, 8, 0].map((n) => (time >>> n) & 255);
    return [0x50, 0x47, ...bytes, 0, 0, 0, 0, type, 0, body.length, ...body];
  };
  // 1920x1080, palette 0; the picture is two rows of white, transparent, white, white.
  const screen = (state: number, objects: number[]) => [
    ...[7, 128, 4, 56, 16, 0, 1, state, 0, 0],
    ...objects,
  ];
  const picture = [1, 0, 1, 0, 0x82, 1, 0, 0];
  const track = new Uint8Array([
    ...segment(2, 0x16, screen(0x80, [1, 0, 7, 0, 0, 0, 100, 3, 232])),
    ...segment(2, 0x14, [0, 0, 1, 235, 128, 128, 255]),
    ...segment(2, 0x15, [
      ...[0, 7, 0, 0xc0, 0, 0, 20, 0, 4, 0, 2],
      ...picture,
      ...picture,
    ]),
    ...segment(2, 0x80, []),
    ...segment(5, 0x16, screen(0, [0])),
    ...segment(5, 0x80, []),
  ]);
  const frames = parsePgs(track.buffer);
  expect(frames.map((f) => [f.time, f.items.length])).toEqual([
    [2, 1],
    [5, 0],
  ]);
  const { picture: found, x, y } = frames[0].items[0];
  expect([x, y, found.width, found.height]).toEqual([100, 1000, 4, 2]);
  const pixels = unpack(found, frames[0].palette);
  const alpha = Array.from(pixels).filter((_, i) => i % 4 === 3);
  expect(alpha).toEqual([255, 0, 255, 255, 255, 0, 255, 255]);
  expect(pixels[0]).toBeGreaterThan(250);
});

test("a wish in plain words finds what fits", () => {
  const film = (
    id: string,
    year: number,
    minutes: number,
    genre: string,
    more = {},
  ) =>
    ({
      id,
      kind: "movie",
      year,
      runtime_seconds: minutes * 60,
      genres: [{ name: genre }],
      ...more,
    }) as unknown as Title;
  const all = [
    film("alien", 1979, 117, "Horror"),
    film("elm", 1984, 91, "Horror", { rating: 7 }),
    film("elm2", 1985, 87, "Horror", { rating: 5 }),
    film("mask", 1994, 101, "Komödie"),
  ];
  const ids = (text: string, seen: string[] = []) =>
    wish(text, all, new Set(seen)).map((t) => t.id);
  expect(ids("horror 80s")).toEqual(["elm", "elm2"]);
  expect(ids("ein kurzer Horrorfilm")).toEqual(["elm", "elm2"]);
  expect(ids("langdon")).toEqual([]);
  expect(ids("kurzer Horror aus den 80ern", ["elm"])).toEqual(["elm", "elm2"]);
  expect(ids("horror ungesehen under 90", ["elm"])).toEqual(["elm2"]);
  expect(ids("lustig 1990s")).toEqual(["mask"]);
  expect(ids("alien")).toEqual([]);
  expect(ids("")).toEqual([]);
});
test("a season names the episodes that are not there", () => {
  const season = (...numbers: (number | [number, number])[]) =>
    numbers.map((n) => {
      const [from, end] = Array.isArray(n) ? n : [n, null];
      return { episode_number: from, episode_end: end } as Title;
    });
  expect(episodeGaps(season(8, 14, [15, 16], 18))).toBe("1 to 7, 9 to 13, 17");
  expect(episodeGaps(season(3, 1, 2))).toBe("");
  expect(episodeGaps([])).toBe("");
});
test("a scene is found by what is said in it", async () => {
  const lines = parseLines(
    "WEBVTT\n\n1\n00:00:05.000 --> 00:00:06.000\n<i>Señor, wait &amp; see!</i>\n\n00:01:02.500 --> 00:01:04.000\nI am\n\n01:00:04.500 --> 01:00:06.000\nI am\n\n01:00:06.500 --> 01:00:08.000\n- your {\\an8}father.",
  );
  expect(lines).toEqual([
    { at: 5, text: "Señor, wait & see!" },
    { at: 62.5, text: "I am" },
    { at: 3606.5, text: "- your father." },
  ]);
  expect(findLines(lines, "senor WAIT").map((l) => l.at)).toEqual([5]);
  expect(findLines(lines, "see wait").map((l) => l.at)).toEqual([5]);
  // An old SRT file, Windows encoded.
  const srt = "1\r\n00:00:05,000 --> 00:00:06,500\r\nTsch\u00fcss, 1,5\r\n";
  const bytes = Uint8Array.from(srt, (c) => c.charCodeAt(0));
  const vtt = subtitleFile(bytes.buffer)!;
  expect(vtt).toContain("00:00:05.000 --> 00:00:06.500");
  expect(parseLines(vtt)).toEqual([{ at: 5, text: "Tschüss, 1,5" }]);
  expect(subtitleFile(new TextEncoder().encode("no subtitles").buffer)).toBe(
    null,
  );
  expect(findLines(lines, "nobody")).toEqual([]);
  const split = [
    { at: 10, text: "I am" },
    { at: 12, text: "your father." },
  ];
  expect(findLines(split, "am your father").map((l) => l.at)).toEqual([10]);
});
