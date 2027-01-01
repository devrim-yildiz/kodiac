// AETHER measurement harness. Run against the isolated fixture server:
//   python3 scripts/spa-test-server.py &   (wait for "ready")
//   node web/tests/measure/aether-measure.mjs out.json
// Measures time to first frame, seek latency (direct and remux), remux first
// byte with and without a seek origin probe, and layout shift under a throttled
// network. Numbers describe the machine that ran this script, nothing else.
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";

const BASE = process.env.AETHER_BASE || "http://127.0.0.1:18197";
const out = process.argv[2] || "aether-measure.json";
const RUNS = Number(process.env.AETHER_RUNS || 5);
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
};
const round = (n) => (n == null ? null : Math.round(n * 10) / 10);
const summary = (values) => ({
  median_ms: round(median(values)),
  min_ms: round(Math.min(...values)),
  max_ms: round(Math.max(...values)),
  runs: values.map(round),
});

async function login(page) {
  await page.goto(BASE + "/");
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill("ui-test-password-only");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("tab", { name: "Movies", exact: true }).waitFor();
}
const observeShift = () => {
  window.__cls = { all: 0, scored: 0, count: 0 };
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      window.__cls.all += entry.value;
      window.__cls.count += 1;
      if (!entry.hadRecentInput) window.__cls.scored += entry.value;
    }
  }).observe({ type: "layout-shift", buffered: true });
};
const resetShift = (page) =>
  page.evaluate(() => (window.__cls = { all: 0, scored: 0, count: 0 }));
const readShift = async (page) => {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(1500);
  const value = await page.evaluate(() => window.__cls);
  return {
    cls: Math.round(value.scored * 10000) / 10000,
    cls_including_input: Math.round(value.all * 10000) / 10000,
    shifts: value.count,
  };
};

async function layoutShift(browser) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  await page.addInitScript(observeShift);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });
  const result = {};
  await login(page);
  result.home = await readShift(page);
  await resetShift(page);
  await page.getByRole("tab", { name: "Movies", exact: true }).click();
  await page.getByTestId("virtual-grid").waitFor();
  result.library = await readShift(page);
  await resetShift(page);
  await page.getByLabel("Search your library").fill("Afterlight");
  await page
    .getByRole("button", { name: "Details for Afterlight", exact: true })
    .click();
  await page.getByRole("dialog").waitFor();
  result.movie_detail = await readShift(page);
  await page.keyboard.press("Escape");
  await page.getByLabel("Clear search").click();
  await page.getByRole("tab", { name: "Series", exact: true }).click();
  await resetShift(page);
  await page
    .getByRole("button", { name: "Details for Northstar", exact: true })
    .click();
  await page.locator(".episode-row").first().waitFor();
  result.show_detail = await readShift(page);
  await context.close();
  return result;
}

const armFrame = (page) =>
  page.evaluate(() => {
    const video = document.querySelector("#persistent-video");
    window.__frame = null;
    const armed = performance.now();
    const check = (now, meta) => {
      if (
        window.__frameTarget == null ||
        Math.abs(meta.mediaTime - window.__frameTarget) < 3
      )
        window.__frame = {
          now: performance.now(),
          armed,
          mediaTime: meta.mediaTime,
        };
      else video.requestVideoFrameCallback(check);
    };
    video.requestVideoFrameCallback(check);
  });
const frame = async (page) => {
  await page.waitForFunction(() => window.__frame, null, { timeout: 30000 });
  return page.evaluate(() => window.__frame);
};

