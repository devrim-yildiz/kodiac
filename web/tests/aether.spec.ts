// AETHER browser scenarios against the isolated fixture server: Autopilot track choice,
// seamless audio, night mode, styled ASS subtitles, speculative loading, layout stability.
import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { choose, select } from "./select";

const failures = new Map<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  failures.set(page, errors);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (entry) => {
    if (
      entry.type() === "error" &&
      /content security policy|refused to/i.test(entry.text())
    )
      errors.push(entry.text());
  });
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill("ui-test-password-only");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "admin", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "Movies", exact: true }),
  ).toBeVisible();
  await clearRules(page);
});
test.afterEach(async ({ page }) => {
  // Rules are per profile on a shared fixture server: leave none behind for other specs.
  await clearRules(page);
  expect(failures.get(page)).toEqual([]);
});

async function profiles(page: Page) {
  const response = await page.request.get("/api/v1/profiles");
  return (await response.json()).items as { id: string; is_default: boolean }[];
}
async function clearRules(page: Page) {
  for (const profile of await profiles(page)) {
    const path = `/api/v1/profiles/${profile.id}/playback-rules`;
    const rules = (await (await page.request.get(path)).json()).items as {
      scope: string;
      scope_key: string;
    }[];
    for (const rule of rules)
      await page.request.delete(
        `${path}?scope=${rule.scope}&scope_key=${encodeURIComponent(rule.scope_key)}`,
      );
  }
}
async function preferGerman(page: Page) {
  const profile = (await profiles(page)).find((p) => p.is_default)!;
  const response = await page.request.put(
    `/api/v1/profiles/${profile.id}/playback-rules`,
    { data: { scope: "global", audio_language: "deu" } },
  );
  expect(response.ok()).toBe(true);
}
async function openSeries(page: Page) {
  await page.getByRole("tab", { name: "Anime", exact: true }).click();
  await page
    .getByRole("button", { name: "Details for Sternenfahrt", exact: true })
    .click();
  await expect(page.locator(".episode-row")).toHaveCount(2);
}
async function playEpisode(page: Page, title: string) {
  await page
    .getByRole("button", { name: `Play ${title}`, exact: true })
    .click();
  const video = page.locator("#persistent-video");
  await expect
    .poll(
      () =>
        video.evaluate(
          (v: HTMLVideoElement) =>
            !v.paused && v.currentTime > 0 && v.readyState >= 3,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
  return video;
}
async function sheet(page: Page) {
  await page
    .getByRole("button", { name: "Playback settings", exact: true })
    .click();
  await expect(page.getByTestId("audio-status")).toBeVisible();
}
async function statuses(page: Page) {
  await sheet(page);
  const result = {
    audio: await page.getByTestId("audio-status").innerText(),
    subtitles: await page.getByTestId("subtitle-status").innerText(),
    sound: await page.getByTestId("sound-status").innerText(),
  };
  await page.keyboard.press("Escape");
  return result;
}
async function chooseAudio(page: Page, name: RegExp) {
  await sheet(page);
  await page.getByRole("menuitem", { name: /^Audio:/ }).click();
  await page.getByRole("menuitemradio", { name }).click();
}
const aux = (page: Page) =>
  page.evaluate(() => {
    const w = window as any;
    const audio: HTMLAudioElement | undefined = w.__aetherAuxElement;
    const video =
      document.querySelector<HTMLVideoElement>("#persistent-video")!;
    return {
      ...(w.__aetherAux || { state: "none" }),
      audioPaused: audio?.paused ?? true,
      audioTime: audio?.currentTime ?? 0,
      audioVolume: audio?.volume ?? 0,
      videoTime: video.currentTime,
      videoMuted: video.muted,
      videoVolume: video.volume,
      seamless: video.dataset.seamless,
    };
  });
async function closePlayer(page: Page) {
  await page.getByRole("button", { name: "Close player", exact: true }).click();
  await expect(page.locator("#persistent-video")).not.toHaveAttribute(
    "src",
    /.+/,
  );
}
// Share of pixels that differ between two screenshots of the same clip region.
async function difference(page: Page, a: Buffer, b: Buffer) {
  return page.evaluate(
    async ([first, second]) => {
      const pixels = async (base64: string) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(
          new Blob([bytes], { type: "image/png" }),
        );
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext("2d")!;
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      };
      const [x, y] = [await pixels(first), await pixels(second)];
      let changed = 0;
      for (let i = 0; i < x.length; i += 4)
        if (
          Math.abs(x[i] - y[i]) +
            Math.abs(x[i + 1] - y[i + 1]) +
            Math.abs(x[i + 2] - y[i + 2]) >
          90
        )
          changed++;
      return changed / (x.length / 4);
    },
    [a.toString("base64"), b.toString("base64")],
  );
}

test("Autopilot: dub gets signs, original audio gets full subtitles, the next episode inherits", async ({
  page,
}) => {
  await preferGerman(page);
  await openSeries(page);
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/\/(stream|audio)\?/.test(request.url())) requests.push(request.url());
  });
  // Dub: the German track is chosen on the server and only the signs track is shown.
  const video = await playEpisode(page, "Aufbruch");
  expect(
    requests.some((u) => u.includes("/stream?") && u.includes("audio_index=1")),
  ).toBe(true);
  expect(await statuses(page)).toEqual({
    audio: "German",
    subtitles: "Auto · Signs & Songs",
    sound: "Studio Original",
  });
  // Every track stays selectable and carries its role.
  await sheet(page);
  await page.getByRole("menuitem", { name: /^Subtitles:/ }).click();
  await expect(page.getByRole("menuitemradio")).toHaveText([
    "Off",
    "Deutsch",
    "Deutsch · Signs & Songs",
    "Deutsch · SDH",
  ]);
  await expect(
    page.getByRole("menuitemradio", { name: "Deutsch · Signs & Songs" }),
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  // Original audio: switching to Japanese by hand brings full subtitles without another click.
  await video.evaluate((v: HTMLVideoElement) => {
    (window as any).__reloads = 0;
    v.addEventListener("emptied", () => (window as any).__reloads++);
  });
  await chooseAudio(page, /日本語/);
  await expect
    .poll(() => statuses(page), { timeout: 20_000 })
    .toEqual({
      audio: "Original audio · Japanese · Remembered for this series",
      subtitles: "Auto · Full subtitles",
      sound: "Studio Original",
    });
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.textTracks[0]?.mode))
    .toBe("showing");
  await closePlayer(page);
  // Next episode: nothing is clicked, the remembered choice applies.
  requests.length = 0;
  await playEpisode(page, "Zwischen den Sternen");
  expect(await statuses(page)).toEqual({
    audio: "Original audio · Japanese · Remembered for this series",
    subtitles: "Auto · Full subtitles",
    sound: "Studio Original",
  });
  // Japanese is the container default, so this is plain direct play.
  expect(requests.filter((u) => u.includes("/stream?"))).toEqual([
    expect.stringContaining("mode=direct"),
  ]);
  expect(requests.some((u) => u.includes("/audio?"))).toBe(false);
});

