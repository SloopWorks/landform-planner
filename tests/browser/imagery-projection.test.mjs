import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

test("Sentinel grid projection matches local centers and releases its worker on success, refusal or abort", { timeout: 20_000 }, async t => {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        export { projectedCenters } from "./landscape/imagery-projection.ts";
        export { makeArea, makeFrame } from "./live-terrain.mjs";
      `,
      resolveDir: fileURLToPath(new URL("../../", import.meta.url)),
    },
    bundle: true, write: false, format: "esm", target: "es2022",
  });
  const code = await readFile(new URL("../../dist/imagery-projection.js", import.meta.url));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, serviceWorkers: "block" });
  const origin = "https://projection.test", errors = [];
  let refuse = false;
  page.on("pageerror", e => errors.push(e.message));
  await page.context().route("**/*", route => {
    const url = route.request().url();
    if (url === origin + "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
    if (url === origin + "/probe.mjs") return route.fulfill({ contentType: "text/javascript", body: outputFiles[0].text });
    if (url === origin + "/imagery-projection.js")
      return refuse ? route.abort("blockedbyclient") : route.fulfill({ contentType: "text/javascript", body: code });
    errors.push(url);
    return route.abort();
  });
  await page.goto(origin);

  const run = options => page.evaluate(async ({ lat, lon, to = lon, cancel, columns = 79, rows = 61 }) => {
    const { makeFrame, makeArea, projectedCenters } = await import("/probe.mjs");
    const frame = makeFrame(makeArea({ lat, lon }), 2);
    const destination = makeArea({ lat, lon: to }), target = destination.epsg;
    const { epsg, west, north, east, south } = frame;
    const grid = { west, north, east, south, epsg, target, columns, rows };
    const Native = window.Worker, events = [];
    let delivered;
    // Observe the real compiled worker and its transferable result.
    window.Worker = class extends Native {
      constructor(url, options) {
        super(url, options);
        events.push(url, options?.type ?? "classic");
        this.addEventListener("message", e => { delivered = e.data; });
        this.addEventListener("error", () => events.push("error"));
      }
      postMessage(job, ...args) {
        const exact = Object.keys(job).length === 8 && Object.entries(grid).every(([k, v]) => job[k] === v);
        events.push(exact ? "geometry" : "unexpected payload");
        super.postMessage(job, ...args);
      }
      terminate() {
        events.push("terminate");
        super.terminate();
      }
    };
    try {
      const controller = new AbortController();
      const pending = projectedCenters(frame, target, columns, rows, controller.signal);
      if (cancel) {
        controller.abort();
        return { events, error: await pending.then(() => "resolved", e => e.name) };
      }
      const points = await pending;
      window.Worker = undefined;
      const local = await projectedCenters(frame, target, columns, rows);
      const dx = (east - west) / columns, dy = (north - south) / rows;
      // Also locate each center through the destination frame independently
      // so a shared axis, origin or half-cell error cannot pass by parity.
      let mismatch = -1;
      for (let j = 0; j < columns * rows; j++) {
        const x = west + (j % columns + .5) * dx, y = north - (Math.floor(j / columns) + .5) * dy;
        const [u, v] = epsg === target ? [x, y] : destination.toProjected(...frame.toGeographic(x, y));
        const i = 2 * j;
        if (points[i] !== local[i] || points[i + 1] !== local[i + 1] || points[i] !== u || points[i + 1] !== v) {
          mismatch = j;
          break;
        }
      }
      const complete = points instanceof Float64Array && points.length === 2 * columns * rows && local.length === points.length;
      return { events, complete, mismatch, transferred: points === delivered };
    } finally {
      window.Worker = Native;
    }
  }, options);

  const north = { lat: 43, lon: -78.001, to: -77.999 };
  const south = { lat: -32, lon: 179.999, to: -179.999 }; // Cross the antimeridian.
  const start = ["/imagery-projection.js", "classic", "geometry"];
  const local = { events: [], complete: true, mismatch: -1, transferred: false };
  const worker = { ...local, events: [...start, "terminate"], transferred: true };
  assert.deepEqual(await run(north), worker);
  assert.deepEqual(await run(south), worker);
  assert.deepEqual(await run({ ...north, to: north.lon }), local);
  assert.deepEqual(await run({ ...north, columns: 64, rows: 64 }), local);
  refuse = true;
  assert.deepEqual(await run(south), { ...local, events: [...start, "error", "terminate"] });
  refuse = false;
  assert.deepEqual(await run({ ...north, cancel: true }), { events: worker.events, error: "AbortError" });
  assert.deepEqual(errors, []);
});
