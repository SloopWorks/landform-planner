// Build the target checkout first. Defaults to three fresh contexts per viewport.
// node scripts/benchmark-imagery.mjs [--root CHECKOUT] [--iterations 3]
//   [--json /outside/result.json] [--screenshots /outside/views]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { observe } from "./imagery-benchmark/observer.mjs";

const { values: options } = parseArgs({
  options: {
    root: { type: "string" },
    iterations: { type: "string", default: "3" },
    json: { type: "string" },
    screenshots: { type: "string" },
  },
});
const root = resolve(options.root ?? fileURLToPath(new URL("../", import.meta.url)), "dist");
const iterations = Number(options.iterations);
assert(Number.isSafeInteger(iterations) && iterations >= 1 && iterations <= 30);
const origin = "https://transou.test";
const tilePath = /^assets\/transou-detail\/(?:0\.5|1|2)\/\d+-\d+\.jpg$/;
const staticPath = /^(?:assets\/(?:vendor-field\/)?)?[\w-]+\.(?:html|css|m?js|jpg|png|svg|txt)$/;
const viewports = [
  { width: 1366, height: 860 },
  { width: 375, height: 812 },
];

// Follow real directories, including linked worktrees. Never write a capture through a symlink.
async function external(folder) {
  const path = await realpath(folder);
  for (let dir = path; dir !== dirname(dir); dir = dirname(dir)) {
    if (await lstat(join(dir, ".git")).catch(() => null)) throw Error("Choose an output outside Git");
  }
  return path;
}
async function save(path, bytes) {
  if ((await lstat(path).catch(() => null))?.isSymbolicLink()) throw Error("Output cannot be a symlink");
  await writeFile(path, bytes);
}
if (options.json) await external(dirname(options.json));
if (options.screenshots) {
  await external(dirname(resolve(options.screenshots)));
  await mkdir(options.screenshots, { recursive: true });
  await external(options.screenshots);
}

async function digest(files) {
  const hash = createHash("sha256");
  for (const file of files) hash.update(file).update(await readFile(join(root, file)));
  return hash.digest("hex");
}
const tiles = (await readdir(join(root, "assets/transou-detail"), { recursive: true }))
  .map((file) => "assets/transou-detail/" + file)
  .filter((file) => tilePath.test(file))
  .sort();
assert(tiles.length > 0);
const assets = [
  "assets/transou-terrain.js",
  "assets/transou-aerial.jpg",
  "assets/aerial-textures.js",
  ...tiles,
];
const app = ["index.html", "app.js", "graphics.js", "terrain.js", "terrain-detail.js", "terrain3d.js", "assets/vendor-field/landscape.js"];
const build = { fixtureSha256: await digest(assets), appSha256: await digest(app) };
const credits = JSON.parse(await readFile(join(root, "assets/credits.json"), "utf8")).find(
  (x) => x.file === "transou-aerial.jpg",
);
assert.equal(credits.nativePixelSizeFeet, 0.5);