test("audio switches without reloading the video and stays in sync through pause, seek and buffering", async ({
  page,
}) => {
  await openSeries(page);
  const video = await playEpisode(page, "Aufbruch");
  await video.evaluate((v: HTMLVideoElement) => {
    (window as any).__reloads = 0;
    for (const name of ["emptied", "loadstart"])
      v.addEventListener(name, () => (window as any).__reloads++);
  });
  const src = await video.getAttribute("src");
  const before = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
  const audioRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/audio?")) audioRequests.push(request.url());
  });
  await chooseAudio(page, /Deutsch/);
  await expect
    .poll(async () => (await aux(page)).state, { timeout: 15_000 })
    .toBe("active");
  expect(audioRequests[0]).toContain("audio_index=1");
  // The picture never stopped: same source, no reload, position moved on.
  let state = await aux(page);
  expect(await video.getAttribute("src")).toBe(src);
  expect(await page.evaluate(() => (window as any).__reloads)).toBe(0);
  expect(state.videoTime).toBeGreaterThan(before);
  expect(state.seamless).toBe("active");
  // After the crossfade the second element carries the sound and the video is silent.
  await expect.poll(async () => (await aux(page)).videoVolume).toBe(0);
  await expect
    .poll(async () => (await aux(page)).audioVolume)
    .toBeGreaterThan(0.5);
  const inSync = async () => {
    const s = await aux(page);
    return !s.audioPaused && Math.abs(s.audioTime - s.videoTime) < 0.08;
  };
  await expect.poll(inSync, { timeout: 10_000 }).toBe(true);
  // Pause and resume. On a busy machine the controls have gone by now; a pointer brings them back.
  await page.mouse.move(400, 300);
  await page.mouse.move(420, 310);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect.poll(async () => (await aux(page)).audioPaused).toBe(true);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(async () => (await aux(page)).audioPaused).toBe(false);
  // Seek inside and far outside the buffered audio.
  await page
    .getByRole("button", { name: "Forward 10 seconds", exact: true })
    .click();
  await expect.poll(inSync, { timeout: 10_000 }).toBe(true);
  await video.evaluate((v: HTMLVideoElement) => (v.currentTime = 400));
  await expect
    .poll(
      async () => {
        const s = await aux(page);
        return (
          !s.audioPaused &&
          s.videoTime > 400.5 &&
          Math.abs(s.audioTime - s.videoTime) < 0.08
        );
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  expect(audioRequests.some((u) => /start_seconds=4\d\d\./.test(u))).toBe(true);
  // Buffering: the audio waits with the picture and comes back with it.
  expect(
    await video.evaluate((v: HTMLVideoElement) => {
      v.dispatchEvent(new Event("waiting"));
      return (window as any).__aetherAuxElement.paused;
    }),
  ).toBe(true);
  await expect.poll(async () => (await aux(page)).audioPaused).toBe(false);
  await expect.poll(inSync, { timeout: 10_000 }).toBe(true);
  // Hold for a while and look at the drift the player itself measured.
  await page.waitForTimeout(6000);
  state = await aux(page);
  expect(Math.abs(state.drift)).toBeLessThan(0.08);
  console.log(
    `AETHER sync: drift ${(state.drift * 1000).toFixed(1)} ms, max settled drift ${(state.maxDrift * 1000).toFixed(1)} ms, hard resyncs ${state.hardResyncs}, loads ${state.loads}`,
  );
  // Two user seeks and a simulated stall happened above; the limit for a fallback is five.
  expect(state.hardResyncs).toBeLessThanOrEqual(4);
  expect(await page.evaluate(() => (window as any).__reloads)).toBe(0);
  // Back to the original track: the video's own audio returns and the stream is released.
  await chooseAudio(page, /日本語/);
  await expect
    .poll(async () => (await aux(page)).videoVolume)
    .toBeGreaterThan(0.5);
  await expect.poll(async () => (await aux(page)).state).toBe("stopped");
  expect((await aux(page)).videoMuted).toBe(false);
});

