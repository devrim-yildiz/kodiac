import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill("ui-test-password-only");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "admin", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Home", exact: true }),
  ).toBeVisible();
}

async function openSheet(page: Page, title: string) {
  await page.getByRole("tab", { name: "Movies", exact: true }).click();
  await page.getByLabel("Search your library").fill(title);
  await page
    .getByRole("button", { name: `Details for ${title}`, exact: true })
    .click();
  return page.getByRole("dialog");
}

async function openFilm(page: Page) {
  await openSheet(page, "Afterlight");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^(Play|Resume)$/ })
    .click();
  const video = page.locator("#persistent-video");
  await expect
    .poll(() =>
      video.evaluate(
        (v: HTMLVideoElement) =>
          !v.paused && v.currentTime > 0 && v.readyState >= 3,
      ),
    )
    .toBe(true);
  // While the sheet fades out it still owns the keyboard.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  return video;
}

test("transcoding limits save from the transcoding page and survive a reload", async ({
  page,
}) => {
  await login(page);
  try {
    await page
      .getByRole("button", { name: "Open settings", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Transcoding", exact: true })
      .click();
    await page
      .getByRole("combobox", { name: "Maximum resolution", exact: true })
      .selectOption("720");
    await page
      .getByRole("combobox", { name: "Video bitrate", exact: true })
      .selectOption("8");
    const saved = page.waitForRequest(
      (r) =>
        r.method() === "POST" &&
        new URL(r.url()).pathname === "/api/v1/settings",
    );
    await page
      .getByRole("button", { name: "Save changes", exact: true })
      .click();
    const body = (await saved).postDataJSON();
    expect(body.transcode_max_height).toBe("720");
    expect(body.transcode_bitrate).toBe("8");
    await expect(
      page.getByText("Changes saved.", { exact: true }),
    ).toBeVisible();
    await page.reload();
    await page
      .getByRole("button", { name: "Open settings", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Transcoding", exact: true })
      .click();
    await expect(
      page.getByRole("combobox", { name: "Maximum resolution", exact: true }),
    ).toHaveValue("720");
    await expect(
      page.getByRole("combobox", { name: "Video bitrate", exact: true }),
    ).toHaveValue("8");
  } finally {
    await page.request.post("/api/v1/settings", {
      data: { transcode_max_height: "1080", transcode_bitrate: "auto" },
    });
  }
});

test("choosing a quality restarts a transcode at the same position and Auto returns to direct play", async ({
  page,
}) => {
  await login(page);
  const video = await openFilm(page);
  await page
    .getByRole("button", { name: "Playback settings", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /^Quality:/ }).click();
  // The 90 second fixture is smaller than 720p, so fall back to its highest offered rung.
  const rungs = (await page.getByRole("menuitemradio").allInnerTexts())
    .map((text) => text.trim().split("\n")[0].trim())
    .filter((text) => /^\d+p$/.test(text));
  const height = rungs.includes("720p")
    ? "720"
    : String(Math.max(...rungs.map((text) => parseInt(text, 10))));
  const option = page.getByRole("menuitemradio", {
    name: new RegExp(`^${height}p`),
  });
  const before = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
  const transcode = page.waitForRequest(
    (r) => /\/stream\?/.test(r.url()) && r.url().includes("mode=transcode"),
  );
  await option.click();
  expect(new URL((await transcode).url()).searchParams.get("max_height")).toBe(
    height,
  );
  await expect
    .poll(() =>
      video.evaluate((v: HTMLVideoElement) => !v.paused && v.readyState >= 3),
    )
    .toBe(true);
  expect(
    await video.evaluate((v: HTMLVideoElement) => v.currentTime),
  ).toBeGreaterThanOrEqual(before - 1);
  await page
    .getByRole("button", { name: "Playback settings", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /^Quality:/ }).click();
  const direct = page.waitForRequest(
    (r) => /\/stream\?/.test(r.url()) && !r.url().includes("mode=transcode"),
  );
  await page.getByRole("menuitemradio", { name: /^Auto/ }).click();
  expect((await direct).url()).not.toContain("mode=transcode");
});

test("More like this lists the server's similar titles and a click opens that title", async ({
  page,
}) => {
  await login(page);
  const titleOf = async (q: string) =>
    (
      await (
        await page.request.get(`/api/v1/search?q=${encodeURIComponent(q)}`)
      ).json()
    ).titles[0];
  const items = [
    await titleOf("Quiet Orbit"),
    await titleOf("Before the Dawn"),
  ];
  await page.route("**/api/v1/items/*/similar*", (route) =>
    route.fulfill({ json: { items } }),
  );
  const sheet = await openSheet(page, "Afterlight");
  await expect(
    sheet.getByRole("heading", { name: "More like this", exact: true }),
  ).toBeVisible();
  const cards = sheet.locator(".similar-titles .title-card");
  await expect(cards.locator("h3")).toHaveText(items.map((t) => t.title));
  await cards.first().click();
  await expect(sheet.locator("h2")).toHaveText(items[0].title);
});

test("a failed similar lookup keeps the movie sheet open without an error", async ({
  page,
}) => {
  await login(page);
  await page.route("**/api/v1/items/*/similar*", (route) =>
    route.fulfill({ status: 500, json: { error: "Temporary test outage" } }),
  );
  const sheet = await openSheet(page, "Afterlight");
  await expect(
    sheet.getByRole("heading", { name: "Afterlight", exact: true }),
  ).toBeVisible();
  await expect(sheet.getByRole("alert")).toHaveCount(0);
  await expect(
    sheet.getByText(/failed|error|went wrong|could not/i),
  ).toHaveCount(0);
});

test("the Movies page fits phone and desktop widths and the genre filter applies", async ({
  page,
}) => {
  await login(page);
  await page.getByRole("tab", { name: "Movies", exact: true }).click();
  const grid = page.getByTestId("virtual-grid");
  await expect(grid).toHaveAttribute("data-total", "5200");
  for (const size of [
    { width: 390, height: 844 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(size);
    await expect(
      page.getByRole("heading", { name: "Movies", exact: true, level: 1 }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  // Every fixture movie carries both genres, so only a non-empty result is certain here.
  await page
    .getByRole("group", { name: "Genre", exact: true })
    .getByRole("button", { name: "Science Fiction", exact: true })
    .click();
  await expect
    .poll(async () => Number(await grid.getAttribute("data-total")))
    .toBeGreaterThan(0);
  expect(Number(await grid.getAttribute("data-total"))).toBeLessThanOrEqual(
    5200,
  );
});

test("player shortcuts do not throw, digit 5 seeks to the middle and ? opens help", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await login(page);
  const video = await openFilm(page);
  for (const key of ["f", "f", "m", "m", "ArrowUp"])
    await page.keyboard.press(key);
  // Half of the catalogued two minutes; the fixture file itself is a little shorter.
  await page.keyboard.press("5");
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(55);
  await page.keyboard.press("?");
  const help = page.getByRole("dialog");
  await expect(help).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);
  await expect(page.locator(".player")).toHaveCount(1);
  await expect(video).toBeAttached();
  expect(errors).toEqual([]);
});

test("the billboard title is not clipped on desktop sizes", async ({
  page,
}) => {
  await login(page);
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1280, height: 640 },
  ]) {
    await page.setViewportSize(size);
    const title = page.locator(".billboard h2").first();
    await expect(title).toBeVisible();
    expect(
      await title.evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
    ).toBe(true);
  }
});