async function trial(browser, viewport, capture) {
  const context = await browser.newContext({
    viewport,
    hasTouch: viewport.width === 375,
    offline: true,
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  const totals = { requests: 0, bodyBytes: 0, overviewBytes: 0, embeddedTextureScriptBytes: 0, blocked: 0 };
  let detailReads = 0,
    detailBytes = 0,
    active = 0,
    peakReads = 0,
    errors = 0;
  page.on("pageerror", () => errors++);
  await context.routeWebSocket("**/*", (socket) => socket.close());
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const file = url.pathname.slice(1) || "index.html";
    const tile = tilePath.test(file);
    if (url.origin !== origin || route.request().method() !== "GET" || !(staticPath.test(file) || tile)) {
      totals.blocked++;
      if (url.origin !== origin || !["api/v1/me", "feedback/releases"].includes(file)) errors++;
      return route.abort();
    }
    const path = join(root, file);
    const entry = await stat(path).catch(() => null);
    if (!entry?.isFile()) {
      totals.blocked++;
      errors++;
      return route.abort();
    }
    if (tile) {
      detailReads++;
      peakReads = Math.max(peakReads, ++active);
    }
    try {
      await route.fulfill({ path });
      totals.requests++;
      totals.bodyBytes += entry.size;
      if (tile) detailBytes += entry.size;
      if (file === "assets/transou-aerial.jpg") totals.overviewBytes += entry.size;
      if (file === "assets/aerial-textures.js") totals.embeddedTextureScriptBytes += entry.size;
    } finally {
      if (tile) active--;
    }
  });
  const client = await context.newCDPSession(page);
  let peakHeapBytes = 0,
    sampling = false;
  const sample = async () => {
    if (sampling) return;
    sampling = true;
    try {
      const { usedSize } = await client.send("Runtime.getHeapUsage");
      peakHeapBytes = Math.max(peakHeapBytes, usedSize);
    } finally {
      sampling = false;
    }
  };
  const timer = setInterval(() => sample().catch(() => {}), 20);
  const screenshot = async (name) => {
    // Force the same compositor work between phases even without a screenshot directory.
    const png = await page.screenshot();
    if (capture) await save(join(capture, "transou-" + viewport.width + "-" + name + ".png"), png);
  };
  async function measure(map) {
    peakReads = 0;
    const overview = await page.evaluate((flat) => window.imageryBenchmark.overview(flat), map);
    if (map) await screenshot("overview");
    const detail = await page.evaluate((flat) => window.imageryBenchmark.zoom(flat), map);
    assert.equal(active, 0);
    assert(peakReads <= 4 && detail.maxTileEdge > 0 && detail.maxTileEdge <= 1024);
    assert(Math.max(detail.width, detail.height) <= 2048);
    assert(Math.abs(Math.max(credits.nativePixelSizeFeet, detail.pitchFeet) - detail.reportedFeet) < 0.001);
    await sample();
    return { ...overview, ...detail, detailReads, detailBytes, peakReads, peakHeapBytes };
  }
  try {
    await page.addInitScript(observe);
    await page.goto(origin);
    const map = await measure(true);
    await screenshot("map");
    const terrain = await measure(false);
    clearInterval(timer);
    const round = { map, terrain, peakHeapBytes, transfers: { ...totals } };
    await screenshot("terrain");
    const swiftshader = await page.evaluate(() => {
      const gl = document.getElementById("terrain-3d").getContext("webgl");
      return /SwiftShader/.test(
        gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL),
      );
    });
    assert(swiftshader);
    Object.assign(terrain, await page.evaluate(() => window.imageryBenchmark.controls(false)));
    round.cancellation = await page.evaluate(() => window.imageryBenchmark.cancel());
    Object.assign(map, await page.evaluate(() => window.imageryBenchmark.controls(true)));
    assert.equal(errors, 0);
    return round;
  } finally {
    clearInterval(timer);
    await context.close();
  }
}

function summary(rows) {
  const timing = {};
  for (const key of Object.keys(rows[0]).filter((key) => key.endsWith("Ms"))) {
    const sorted = rows.map((row) => row[key]).sort((a, b) => a - b);
    const i = Math.floor(sorted.length / 2);
    timing[key] = { min: sorted[0], median: (sorted[i] + sorted.at(-1 - i)) / 2, max: sorted.at(-1) };
  }
  return timing;
}

const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const results = [];
  for (const viewport of viewports) {
    const rounds = [];
    for (let i = 0; i < iterations; i++) {
      console.error(viewport.width, "round", i + 1, "of", iterations);
      rounds.push(await trial(browser, viewport, i === 0 && options.screenshots));
    }
    const timings = Object.fromEntries(
      ["map", "terrain", "cancellation"].map((key) => [key, summary(rounds.map((r) => r[key]))]),
    );
    results.push({ viewport, timings, rounds });
  }
  const report = {
    ...build,
    node: process.version,
    chromium: browser.version(),
    platform: process.platform,
    arch: process.arch,
    fixture: {
      name: "Published Transou",
      acquisition: null,
      tileDate: "2026-02-28",
      timingEvidence: "Date from the published tile identifiers. Point exposure day unverified.",
      nativeFeet: credits.nativePixelSizeFeet,
      overview: credits.dimensions,
    },
    method: [
      "Local packaged files only. New Chromium context at DPR 1 per trial, touch on phone, SwiftShader, no throttling or paid provider. No field accuracy or device timing inferred.",
      "Overview from layer or view activation. Navigation includes startup. Seven Map or eight 3D zoom clicks in one turn. First and finest include decode or draw and a paint opportunity. 250 ms quiet confirmation excluded. Control timings use one click or keyboard pan and two frames after both main views. Handler timings end at dispatch return.",
      "Cumulative packaged detail JPEG requests and body bytes through each view. Peak concurrent intercepted detail responses within that view. Total transfers include other packaged files, excluding headers and extra control and stale response probes.",
      "Peak JS heap sampled via CDP every 20 ms. Short peaks and external backing stores can be missed. Separately report observed tile bitmap lifetime peak, sum of maximum touched canvas sizes assuming no release, and output size. RGBA equivalents at four bytes per pixel overlap. Native decoder and GPU allocations unknown.",
      "Hold a completed 3D result through a rapid zoom and reset, then require abort, release and zero stale uploads.",
    ],
    results,
  };
  const json = JSON.stringify(report, (_, v) => (typeof v === "number" ? Number(v.toFixed(5)) : v), 2) + "\n";
  if (options.json) await save(options.json, json);
  else process.stdout.write(json);
} finally {
  await browser.close();
}