test("a failing audio stream falls back to reloading at the same position", async ({
  page,
}) => {
  await openSeries(page);
  const video = await playEpisode(page, "Aufbruch");
  await video.evaluate((v: HTMLVideoElement) => (v.currentTime = 120));
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(121);
  await page.route("**/api/v1/items/*/audio?*", (route) =>
    route.fulfill({ status: 503, body: "{}" }),
  );
  const streams: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/stream?")) streams.push(request.url());
  });
  await chooseAudio(page, /Deutsch/);
  await expect(video).toHaveAttribute("data-seamless", "fallback");
  await expect
    .poll(() =>
      streams.some(
        (u) => u.includes("mode=remux") && u.includes("audio_index=1"),
      ),
    )
    .toBe(true);
  await expect
    .poll(
      () =>
        video.evaluate(
          (v: HTMLVideoElement) =>
            !v.paused && v.readyState >= 3 && v.currentTime,
        ),
      { timeout: 20_000 },
    )
    .toBeGreaterThan(119);
  expect(await video.evaluate((v: HTMLVideoElement) => v.muted)).toBe(false);
  await sheet(page);
  await page.getByRole("menuitem", { name: "Advanced" }).click();
  await expect(page.getByRole("note")).toContainText(
    "reloaded at the same position",
  );
});

