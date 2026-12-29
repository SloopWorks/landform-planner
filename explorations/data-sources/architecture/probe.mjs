// Offline characterization for the architecture review. Run as a separate Node 24 process.
// Report changes rather than freezing the old failure modes into passing tests.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { setImmediate as nextTurn } from "node:timers/promises";
import { build } from "esbuild";
import { chromium } from "playwright";
import { atlasControls } from "../../../landscape/atlas-controller.ts";
import {
  defaultsAtlas,
  initialize,
  loadClimate,
} from "../../../landscape/atlas.ts";
import { loadCrop } from "../../../landscape/atlas-crops.ts";
import { handleAtlasCrops } from "../../../worker/atlas-crops.ts";
import { handleAtlasVectors } from "../../../worker/atlas-vectors.ts";
import { study } from "../../../scripts/atlas-crops-frame.mjs";

import { snapshotSchema } from "../../../shared/schema.ts";
import { emptyEdits, emptyEvidence } from "../../../landscape/model.ts";
import { encodeStudy, decodeStudy } from "../../../landscape/offline-codec.ts";

const root = new URL("../../../", import.meta.url);
const origin = "https://planner.example";
const signal = new AbortController().signal;
const blocked = async () => {
  throw Error("This experiment does not allow network access.");
};
globalThis.fetch = blocked;

async function throttledHistory() {
  let attempts = 0,
    active = 0,
    peak = 0,
    first;
  globalThis.fetch = async (path, init) => {
    const result = await handleAtlasCrops(
      new Request(new URL(path, origin), init),
      async () => {
        attempts++;
        peak = Math.max(peak, ++active);
        await nextTurn();
        active--;
        return new Response(null, {
          status: 429,
          headers: { "Retry-After": "60" },
        });
      },
    );
    first ??= {
      status: result.status,
      retry: result.headers.get("Retry-After"),
    };
    return result;
  };
  try {
    await loadCrop("nlcd", study, signal);
  } catch (error) {
    if (!first) throw error;
  } finally {
    globalThis.fetch = blocked;
  }
  return { attempts, peak, first };
}

async function optionalLookup(stall) {
  const req = new Request(
    origin + "/api/atlas/vectors/hydrobasins?bbox=-80,35,-79.999,35.001",
  );
  // Simulate expiry without waiting 14 seconds. Keep a timer alive for Node's unref'd timeout.
  const timeout = AbortSignal.timeout;
  const guard = setTimeout(() => {
    throw Error("Vector probe exceeded its deadline.");
  }, 2500);
  AbortSignal.timeout = (ms) => timeout(ms === 14000 ? 50 : ms);
  let primary = false,
    optional = false;
  try {
    const result = await handleAtlasVectors(req, async (url, { signal }) => {
      if (String(url).includes("/wbd/")) {
        optional = true;
        if (stall)
          await new Promise((_, reject) => {
            signal.throwIfAborted();
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          });
        return new Response(null, { status: 503 });
      }
      primary = true;
      return Response.json({
        type: "FeatureCollection",
        features: [{ type: "Feature", properties: { FID: 1, HYBAS_ID: 123 } }],
      });
    });
    if (!primary || !optional)
      throw Error("Check the basin fixture and route.");
    const body = await result.json();
    return {
      status: result.status,
      primaryRows: body.records?.length ?? null,
      keys: Object.keys(body),
    };
  } finally {
    AbortSignal.timeout = timeout;
    clearTimeout(guard);
  }
}

async function incompleteClimate() {
  globalThis.fetch = async () =>
    Response.json({ id: "gridmet", credit: "Synthetic" });
  try {
    const result = await loadClimate("gridmet", study, signal);
    return { accepted: true, keys: Object.keys(result) };
  } catch {
    return { accepted: false };
  } finally {
    globalThis.fetch = blocked;
  }
}

async function cancelledImport() {
  const js = await readFile(
    new URL("assets/atlas-embeddings.js", root),
    "utf8",
  );
  const json = js.slice(js.indexOf("{"), js.lastIndexOf("}") + 1);
  globalThis.LandformEmbeddings = JSON.parse(json);
  globalThis.cancelAnimationFrame = () => {};
  const atlas = defaultsAtlas(false);
  initialize(atlas, study);
  const view = {
    demo: false,
    atlas,
    site: { boundary: study.boundary },
    transform: study,
  };
  const controls = atlasControls({
    state: () => view,
    active: () => true,
    render() {},
  });
  atlas.id = "alphaearth";
  const pack = atlas.pack,
    layer = atlas.layers.alphaearth;
  if (!pack || !layer) throw Error("Expected the published example.");
  const anchor = (atlas.anchor = [99, 88]);
  const delayed = Promise.withResolvers();
  controls.change({
    dataset: { atlas: "file" },
    files: [{ size: json.length, text: () => delayed.promise }],
  });
  if (!atlas.pending.includes(atlas.id))
    throw Error("Expected a pending import.");
  controls.click({
    target: { closest: () => ({ dataset: { atlas: "cancel" } }) },
  });
  delayed.resolve(json);
  await nextTurn();
  return {
    samePack: pack === atlas.pack,
    sameLayer: layer === atlas.layers.alphaearth,
    sameAnchor: anchor === atlas.anchor,
    pending: atlas.pending.length,
  };
}

