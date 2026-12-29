// Run after npm run build. Optionally supply a built reference checkout as argv[2].
// All HTTP responses are synthetic or local. One page per trial, no live providers.
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { build } from "esbuild";
import { writeArrayBuffer } from "geotiff";

const root = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL("../../../", import.meta.url));
const runs = Number(process.argv[3] ?? 3);
assert.ok(Number.isSafeInteger(runs) && runs > 0 && runs <= 30);
const origin = "https://terrain.test";
const bundle = await build({
  entryPoints: [join(root, "live-terrain.mjs")],
  format: "esm",
  bundle: true,
  platform: "browser",
  target: "es2022",
  write: false,
});
const candidates = {
  version: 1,
  ids: [18, 19],
  survey: "Example_2022",
  date: "2022-05-01",
};

function elevation(params, adjacent) {
  const width = +params.get("columns"),
    height = +params.get("rows");
  const west = +params.get("west"),
    north = +params.get("north");
  const id = Number(params.get("sourceIds"));
  assert.ok(!id || (adjacent && candidates.ids.includes(id)));
  const step = (+params.get("east") - west) / width;
  assert.equal(step, 2);
  const z = Float32Array.from({ length: width * height }, (_, i) => {
    if (!id) return 100;
    if (i % width < Math.floor(width / 2) !== (id === 18)) return -32768;
    return id === 18 ? 100.2 : 100.3;
  });
  const body = writeArrayBuffer(z, {
    width,
    height,
    BitsPerSample: [32],
    SampleFormat: [3],
    ProjectedCSTypeGeoKey: 32617,
    ModelPixelScale: [step, step, 0],
    ModelTiepoint: [0, 0, 0, west, north, 0],
    GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 1,
  });
  return {
    body: Buffer.from(body),
    contentType: "image/tiff",
    headers: {
      "X-Terrain-Units": "m",
      "X-Terrain-Quality": adjacent ? "reconnaissance" : "bare-earth",
      "X-Terrain-Native-Meters": id ? "1" : adjacent ? "10" : "2",
      "X-Terrain-Vertical-Datum": "NAVD88",
      "X-Raster-Source-Ids": String(id || 42),
      ...(id
        ? {
            "X-Terrain-Survey": candidates.survey,
            "X-Acquisition-Date": candidates.date,
          }
        : adjacent
          ? { "X-Terrain-Candidates": JSON.stringify(candidates) }
          : {}),
    },
  };
}

async function run(browser, width, adjacent) {
  const page = await browser.newPage({ viewport: { width, height: 820 } });
  const errors = [];
  let peak = 0,
    requests = 0,
    bytes = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem(
      "landform-last-atlas-view:river",
      JSON.stringify({
        kind: "live",
        input: { name: "Synthetic field", lat: 36.16849, lon: -80.36104 },
      }),
    );
    localStorage.setItem(
      "landform-atlas-layers",
      JSON.stringify({ aerial: true, terrainSurface: "aerial" }),
    );
    const request = window.fetch;
    window.photos = 0;
    window.bytes = 0;
    window.fetch = async (input, init) => {
      const url = new URL(input, location.href);
      if (url.pathname !== "/api/us/imagery") return request(input, init);
      window.photos++;
      window.terrain = performance.now();
      if (
        document.querySelector("#site-title").textContent !==
          "Synthetic field" ||
        document.querySelector("#zoom-in").disabled
      )
        throw Error("Study is not ready at imagery start");
      const canvas = document.createElement("canvas");
      canvas.width = Number(url.searchParams.get("columns"));
      canvas.height = Number(url.searchParams.get("rows"));
      const paint = canvas.getContext("2d");
      paint.fillStyle = "#405230";
      paint.fillRect(0, 0, canvas.width, canvas.height);
      const body = await new Promise((resolve) => canvas.toBlob(resolve));
      window.bytes += body.size;
      return new Response(body, {
        headers: {
          "Content-Type": "image/png",
          "X-Imagery-Credit": "Synthetic aerial",
          "X-Acquisition-Date": "2025-06-03",
        },
      });
    };
  });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const file = url.pathname.slice(1) || "index.html";
    if (url.origin === origin) {
      if (file === "api/v1/me")
        return route.fulfill({
          json: {
            access: "full",
            user: {
              id: "river",
              name: "River",
              handle: "river",
              units: "imperial",
            },
          },
        });
      if (file === "api/us/elevation") {
        requests++;
        const response = elevation(url.searchParams, adjacent);
        bytes += response.body.byteLength;
        return route.fulfill(response);
      }
      if (file === "live-terrain.mjs")
        return route.fulfill({
          body: Buffer.from(bundle.outputFiles[0].contents),
          contentType: "text/javascript",
        });
      if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
        return route.fulfill({ path: join(root, file) });
    }
    errors.push("Unexpected request");
    return route.abort();
  });
  const client = await page.context().newCDPSession(page);
  const sample = async () => {
    const { usedSize } = await client.send("Runtime.getHeapUsage");
    peak = Math.max(peak, usedSize);
  };
  const timer = setInterval(() => sample().catch(() => {}), 20);
  try {
    await page.goto(origin);
    await page.waitForFunction(
      () => window.bytes && !document.querySelector("#layer-aerial").disabled,
    );
    const result = await page.evaluate(async () => {
      const imagery = performance.now();
      const map = document.querySelector("#map");
      const before = map.getAttribute("viewBox");
      document.querySelector("#zoom-in").click();
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      if (before === map.getAttribute("viewBox"))
        throw Error("Zoom did not update the map");
      return {
        terrain: window.terrain,
        imagery,
        zoom: performance.now() - imagery,
        photos: window.photos,
        size: window.bytes,
        study: document.querySelector("#site-type").textContent,
      };
    });
    await sample();
    assert.deepEqual(errors, []);
    assert.equal(result.photos, 1);
    assert.equal(
      result.study,
      adjacent && requests === 1 ? "Terrain overview" : "Bare-earth study area",
    );
    const ms = (x) => Number(x.toFixed(1));
    return {
      width,
      adjacent,
      terrainMs: ms(result.terrain),
      imageryMs: ms(result.imagery),
      zoomMs: ms(result.zoom),
      requests: requests + result.photos,
      bodyBytes: bytes + result.size,
      peakJsBytes: peak,
      study: result.study,
    };
  } finally {
    clearInterval(timer);
    await page.close();
  }
}

const browser = await chromium.launch({
  args: ["--disable-webgl", "--disable-gpu", "--disable-accelerated-2d-canvas"],
});
try {
  console.log(
    JSON.stringify({
      node: process.version,
      chromium: browser.version(),
      runs,
    }),
  );
  for (let i = 0; i < runs; i++)
    for (const width of [1280, 375])
      for (const adjacent of [false, true])
        console.log(JSON.stringify(await run(browser, width, adjacent)));
} finally {
  await browser.close();
}