test("night mode switches the sound without touching the picture and is remembered", async ({
  page,
}) => {
  await openSeries(page);
  const video = await playEpisode(page, "Aufbruch");
  const src = await video.getAttribute("src");
  const audioRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/audio?")) audioRequests.push(request.url());
  });
  await sheet(page);
  await page.getByRole("menuitem", { name: /^Audio:/ }).click();
  const toggle = page.getByRole("menuitemcheckbox", { name: /^Sound:/ });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(page.getByTestId("sound-status")).toHaveText("Night mode");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => (await aux(page)).state, { timeout: 15_000 })
    .toBe("active");
  expect(audioRequests[0]).toContain("night=true");
  expect(audioRequests[0]).toContain("audio_index=0");
  expect(await video.getAttribute("src")).toBe(src);
  await expect.poll(async () => (await aux(page)).videoVolume).toBe(0);
  // The preference is stored for the profile and applies to the next title from the start.
  const profile = (await profiles(page)).find((p) => p.is_default)!;
  await expect
    .poll(async () => {
      const rules = await (
        await page.request.get(`/api/v1/profiles/${profile.id}/playback-rules`)
      ).json();
      return rules.defaults.night_mode;
    })
    .toBe(true);
  await closePlayer(page);
  audioRequests.length = 0;
  await playEpisode(page, "Zwischen den Sternen");
  await expect
    .poll(() => audioRequests.some((u) => u.includes("night=true")), {
      timeout: 15_000,
    })
    .toBe(true);
  expect((await statuses(page)).sound).toBe("Night mode");
  // Turning it off returns to the untouched original audio.
  await sheet(page);
  await page.getByRole("menuitem", { name: /^Audio:/ }).click();
  await page.getByRole("menuitemcheckbox", { name: /^Sound:/ }).click();
  await expect(page.getByTestId("sound-status")).toHaveText("Studio Original");
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => (await aux(page)).videoVolume)
    .toBeGreaterThan(0.5);
});

test("styled ASS subtitles render over direct play with the embedded font", async ({
  page,
}) => {
  await preferGerman(page);
  // Japanese audio with signs only would need a rule; choose the signs track by hand on direct play.
  await clearRules(page);
  await openSeries(page);
  const fontRequests: string[] = [];
  page.on("request", (request) => {
    if (/\/fonts(\/|$)/.test(new URL(request.url()).pathname))
      fontRequests.push(request.url());
  });
  const video = await playEpisode(page, "Aufbruch");
  expect(await video.getAttribute("src")).toContain("mode=direct");
  await sheet(page);
  await page.getByRole("menuitem", { name: /^Subtitles:/ }).click();
  await page
    .getByRole("menuitemradio", { name: "Deutsch · Signs & Songs" })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__aetherAss?.index), {
      timeout: 20_000,
    })
    .toBe(4);
  // The track was not converted: no WebVTT track element, a libass canvas instead.
  await expect(page.locator("#persistent-video track")).toHaveCount(0);
  await expect(page.locator(".video-stage canvas.JASSUB")).toHaveCount(1);
  expect(await video.getAttribute("src")).toContain("mode=direct");
  expect(await page.evaluate(() => (window as any).__aetherAss.fonts)).toBe(1);
  expect(fontRequests.some((u) => /\/fonts\/0$/.test(u))).toBe(true);
  // Compare the same paused frame with and without the overlay.
  await video.evaluate(async (v: HTMLVideoElement) => {
    v.pause();
    v.currentTime = 20;
    await new Promise((r) => v.addEventListener("seeked", r, { once: true }));
  });
  await page.waitForTimeout(1200);
  await page.mouse.move(700, 500);
  const stage = page.locator(".video-stage");
  const box = (await stage.boundingBox())!;
  const clip = {
    x: box.x + box.width * 0.2,
    y: box.y + box.height * 0.08,
    width: box.width * 0.6,
    height: box.height * 0.3,
  };
  const withSigns = await page.screenshot({ clip });
  await sheet(page);
  await page.getByRole("menuitem", { name: /^Subtitles:/ }).click();
  await page.getByRole("menuitemradio", { name: "Off", exact: true }).click();
  await expect(page.locator(".video-stage canvas.JASSUB")).toHaveCount(0);
  await page.mouse.move(700, 500);
  await page.waitForTimeout(400);
  const without = await page.screenshot({ clip });
  const changed = await difference(page, withSigns, without);
  console.log(
    `AETHER ASS overlay changed ${(changed * 100).toFixed(2)} % of the sign region`,
  );
  expect(changed).toBeGreaterThan(0.01);
});