async function openSheet(page) {
  await page.getByLabel("Search your library").fill("Afterlight");
  await page
    .getByRole("button", { name: "Details for Afterlight", exact: true })
    .click();
  return page
    .getByRole("dialog")
    .getByRole("button", { name: /^(Play|Resume)$/, exact: true });
}
async function firstFrame(page) {
  const times = [];
  for (let run = 0; run < RUNS; run++) {
    const play = await openSheet(page);
    await play.waitFor();
    // A person rests on the button before pressing it; AETHER uses that pause.
    await play.hover();
    await page.waitForTimeout(450);
    await page.evaluate(() => {
      window.__frameTarget = null;
      window.__frame = null;
      window.__click = null;
      const video = document.querySelector("#persistent-video");
      addEventListener(
        "click",
        () => {
          window.__click = performance.now();
          video.requestVideoFrameCallback(() => {
            window.__frame = { now: performance.now() };
          });
        },
        { capture: true, once: true },
      );
    });
    await play.click();
    await page.waitForFunction(() => window.__frame, null, { timeout: 30000 });
    times.push(await page.evaluate(() => window.__frame.now - window.__click));
    await page
      .getByRole("button", { name: "Close player", exact: true })
      .click();
    await page.waitForTimeout(400);
    await page
      .getByLabel("Clear search")
      .click()
      .catch(() => {});
  }
  return summary(times);
}
async function seeks(page, targets) {
  const times = [];
  for (const target of targets) {
    await page.evaluate((t) => (window.__frameTarget = t), target);
    await armFrame(page);
    const started = await page.evaluate((t) => {
      const video = document.querySelector("#persistent-video");
      const now = performance.now();
      video.currentTime = t;
      return now;
    }, target);
    const result = await frame(page);
    times.push(result.now - started);
    await page.waitForTimeout(700);
  }
  return summary(times);
}
async function chooseRemux(page) {
  await page
    .getByRole("button", { name: "Playback settings", exact: true })
    .click();
  const advanced = page.getByRole("menuitem", { name: /Advanced/ });
  if (await advanced.count()) await advanced.click();
  else
    await page
      .getByRole("menuitem", { name: "Playback mode", exact: true })
      .click();
  await page.getByRole("menuitemradio", { name: /Remux/ }).click();
  await page.keyboard.press("Escape").catch(() => {});
  await page.waitForFunction(
    () => {
      const v = document.querySelector("#persistent-video");
      return v.src.startsWith("blob:") && !v.paused && v.readyState >= 3;
    },
    null,
    { timeout: 30000 },
  );
}
async function firstByte(page, start) {
  const times = [];
  for (let run = 0; run < RUNS; run++)
    times.push(
      await page.evaluate(async (s) => {
        const controller = new AbortController();
        const began = performance.now();
        const response = await fetch(
          `/api/v1/items/movie-0000/stream?mode=remux&start_seconds=${s}`,
          { signal: controller.signal, credentials: "same-origin" },
        );
        const reader = response.body.getReader();
        await reader.read();
        const elapsed = performance.now() - began;
        controller.abort();
        await new Promise((r) => setTimeout(r, 300));
        return elapsed;
      }, start),
    );
  return summary(times);
}

const browser = await chromium.launch(
  process.env.AETHER_CHROMIUM
    ? { executablePath: process.env.AETHER_CHROMIUM }
    : {},
);
const results = {
  base: BASE,
  runs: RUNS,
  measured_at: new Date().toISOString(),
};
results.layout_shift = await layoutShift(browser);
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
});
const page = await context.newPage();
await login(page);
await page.getByRole("tab", { name: "Movies", exact: true }).click();
results.time_to_first_frame = await firstFrame(page);
// The same flow over a home-network-like link: 150 ms round trip, 20 Mbit/s.
const slow = await context.newCDPSession(page);
await slow.send("Network.enable");
await slow.send("Network.emulateNetworkConditions", {
  offline: false,
  latency: 150,
  downloadThroughput: (20 * 1024 * 1024) / 8,
  uploadThroughput: (5 * 1024 * 1024) / 8,
});
results.time_to_first_frame_150ms_rtt = await firstFrame(page);
await slow.send("Network.emulateNetworkConditions", {
  offline: false,
  latency: 0,
  downloadThroughput: -1,
  uploadThroughput: -1,
});
const play = await openSheet(page);
await play.click();
await page.waitForFunction(() => {
  const v = document.querySelector("#persistent-video");
  return !v.paused && v.currentTime > 0 && v.readyState >= 3;
});
results.seek_direct = await seeks(page, [40, 70, 20, 55, 30].slice(0, RUNS));
await chooseRemux(page);
results.seek_remux = await seeks(page, [60, 15, 75, 35, 50].slice(0, RUNS));
await page.getByRole("button", { name: "Close player", exact: true }).click();
await page.waitForTimeout(800);
results.remux_first_byte_start_0 = await firstByte(page, 0);
results.remux_first_byte_start_45 = await firstByte(page, 45);
results.remux_origin_probe_cost_ms = round(
  results.remux_first_byte_start_45.median_ms -
    results.remux_first_byte_start_0.median_ms,
);
await browser.close();
writeFileSync(out, JSON.stringify(results, null, 2) + "\n");
console.log(JSON.stringify(results, null, 2));
