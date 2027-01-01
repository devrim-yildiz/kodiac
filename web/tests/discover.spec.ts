import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { choose } from "./select";

async function login(page: Page) {
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill("ui-test-password-only");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "admin", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "Discover", exact: true }),
  ).toBeVisible();
}
const found = (n: number, title: string) => ({
  tmdb_id: n,
  kind: "movie",
  title,
  year: 2026,
  overview: "Somebody has to go.",
  rating: 7.4,
  poster: null,
  backdrop: null,
  library_id: null,
  wished: false,
});

test("Discover loads more, narrows and keeps a shared wish list", async ({
  page,
}) => {
  const asked: URLSearchParams[] = [];
  // TMDB itself is not part of this test; the wishes are the server's own.
  await page.route("**/api/v1/discover?**", (route) => {
    const q = new URL(route.request().url()).searchParams;
    asked.push(q);
    const first = (Number(q.get("page")) - 1) * 20 + 1;
    return route.fulfill({
      json: {
        items: Array.from({ length: 20 }, (_, n) =>
          found(first + n, `Outside ${first + n}`),
        ),
        pages: 3,
      },
    });
  });
  await page.route("**/api/v1/discover/movie/*", (route) =>
    route.fulfill({
      json: {
        ...found(2, "Outside 2"),
        genres: ["Drama"],
        cast: ["Somebody"],
        runtime_minutes: 101,
        seasons: null,
        trailer_key: null,
      },
    }),
  );
  await login(page);
  await page.getByRole("tab", { name: "Discover", exact: true }).click();
  await expect(page.locator(".find-card").first()).toContainText("Outside 1");
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expect.poll(() => page.locator(".find-card").count()).toBe(60);
  await page.evaluate(() => scrollTo(0, 0));
  await choose(page, "Genre", "Comedy");
  await expect
    .poll(() => asked.some((q) => q.get("genre") === "35"))
    .toBe(true);
  await page
    .getByRole("button", { name: "Details for Outside 2", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText("101 min");
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" && r.url().endsWith("/wishes/movie/2"),
  );
  // Without a TMDB key the server cannot look the title up; both answers must be shown well.
  await page.getByRole("button", { name: "Add to wish list" }).click();
  if ((await saved).ok()) {
    await page.getByRole("button", { name: "Remove from wish list" }).click();
    await expect(
      page.getByRole("button", { name: "Add to wish list" }),
    ).toBeVisible();
  } else await expect(page.getByRole("alert").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Wish list/ }).click();
  await expect(page.getByText("No wishes yet")).toBeVisible();
});

test("a thumb stays pressed and a character becomes the profile picture", async ({
  page,
}) => {
  await login(page);
  await page.getByRole("tab", { name: "Movies", exact: true }).click();
  await page.getByLabel("Search your library").fill("Afterlight");
  await page
    .getByRole("button", { name: "Details for Afterlight", exact: true })
    .click();
  const like = page
    .getByRole("dialog")
    .getByRole("button", { name: /like/i, pressed: false })
    .last();
  const name = await like.getAttribute("aria-label");
  await like.click();
  const pressed = page
    .getByRole("dialog")
    .locator('[aria-pressed="true"][aria-label]');
  await expect(pressed.first()).toBeVisible();
  // The home data reloads in the background; that once cleared the thumb again.
  await page.evaluate(() => window.dispatchEvent(new Event("history-changed")));
  await page.waitForTimeout(1200);
  await expect(pressed.first(), name || "").toBeVisible();
  await pressed.first().click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Profile:/ }).click();
  await page.getByRole("menuitem", { name: "Edit profile" }).click();
  await page.getByRole("button", { name: "Fox", exact: true }).click();
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.locator(".profile-trigger img")).toHaveAttribute(
    "src",
    "/avatars/fox.svg",
  );
  await page.getByRole("button", { name: /^Profile:/ }).click();
  await page.getByRole("menuitem", { name: "Edit profile" }).click();
  await page.getByRole("button", { name: "First letter of the name" }).click();
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.locator(".profile-trigger img")).toHaveCount(0);
});