function persistence() {
  // Compare field retention by the two codecs. There is no project upload.
  const elevations = Float32Array.of(0, 12, 24, -32768);
  const samples = Buffer.from(elevations.buffer).toString("base64");
  const dataset = {
    columns: 2,
    rows: 2,
    width: 160,
    height: 160,
    spacing: 80,
    elevations,
    localImport: true,
    crs: "Local",
    planningAllowed: false,
    minimumInterval: 5,
    dataPercent: 75,
    source: {
      name: "Synthetic",
      date: "2024",
      link: "https://example.org",
      accuracy: "unknown",
    },
    aerialDate: "2025",
    aerialCredit: "Synthetic",
    imageryCoverage: 0.5,
    imageryContributions: [{ date: "2025", percent: 50 }],
  };
  const site = {
    name: "Synthetic",
    location: "",
    boundary: [
      [0, 0],
      [160, 0],
      [160, 160],
      [0, 160],
    ],
  };
  const edits = emptyEdits();
  const settings = {
    bearing: 0,
    spacing: 90,
    grade: -0.5,
    guideSpacing: 25,
    guideCount: 2,
    maxCandidates: 4,
  };
  const project = snapshotSchema.parse({
    schemaVersion: 1,
    kind: "grid",
    site,
    edits,
    settings,
    grid: { ...dataset, samples },
    layers: {},
    surface: "relief",
    interval: 10,
    terrain: true,
    exaggeration: 1,
    line: {
      mode: "plan",
      grade: 0,
      gradePreference: -0.5,
      bearing: 0,
      start: null,
      destination: null,
      lineType: "level",
      direction: "both",
    },
  }).grid;
  const local = decodeStudy(
    encodeStudy({
      version: 1,
      site: { ...site, dataset },
      data: emptyEvidence(),
      settings,
      edits,
      maps: {},
      probe: [0, 0],
    }),
  ).site.dataset;
  const retained = (g) => ({
    samples:
      g.samples === samples ||
      (g.elevations instanceof Float32Array &&
        Buffer.from(g.elevations.buffer).toString("base64") === samples),
    acquisition: g.source.date === dataset.source.date,
    credit: g.aerialCredit === dataset.aerialCredit,
    coverage: g.imageryCoverage === dataset.imageryCoverage,
    contributors:
      JSON.stringify(g.imageryContributions) ===
      JSON.stringify(dataset.imageryContributions),
    link: g.source.link === dataset.source.link,
    accuracy: g.source.accuracy === dataset.source.accuracy,
  });
  return { snapshot: retained(project), offline: retained(local) };
}

async function layoutTiming() {
  // Build both variants in memory. Reuse the existing crossing calculation.
  const source = await readFile(
    new URL("landscape/atlas-crops-raster.ts", root),
    "utf8",
  );
  const start = source.indexOf("export function layout(");
  const end = source.indexOf("export type Layout", start);
  const trial = source
    .slice(start, end)
    .replace("function layout(", "function trial(")
    .replace(
      "for (let i = 0;",
      "let cuts: number[] = [], cursor = 0; for (let i = 0;",
    )
    .replace(
      "if (!inRing([x, y], boundary)) continue;",
      `
      if (!(i % columns)) { cuts = scanline(boundary, y); cursor = 0; }
      while (cursor < cuts.length && cuts[cursor] <= x) cursor++;
      if (!((cuts.length - cursor) % 2)) continue;
    `,
    );
  if (!trial.includes("scanline(") || !trial.includes("cursor = 0; for"))
    throw Error("Layout changed. Review the trial before comparing.");
  const bundle = await build({
    stdin: {
      contents:
        source + '\nimport { scanline } from "./terrain-model.ts";\n' + trial,
      loader: "ts",
      resolveDir: fileURLToPath(new URL("landscape/", root)),
    },
    bundle: true,
    minify: true,
    write: false,
    platform: "browser",
    globalName: "probeRaster",
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ offline: true });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const rows = await page.evaluate(() => {
      const regular = (vertices) =>
        Array.from({ length: vertices }, (_, i) => {
          const angle = (2 * Math.PI * i) / vertices;
          return [8000 * (1 + Math.cos(angle)), 8000 * (1 + Math.sin(angle))];
        });
      const ties = [
        [50, 50],
        [15950, 50],
        [15950, 15950],
        [8050, 7950],
        [50, 15950],
        [50, 50],
      ];
      return [
        regular(4),
        regular(256),
        regular(1024),
        ties,
        [...ties].reverse(),
      ].map((boundary, k) => {
        const frame = {
          left: 0,
          top: 0,
          width: 16000,
          height: 16000,
          boundary,
          toGeo: (x, y) => [x / 1e6, y / 1e6],
        };
        const { layout, trial } = window.probeRaster;
        const base = layout(frame, 30),
          fast = trial(frame, 30);
        const same = (a, b) =>
          a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
        const equal =
          same(base.positions, fast.positions) &&
          same(base.indices, fast.indices);
        const median = (fn) => {
          const times = Array.from({ length: 5 }, () => {
            const start = performance.now();
            fn(frame, 30);
            return performance.now() - start;
          });
          return Number(times.sort((a, b) => a - b)[2].toFixed(1));
        };
        return {
          shape: k < 3 ? "regular" : k === 3 ? "ties" : "reversed",
          vertices: boundary.length,
          cells: base.grid.rows * base.grid.columns,
          equal,
          medianMs: median(layout),
          trialMs: median(trial),
        };
      });
    });
    return { chromium: browser.version(), rows };
  } finally {
    await browser.close();
  }
}

console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      nlcd: await throttledHistory(),
      immediate: await optionalLookup(false),
      late: await optionalLookup(true),
      climate: await incompleteClimate(),
      cancelled: await cancelledImport(),
      persistence: persistence(),
      layout: await layoutTiming(),
    },
    null,
    2,
  ),
);
