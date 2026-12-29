// Run after npm run build. No servers or external responses. Pass a positive
// iteration count for a smoke test. Each iteration starts a fresh page/context.
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { writeArrayBuffer } from "geotiff";

const root = fileURLToPath(new URL("../", import.meta.url));
const origin = "https://planner.test";
const runs = Number(process.argv[2] ?? 10);
assert.ok(Number.isSafeInteger(runs) && runs > 0);
const round = (x) => Number(x.toFixed(2));
const summary = (samples) => {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return {
    n: sorted.length,
    median: round((sorted[mid] + sorted[sorted.length - 1 - mid]) / 2),
    p95: round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
    max: round(sorted.at(-1)),
  };
};

// Deliberately denser than the on-screen grid of the published example.
function syntheticRaster(url, year) {
  const [w, s, e, n] = url.searchParams.get("bbox").split(",").map(Number);
  const width = 160;
  const data = writeArrayBuffer(
    Uint8Array.from({ length: width ** 2 }, (_, i) => ((i + year) % 4 === 0 ? 41 : 81)),
    {
      width,
      height: width,
      BitsPerSample: [8],
      SampleFormat: [1],
      SamplesPerPixel: 1,
      PhotometricInterpretation: 1,
      ModelPixelScale: [(e - w) / width, (n - s) / width, 0],
      ModelTiepoint: [0, 0, 0, w, n, 0],
      GTModelTypeGeoKey: 2,
      GTRasterTypeGeoKey: 1,
      GeographicTypeGeoKey: 4326,
    },
  );
  return {
    body: Buffer.from(data),
    contentType: "image/tiff",
    headers: {
      "X-Landform-Annual-Year": String(year),
      "X-Landform-Annual-Item": String(year - 1980),
      "X-Landform-Annual-Release": "synthetic",
    },
  };
}

// Record start and completion in the page clock. Two animation frames give
// the browser a paint opportunity. They do not measure actual GPU presentation.
async function actionInPage([action, value]) {
  const el = (key) => document.querySelector('#landscape-tools .pa [data-atlas="' + key + '"]');
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const started = performance.now();
  let status;
  const active = () => !!el("cancel");
  const waitFor = async (fn) => {
    while (!fn()) {
      if (performance.now() - started > 30000) throw Error("Timed out measuring " + action);
      await frame();
    }
  };
  if (action === "coldYear" || action === "warmYear") {
    el("load:nlcd").click();
    if (!active()) throw Error("Expected pending year");
    await waitFor(() => !active() && el(action === "coldYear" ? "history" : "compare"));
  } else if (action === "stallHistory") {
    el("history").click();
    await waitFor(() => active() && document.querySelector(".pa [role=status]"));
    status = performance.now() - started;
    await waitFor(
      () =>
        active() && /3 of 41 verified years/.test(document.querySelector("#landscape-tools .pa").textContent),
    );
  } else if (action === "cancel") {
    el("cancel").click();
    await waitFor(() => !active());
  } else {
    const control = el(action.startsWith("date") ? "index" : "split");
    const drag = action.endsWith("Drag");
    if (drag) control.value = value;
    control.dispatchEvent(new Event(drag ? "input" : "change", { bubbles: true }));
    await waitFor(() =>
      document.querySelector(
        drag
          ? "#map foreignObject[data-landscape] canvas"
          : '#map image[data-landscape][href^="data:image/png"]',
      ),
    );
  }
  await frame();
  await frame();
  const end = performance.now();
  return { action, start: started, end, ms: end - started, status };
}