test("hover intent preloads once, a quick pass loads nothing, leaving aborts", async ({
  page,
}) => {
  await page.getByRole("tab", { name: "Movies", exact: true }).click();
  await page.getByLabel("Search your library").fill("Library Film 00");
  const calls: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      /PlaybackInfo|\/api\/v1\/movies\/movie-|\/prewarm|\/api\/v1\/items\/movie-\d+$/.test(
        url.pathname,
      )
    )
      calls.push(`${request.method()} ${url.pathname}`);
  });
  const first = page.getByRole("button", {
    name: "Details for Library Film 0010",
    exact: true,
  });
  const second = page.getByRole("button", {
    name: "Details for Library Film 0011",
    exact: true,
  });
  await expect(first).toBeVisible();
  // A pointer that only passes over a card (under 80 ms) requests nothing.
  await first.evaluate(async (element) => {
    element.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
    );
    await new Promise((r) => setTimeout(r, 40));
    element.dispatchEvent(
      new PointerEvent("pointerout", {
        bubbles: true,
        pointerType: "mouse",
        relatedTarget: document.body,
      }),
    );
  });
  await page.waitForTimeout(300);
  expect(calls).toEqual([]);
  // Resting on it does.
  await first.hover();
  await expect
    .poll(() => calls)
    .toEqual(
      expect.arrayContaining([
        "GET /Items/movie-0010/PlaybackInfo",
        "GET /api/v1/movies/movie-0010",
      ]),
    );
  // Opening the sheet reuses both responses instead of asking again.
  await first.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.waitForTimeout(400);
  expect(calls.filter((c) => c.includes("movie-0010")).length).toBe(2);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Leaving before the response arrives aborts the request.
  await page.route("**/api/v1/movies/movie-0011", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue().catch(() => {});
  });
  const failed: string[] = [];
  page.on("requestfailed", (request) =>
    failed.push(new URL(request.url()).pathname),
  );
  const abortedBefore = await page.evaluate(
    () => (window as any).__aetherPrefetch.aborted,
  );
  await second.hover();
  await expect
    .poll(() => calls.some((c) => c.includes("movies/movie-0011")))
    .toBe(true);
  await page.mouse.move(5, 5);
  await expect.poll(() => failed).toContain("/api/v1/movies/movie-0011");
  expect(
    await page.evaluate(() => (window as any).__aetherPrefetch.aborted),
  ).toBeGreaterThan(abortedBefore);
  // Keyboard focus counts as intent too.
  await page.unroute("**/api/v1/movies/movie-0011");
  calls.length = 0;
  const third = page.getByRole("button", {
    name: "Details for Library Film 0012",
    exact: true,
  });
  await third.focus();
  await expect
    .poll(() => calls)
    .toContain("GET /Items/movie-0012/PlaybackInfo");
});

