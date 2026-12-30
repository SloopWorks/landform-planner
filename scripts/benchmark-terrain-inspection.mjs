import { chromium } from "playwright";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
if (!process.argv[3]) throw Error("Pass a built checkout and an external output directory");
const root = resolve(process.argv[2]),
  out = resolve(process.argv[3]);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--enable-precise-memory-info"],
});
const result = [];
try {
  for (const [key, width, height] of [
    ["desktop", 1440, 900],
    ["phone", 390, 844],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      hasTouch: key === "phone",
      deviceScaleFactor: 1,
      offline: true,
    });
    page.setDefaultTimeout(60000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      window.peak = 0;
      setInterval(() => {
        window.peak = Math.max(window.peak, performance.memory.usedJSHeapSize);
      }, 25);
    });
    await page.goto(pathToFileURL(join(root, "index.html")).href);
    const click = (id) => page.locator("#" + id).click();
    const settle = () =>
      page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now()))),
          ),
      );
    const ready = await settle();
    await click("layers-button");
    await click("hide-all-layers");
    await page.check("#layer-hillshade");
    await click("layers-button");
    const map = page.locator("#map"),
      canvas = page.locator("#terrain-3d");
    const stats = await map.evaluate(async (el) => {
      const img = new Image();
      img.src = el.querySelector('[data-layer="hillshade"] image').getAttribute("href");
      await img.decode();
      const d = window.LandformTransou;
      return {
        raster: [img.width, img.height],
        grid: [d.columns, d.rows, d.spacing],
        valid: d.elevations.filter((z) => z !== (d.noData ?? -32768)).length,
      };
    });
    const panels = {};
    async function snap(name, selector) {
      await settle();
      await selector.screenshot({ path: join(out, key + "-" + name + ".png"), animations: "disabled" });
    }
    const zoom = async (n) =>
      page.evaluate((n) => {
        const b = document.querySelector("#zoom-in");
        while (n-- && !b.disabled) b.click();
      }, n);
    await zoom(7);
    await snap("hillshade", map);
    panels.mapBox = await map.getAttribute("viewBox");
    await zoom(50);
    await snap("map-limit", map);
    panels.mapLimit = await map.getAttribute("viewBox");
    await click("fit-map");
    await click("view-terrain");
    await canvas.waitFor();
    await page.selectOption("#terrain-surface", "relief");
    await page.selectOption("#exaggeration", "2");
    await page.waitForFunction(() => document.querySelector("#terrain-3d").dataset.lodStatus === "overview");
    const info = () =>
      canvas.evaluate((c) => {
        const d = c.dataset;
        return {
          zoom: d.lodZoom,
          center: d.lodCenter,
          bounds: d.lodBounds,
          mesh: d.lodMeshSpacing,
          count: d.lodVertices,
          faces: d.lodTriangles,
          limit: d.lodZoomAtLimit,
          source: d.lodSourceSpacing,
          canvas: [c.width, c.height],
        };
      });
    panels.overview = await info();
    for (const [name, n] of [
      ["relief", 7],
      ["relief-limit", 50],
    ]) {
      const start = await page.evaluate(() => performance.now());
      await zoom(n);
      await page.waitForFunction((limit) => {
        const d = document.querySelector("#terrain-3d").dataset;
        return d.lodStatus === "local" && (!limit || d.lodZoomAtLimit === "true");
      }, n > 7);
      if (n > 7)
        await page.waitForFunction(
          () => document.querySelector("#terrain-3d").dataset.lodMeshSpacing === "3.125",
        );
      const t = await settle();
      panels[name] = { ...(await info()), settledMs: t - start };
      await snap(name, canvas);
    }
    const frames = await canvas.evaluate(async (c) => {
      const gl = c.getContext("webgl"),
        ext = gl.getExtension("WEBGL_debug_renderer_info"),
        renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      const times = [];
      for (let i = 0; i < 12; i++) {
        const start = performance.now();
        c.dispatchEvent(
          new KeyboardEvent("keydown", { key: i % 2 ? "ArrowLeft" : "ArrowRight", bubbles: true }),
        );
        await new Promise(requestAnimationFrame);
        times.push(performance.now() - start);
      }
      return { renderer, times };
    });
    await click("view-map");
    // Record just the horizontal positions actually stroked by the section.
    // Both builds use 44 / 6 CSS px gutters and the original outline bounds.
    await page.evaluate(() => {
      window.positions = new Set();
      const proto = CanvasRenderingContext2D.prototype;
      for (const method of ["moveTo", "lineTo", "stroke"]) {
        const original = proto[method];
        proto[method] = function (...args) {
          if (this.canvas.id === "ls-section") {
            if (method === "moveTo") this.fromEast = args[0];
            if (method === "lineTo") this.toEast = args[0];
            if (method === "stroke" && this.strokeStyle === "#dfe6dc") window.positions.clear();
            if (method === "stroke" && this.strokeStyle === "#865a32") {
              window.positions.add(this.fromEast);
              window.positions.add(this.toEast);
            }
          }
          return original.apply(this, args);
        };
      }
    });
    await click("atlas-landscape-tab");
    // Pending layers replace the entire panel, including its section canvas.
    await page.waitForSelector("#ls-save:enabled");
    const graph = page.locator("#ls-section");
    await graph.scrollIntoViewIfNeeded();
    await settle();
    await snap("section", graph);
    await graph.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await settle();
    await page.screenshot({ path: join(out, key + "-probe.png") });
    panels.section = await graph.evaluate((el) => ({ width: el.width, height: el.height, ...el.dataset }));
    const plot = await graph.evaluate((el) => {
      const d = window.LandformTransou;
      const left = Math.min(...d.studyArea.map((p) => p[0])),
        right = Math.max(...d.studyArea.map((p) => p[0]));
      const z = (x) => window.LandformTerrain.ground(x, d.address[1], d);
      const xs = [...window.positions]
        .map((px) => left + ((px - 44) / (el.clientWidth - 50)) * (right - left))
        .sort((a, b) => a - b);
      if (xs.length < 2) throw Error("No trace in Landscape");
      const observed = xs.map((x) => [x, z(x)]);
      const centers = Array.from({ length: d.columns }, (_, i) => (i + 0.5) * d.spacing).filter(
        (x) => x >= left && x < right,
      );
      const delta = [];
      // The old trace samples 257 positions and clips the east boundary.
      // Check the common domain, without extending that last segment.
      const common = centers.filter((x) => x <= right - (right - left) / 256 + 1e-7);
      for (const center of common) {
        const j = xs.findIndex((x) => x >= center - 1e-7);
        if (j < 0) throw Error("Missing east end of section");
        const value =
          Math.abs(center - xs[j]) < 1e-7
            ? z(xs[j])
            : z(xs[j - 1]) + ((z(xs[j]) - z(xs[j - 1])) * (center - xs[j - 1])) / (xs[j] - xs[j - 1]);
        delta.push(value - z(center));
      }
      const abs = delta.map(Math.abs).sort((a, b) => a - b);
      const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
      const chart = document.createElement("canvas");
      chart.width = 1200;
      chart.height = 460;
      const ctx = chart.getContext("2d");
      ctx.fillStyle = "#fbfaf4";
      ctx.fillRect(0, 0, 1200, 460);
      const x0 = 1812,
        x1 = 1992;
      const X = (x) => 96 + (1060 * (x - x0)) / (x1 - x0),
        Y = (y) => 390 - 40 * (y - 914);
      ctx.fillStyle = "#183f36";
      ctx.font = "bold 28px system-ui";
      ctx.fillText("Transou    /    West–east section", 40, 49);
      ctx.font = "18px system-ui";
      ctx.fillText(
        "Fixed scales   ·   DEM at the probe northing   ·   " + xs.length + " stations over the full section",
        40,
        83,
      );
      ctx.textAlign = "right";
      for (let y = 914; y <= 921; y++) {
        ctx.fillStyle = "#d8dfd8";
        ctx.fillRect(96, Y(y), 1060, 1);
        ctx.fillStyle = "#43564c";
        ctx.fillText(y + " ft", 82, Y(y) + 6);
      }
      ctx.textAlign = "center";
      for (let x = x0; x <= x1; x += 30) ctx.fillText(x - x0 + " ft", X(x), 427);
      ctx.beginPath();
      ctx.rect(96, 105, 1060, 290);
      ctx.clip();
      ctx.beginPath();
      for (const [x, h] of observed) ctx.lineTo(X(x), Y(h));
      ctx.strokeStyle = "#126b57";
      ctx.lineWidth = 4;
      ctx.stroke();
      for (const [x, h] of observed) {
        ctx.fillStyle = "#163b32";
        ctx.beginPath();
        ctx.arc(X(x), Y(h), 4.5, 0, 2 * Math.PI);
        ctx.fill();
      }
      return {
        png: chart.toDataURL(),
        stations: xs.length,
        centers: centers.length,
        supported: centers.filter((x) => x >= xs[0] - 1e-7 && x <= xs.at(-1) + 1e-7).length,
        checks: delta.length,
        bias: mean(delta),
        rmse: Math.sqrt(mean(delta.map((d) => d * d))),
        p95: abs[Math.ceil(abs.length * 0.95) - 1],
        max: abs.at(-1),
      };
    });
    const { png, ...profile } = plot;
    assert.equal(profile.centers, 644);
    assert.ok(profile.checks >= 640);
    assert.ok([256, 644].includes(profile.stations));
    if (profile.stations === 644) assert.ok(profile.max < 1e-6);
    await writeFile(join(out, key + "-profile.png"), Buffer.from(png.split(",")[1], "base64"));
    panels.profile = profile;
    const cost = await page.evaluate(() => ({
      peak: window.peak,
      network: performance.getEntriesByType("resource").filter((e) => /^https?:/.test(e.name)).length,
    }));
    assert.deepEqual(errors, []);
    assert.equal(cost.network, 0);
    const record = { key, browser: browser.version(), ready, stats, panels, frames, cost };
    result.push(record);
    console.log(JSON.stringify(record));
    await page.close();
  }
  await writeFile(join(out, "metrics.json"), JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