async function run(browser, viewport) {
  const page = await browser.newPage({ viewport, serviceWorkers: "block" });
  const gate = Promise.withResolvers();
  const errors = [],
    actions = [];
  let requests = 0,
    bytes = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(60000);
  await page.addInitScript(() => {
    window.tasks = [];
    new PerformanceObserver((entries) => {
      for (const { startTime, duration } of entries.getEntries()) window.tasks.push({ startTime, duration });
    }).observe({ type: "longtask", buffered: true });
  });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const file = url.pathname.slice(1) || "index.html";
    if (file === "api/v1/me")
      return route.fulfill({
        json: { access: "full", user: { id: "demo", name: "River", handle: "river", units: "imperial" } },
      });
    const match = /^api\/atlas\/crops\/nlcd\/(\d{4})$/.exec(file);
    if (match) {
      requests++;
      const year = Number(match[1]);
      if (![2022, 2023, 2025].includes(year)) {
        await gate.promise;
        return route.abort();
      }
      const result = syntheticRaster(url, year);
      bytes += result.body.length;
      return route.fulfill(result);
    }
    if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
      return route.fulfill({ path: join(root, file) });
    return route.abort();
  });
  try {
    const client = await page.context().newCDPSession(page);
    const gcHeap = async () => {
      await client.send("HeapProfiler.collectGarbage");
      return (await client.send("Runtime.getHeapUsage")).usedSize;
    };
    const capture = async (action, value) => {
      const before = { requests, bytes };
      const row = await page.evaluate(actionInPage, [action, value]);
      actions.push({ ...row, requests: requests - before.requests, bytes: bytes - before.bytes });
    };
    await page.goto(origin + "/#atlas");
    await page.locator("body:not([data-demo]) #ls-save:enabled").waitFor();
    if ((await page.locator("#view-map").getAttribute("aria-pressed")) !== "true")
      await page.locator("#view-map").click();
    const panel = page.locator("#landscape-tools .pa");
    const control = (key) => panel.locator('[data-atlas="' + key + '"]').first();
    await control("lens:field").click();
    await control("id").selectOption("nlcd");
    await control("nlcdYear").selectOption("2023");
    assert.equal(requests, 0);
    const base = await gcHeap();
    await capture("coldYear");
    await control("nlcdYear").selectOption("2025");
    await capture("warmYear");
    await control("compare").click();
    await capture("stallHistory");
    await capture("dividerDrag", "37");
    await capture("dividerCommit");
    assert.match(await page.locator("#atlas-caption").innerText(), /2023\s*\/\s*2025/);
    await capture("dateDrag", "0");
    await capture("dateCommit");
    await capture("cancel");
    gate.resolve();
    assert.match(await page.locator("#atlas-caption").innerText(), /2023\s*\/\s*2022/);
    assert.equal(await control("pin").locator("option").count(), 3);
    assert.equal(requests, 5);
    const retained = (await gcHeap()) - base;
    const tasks = await page.evaluate(() => window.tasks);
    for (const row of actions)
      row.longest = Math.max(
        0,
        ...tasks
          .filter((t) => t.startTime + t.duration > row.start && t.startTime < row.end)
          .map((t) => t.duration),
      );
    assert.deepEqual(errors, []);
    return { actions, retained };
  } finally {
    gate.resolve();
    await page.close();
  }
}

const browser = await chromium.launch({
  args: ["--disable-webgl", "--disable-gpu", "--disable-accelerated-2d-canvas"],
});
try {
  const results = [];
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 360, height: 800 },
  ]) {
    const rounds = [];
    for (let i = 0; i < runs; i++) {
      console.error(viewport.width, "round", i + 1, "of", runs);
      rounds.push(await run(browser, viewport));
    }
    const actions = Object.groupBy(
      rounds.flatMap((r) => r.actions),
      (r) => r.action,
    );
    results.push({
      viewport,
      retainedJsBytes: summary(rounds.map((r) => r.retained)),
      actions: Object.fromEntries(
        Object.entries(actions).map(([k, rows]) => [
          k,
          {
            ms: summary(rows.map((r) => r.ms)),
            longestTaskMs: summary(rows.map((r) => r.longest)),
            requests: summary(rows.map((r) => r.requests)),
            bodyBytes: summary(rows.map((r) => r.bytes)),
            ...(k === "stallHistory" ? { initialDomStatusMs: summary(rows.map((r) => r.status)) } : {}),
          },
        ]),
      ),
    });
  }
  console.log(
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        chromium: browser.version(),
        runs,
        method:
          "2D software map with WebGL disabled, synthetic hosted responses, no artificial CPU or device throttling. Viewport emulation only. Fresh context per round. First and next selected year in an already open Atlas. History holds two responses until cancellation and returns one additional year. Divider and date input and commit during the stall.",
        metrics:
          "Event through completion plus two animation frames, excluding startup and selectors. Initial pending status measures DOM update. Long tasks >=50 ms overlapping each action. Counts include started NLCD requests and delivered TIFF body bytes only. Retained JS heap delta across the full round after forced GC, excluding GPU memory.",
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