test("resting on Play prewarms the file and the decision; playing asks for nothing twice", async ({
  page,
}) => {
  await page.getByRole("tab", { name: "Movies", exact: true }).click();
  await page.getByLabel("Search your library").fill("Afterlight");
  await page
    .getByRole("button", { name: "Details for Afterlight", exact: true })
    .click();
  const calls: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      /movie-0000/.test(url.pathname) &&
      !/poster|backdrop|experience|stream/.test(url.pathname)
    )
      calls.push(`${request.method()} ${url.pathname}`);
  });
  const play = page
    .getByRole("dialog")
    .getByRole("button", { name: /^(Play|Resume)$/ });
  await play.hover();
  await expect
    .poll(() => calls)
    .toContain("POST /api/v1/items/movie-0000/prewarm");
  await expect.poll(() => calls).toContain("GET /api/v1/items/movie-0000");
  await page.waitForTimeout(300);
  await play.click();
  const video = page.locator("#persistent-video");
  await expect
    .poll(() =>
      video.evaluate((v: HTMLVideoElement) => !v.paused && v.readyState >= 3),
    )
    .toBe(true);
  // One prewarm, one item, no separate autopilot or PlaybackInfo request after the click.
  expect(calls.filter((c) => c.endsWith("/prewarm")).length).toBe(1);
  expect(calls.filter((c) => c === "GET /api/v1/items/movie-0000").length).toBe(
    1,
  );
  expect(calls.some((c) => c.endsWith("/autopilot"))).toBe(false);
  expect(
    await page.evaluate(() => (window as any).__aetherPrefetch.hits),
  ).toBeGreaterThanOrEqual(3);
});

test("artwork shows its hash and colour before the image and no page shifts layout", async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    (window as any).__cls = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as any[])
        if (!entry.hadRecentInput) (window as any).__cls += entry.value;
    }).observe({ type: "layout-shift", buffered: true });
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });
  const settle = async () => {
    // The link to other devices stays open, so silence is not guaranteed.
    await page
      .waitForLoadState("networkidle", { timeout: 5000 })
      .catch(() => {});
    await page.waitForTimeout(1200);
    const value = await page.evaluate(() => (window as any).__cls);
    await page.evaluate(() => ((window as any).__cls = 0));
    return value as number;
  };
  // Hold the series poster back so the placeholder state can be inspected.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/v1/shows/*/images/poster*", async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  await page.reload();
  const shifts: Record<string, number> = {};
  shifts.home = await settle();
  await page.getByRole("tab", { name: "Anime", exact: true }).click();
  const card = page.getByRole("button", {
    name: "Details for Sternenfahrt",
    exact: true,
  });
  const art = card.locator(".artwork.optical");
  await expect(art).toHaveAttribute("data-optical", "hash");
  await expect(art).not.toHaveClass(/is-loaded/);
  const placeholder = await art.evaluate((element) => {
    const canvas = element.querySelector<HTMLCanvasElement>(
      "canvas.optical-hash",
    )!;
    const data = canvas
      .getContext("2d")!
      .getImageData(0, 0, canvas.width, canvas.height).data;
    const average = [0, 1, 2].map((c) => {
      let sum = 0;
      for (let i = c; i < data.length; i += 4) sum += data[i];
      return Math.round(sum / (data.length / 4));
    });
    const box = element.getBoundingClientRect();
    return {
      average,
      ratio: canvas.width / canvas.height,
      background: getComputedStyle(element).backgroundColor,
      box: [Math.round(box.width), Math.round(box.height)],
      imageOpacity: getComputedStyle(element.querySelector("img")!).opacity,
    };
  });
  // The gradient poster runs from blue to orange: the hash is neither grey nor empty.
  expect(
    Math.max(...placeholder.average) - Math.min(...placeholder.average),
  ).toBeGreaterThan(15);
  // ThumbHash stores the aspect ratio in sevenths: 5/7 for a 2:3 poster.
  expect(Math.abs(placeholder.ratio - 2 / 3)).toBeLessThan(0.08);
  expect(placeholder.background).not.toBe("rgb(36, 36, 42)");
  expect(placeholder.imageOpacity).toBe("0");
  const boxBefore = placeholder.box;
  release();
  await expect(art).toHaveClass(/is-loaded/);
  const boxAfter = await art.evaluate((e) => {
    const box = e.getBoundingClientRect();
    return [Math.round(box.width), Math.round(box.height)];
  });
  expect(boxAfter).toEqual(boxBefore);
  shifts.anime = await settle();
  await page.getByRole("tab", { name: "Movies", exact: true }).click();
  await expect(page.getByTestId("virtual-grid")).toHaveAttribute(
    "data-total",
    "5200",
  );
  shifts.library = await settle();
  await page.getByRole("tab", { name: "Anime", exact: true }).click();
  await settle();
  await card.click();
  await expect(page.locator(".episode-row")).toHaveCount(2);
  shifts.show_detail = await settle();
  // The detail page takes its ambient colour from the backdrop palette, with checked contrast.
  const shows = await (
    await page.request.get("/api/v1/shows?search=Sternenfahrt")
  ).json();
  const palette = shows.items[0].artwork.backdrop.palette;
  expect(palette.text_contrast).toBeGreaterThanOrEqual(7);
  expect(palette.accent_contrast).toBeGreaterThanOrEqual(7);
  expect(
    await page
      .locator(".show-page")
      .evaluate((e) => (e as HTMLElement).style.getPropertyValue("--ambient")),
  ).toBe(palette.background.hex);
  await page.getByRole("button", { name: /Back to library/ }).click();
  await page.getByRole("tab", { name: "Movies", exact: true }).click();
  await page.getByLabel("Search your library").fill("Afterlight");
  await settle();
  await page
    .getByRole("button", { name: "Details for Afterlight", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  shifts.movie_detail = await settle();
  console.log(`AETHER layout shift (throttled): ${JSON.stringify(shifts)}`);
  for (const [name, value] of Object.entries(shifts))
    expect(value, name).toBeLessThan(0.001);
});

test("settings keep Autopilot in one quiet place and administrators see library hints", async ({
  page,
}) => {
  // Create a remembered choice through the API, then manage it in Settings.
  const profile = (await profiles(page)).find((p) => p.is_default)!;
  const learned = await page.request.post(
    "/api/v1/items/sternenfahrt-1-1/autopilot/choice",
    {
      data: { profile_id: profile.id, audio_ordinal: 1 },
    },
  );
  expect(learned.ok()).toBe(true);
  await page
    .getByRole("button", { name: /settings/i })
    .first()
    .click();
  await page
    .getByRole("button", { name: /Playback/ })
    .first()
    .click();
  const autopilot = page.getByRole("region", { name: "Autopilot" });
  await expect(autopilot).toBeVisible();
  await expect(select(page, "Subtitle behaviour")).toHaveText("Automatic");
  await choose(page, "Subtitle behaviour", "Signs only");
  await expect(autopilot.getByRole("status")).toHaveText("Saved.");
  let rules = await (
    await page.request.get(`/api/v1/profiles/${profile.id}/playback-rules`)
  ).json();
  expect(rules.defaults.subtitle_mode).toBe("signs_only");
  await expect(autopilot.getByText("Sternenfahrt")).toBeVisible();
  await expect(autopilot.getByText("German audio")).toBeVisible();
  await autopilot
    .getByRole("button", { name: "Forget choices for Sternenfahrt" })
    .click();
  await expect(autopilot.getByText("Nothing is remembered yet")).toBeVisible();
  rules = await (
    await page.request.get(`/api/v1/profiles/${profile.id}/playback-rules`)
  ).json();
  expect(rules.items.map((r: any) => r.scope)).toEqual(["global"]);
  // The technical subtitle switch of the old form is gone from the personal page.
  await expect(page.getByRole("option", { name: "Forced only" })).toHaveCount(
    0,
  );
  // Administrators find the read-only container diagnosis with the libraries.
  const hints = await (
    await page.request.get("/api/v1/settings/library-hints")
  ).json();
  expect(hints.subtitles.roles.signs_songs).toBeGreaterThanOrEqual(2);
  await page
    .getByRole("button", { name: /Libraries/ })
    .first()
    .click();
  await expect(
    page.getByRole("region", { name: "Library hints" }),
  ).toBeVisible();
});
