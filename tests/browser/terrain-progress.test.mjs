import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { build } from "esbuild";
import { writeArrayBuffer } from "geotiff";
import { makeArea, makeFrame } from "../../live-terrain.mjs";
import { openImagery } from "../fixtures/imagery-browser.mjs";

const origin = "https://terrain.test";
let browser, terrain;
before(async () => {
  // The application scripts come from the checkout just like other browser tests.
  // Its dynamically imported live module needs the browser's bundled dependencies.
  const result = await build({ entryPoints: [fileURLToPath(new URL("../../live-terrain.mjs", import.meta.url))],
    format: "esm", bundle: true, platform: "browser", target: "es2022", write: false });
  terrain = result.outputFiles[0].contents;
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-accelerated-2d-canvas"] });
});
after(() => browser?.close());

function sendRange(route, buffer) {
  const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range);
  const last = Math.min(+end, buffer.byteLength - 1);
  return route.fulfill({ status: 206, body: Buffer.from(buffer.slice(+start, last + 1)), contentType: "image/tiff",
    headers: { "Content-Range": "bytes " + start + "-" + last + "/" + buffer.byteLength } });
}

async function setup(t, width, satellite, fine = false) {
  let originX, originY;
  const page = await browser.newPage({ viewport: { width, height: 820 }, offline: true, serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  // Use a separate international study for a stored satellite overview.
  // A USGS 404 no longer sends a US study to an additional provider.
  const location = satellite ? {lat:8.4,lon:-80.35} : {lat:36.16849,lon:-80.36104};
  // A long strip needs finer Sentinel samples on zoom. Keep the two
  // small fixture rasters centered in it instead of growing either file.
  if (satellite?.wide) location.boundary = [[
    [-80.39, 8.398], [-80.31, 8.398], [-80.31, 8.402], [-80.39, 8.402],
  ]];
  await page.addInitScript(({coords,international}) => {
    localStorage.setItem("landform-last-atlas-view:river", JSON.stringify({
      kind: "live", input: { name: "Synthetic field", ...coords },
    }));
    localStorage.setItem("landform-atlas-layers", JSON.stringify({ aerial: true, terrainSurface: "aerial" }));
    // The test controls the optional response while the software renderer
    // initializes. Keep real navigation and study cancellation signals.
    const deadline = AbortSignal.timeout.bind(AbortSignal);
    // The first catalog lookup is intentionally held until the test releases
    // it. Count the normal 12 s deadline again for subsequent user searches.
    AbortSignal.timeout = ms => ms === 10000 || ms === 35000 ||
      (ms === 12000 && international && !window.releaseImagery)
      ? new AbortController().signal : deadline(ms);
    const request = window.fetch;
    window.fetch = async (input, init) => {
      const url = new URL(input, location.href);
      if (international && !window.releaseImagery && url.pathname === "/api/remote/earth") {
        await new Promise(resolve => { window.releaseImagery = resolve; });
        return request(input, init);
      }
      if (international || url.pathname !== "/api/us/imagery") return request(input, init);
      window.heldSignal = init.signal;
      const status = await new Promise(resolve => { window.releaseImagery = resolve; });
      if (status !== 200) return new Response(null, { status });
      const canvas = document.createElement("canvas");
      canvas.width = Number(url.searchParams.get("columns"));
      canvas.height = Number(url.searchParams.get("rows"));
      const paint = canvas.getContext("2d");
      paint.fillStyle = "#405230";
      paint.fillRect(0, 0, canvas.width, canvas.height);
      const body = await new Promise(resolve => canvas.toBlob(resolve));
      return new Response(body, { headers: { "Content-Type": "image/png", "X-Imagery-Credit": "Synthetic aerial",
        "X-Imagery-Alternative": JSON.stringify({version:1,date:"2026-01-23",native:1}),
        "X-Acquisition-Date": "2025-06-03" } });
    };
  }, {coords:location,international:Boolean(satellite)});
  await page.context().route(/^https?:/, async route => {
    const url = new URL(route.request().url());
    const file = url.pathname.slice(1) || "index.html";
    if (url.origin === origin) {
      if (satellite && /^api\/(?:remote\/(?:planet|soilgrids|hihydro)|soils\/|geology\/|cover\/)/.test(file))
        return route.fulfill({status:404});
      if (file === "feedback/releases") return route.fulfill({status:503,json:{}});
      if (file === "api/v1/me") return route.fulfill({
        json: { access: "full", user: { id: "river", name: "River", handle: "river", units: "imperial" } },
      });
      if (satellite && file === "api/remote/gem") {
        const frame = makeFrame(makeArea(location),15);
        originX = satellite.wide ? (frame.west + frame.east) / 2 - 480 : frame.west;
        originY = satellite.wide ? (frame.south + frame.north) / 2 + 480 : frame.north;
        const body=writeArrayBuffer(new Uint8Array(frame.columns*frame.rows).fill(105), {
          width:frame.columns, height:frame.rows, GTModelTypeGeoKey:1, GTRasterTypeGeoKey:1,
          ProjectedCSTypeGeoKey:32617, ModelTiepoint:[0,0,0,frame.west,frame.north,0], ModelPixelScale:[15,15,0],
        });
        return sendRange(route, body);
      }
      if (file === "api/us/elevation") {
        const p = url.searchParams;
        const west = +p.get("west"), north = +p.get("north"), width = +p.get("columns"), height = +p.get("rows");
        originX = west; originY = north;
        const step = (+p.get("east") - west) / width;
        const body = writeArrayBuffer(new Uint8Array(width * height).fill(105), {
          width, height, ProjectedCSTypeGeoKey: 32617, ModelTiepoint: [0, 0, 0, west, north, 0],
          ModelPixelScale: [step, step, 0],
        });
        return route.fulfill({ body: Buffer.from(body), contentType: "image/tiff",
          headers: { "X-Terrain-Quality": "bare-earth", "X-Terrain-Native-Meters": fine ? "1" : "2",
            ...(fine && { "X-Terrain-Units": "m", "X-Terrain-Vertical-Datum": "NAVD88", "X-Raster-Source-Ids": "51" }) } });
      }
      if (satellite && (file === "api/remote/earth" || file.startsWith("api/global/sentinel/")))
        return satellite.route(route, file, originX, originY);
      if (file === "live-terrain.mjs") return route.fulfill({ body: Buffer.from(terrain), contentType: "text/javascript" });
      if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
        return route.fulfill({ path: fileURLToPath(new URL("../../" + file, import.meta.url)) });
    }
    errors.push(url.pathname);
    return route.abort();
  });
  await page.goto(origin);
  await page.waitForFunction(() => !!window.releaseImagery);
  assert.equal(await page.textContent("#site-title"), "Synthetic field");
  assert.match(await page.textContent("#map-mode-label"), /Imagery loading/);
  assert.equal(await page.isDisabled("#layer-aerial"), true);
  return page;
}

test("the loading label stays until the first acquisition is ready to inspect", async t => {
  const page = await setup(t, 375);
  await page.evaluate(() => {
    const decode = HTMLImageElement.prototype.decode;
    const hold = new Promise(resolve => { window.releaseDecode = resolve; });
    HTMLImageElement.prototype.decode = async function () {
      if (this.src.startsWith("blob:")) {
        window.decodeStarted = true;
        await hold;
      }
      return decode.call(this);
    };
    window.releaseImagery(200);
  });
  await page.waitForFunction(() => window.decodeStarted);
  assert.match(await page.textContent("#map-mode-label"), /Imagery loading/);
  await page.evaluate(() => window.releaseDecode());
  await page.waitForFunction(() => !document.querySelector("#map-mode-label").textContent.includes("Imagery loading"));
  await page.click("#atlas-info-tab");
  assert.ok(await page.isVisible("#satellite-date"));
});

for (const width of [1280, 375]) {
  test("terrain is usable while imagery stalls and keeps its viewpoint at " + width + "px", async t => {
    const page = await setup(t, width);
    const readView = () => page.getAttribute("#map", "viewBox");
    const original = await readView();
    await page.click("#zoom-in");
    const zoom = await readView();
    assert.notEqual(zoom, original);
    if (width > 400) {
      await page.click("#view-terrain");
      await page.click("#zoom-in");
      await page.waitForFunction(() => Number(document.querySelector("#terrain-3d").dataset.lodZoom) > 1);
    }
    const camera = await page.getAttribute("#terrain-3d", "data-lod-zoom");
    await page.evaluate(() => window.releaseImagery(200));
    await page.waitForFunction(() => !document.querySelector("#layer-aerial").disabled);
    if (width > 400) {
      await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
      assert.equal(await page.getAttribute("#terrain-3d", "data-lod-zoom"), camera);
      await page.click("#view-map");
    }
    assert.equal(await readView(), zoom);
    assert.match(await page.textContent("#terrain-quality"), /Synthetic aerial.*Tile date 2025-06-03.*local day unknown/);
    assert.match(await page.textContent("#map-credit"), /Synthetic aerial/);
    assert.match(await page.textContent("#terrain-quality"), /Newer aerial tile.*2026-01-23 at 1 m.*Local flight day unknown/);
    assert.doesNotMatch(await page.textContent("#map-mode-label"), /loading/i);
    assert.equal(await page.locator('#map [data-layer="aerial"] image').count(), 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (width > 400) {
      await page.click("#print-button");
      assert.match(await page.textContent("#sheet-quality"), /Synthetic aerial.*2025-06-03/);
      assert.equal(await page.locator('#sheet-map [data-layer="aerial"] image').count(), 1);
    }
  });
}

test("leaving a live study aborts an optional image and discards a late response", async t => {
  const page = await setup(t, 1280);
  await page.click("#atlas-property-menu summary");
  await page.click("#sample-button");
  assert.equal(await page.evaluate(() => window.heldSignal.aborted), true);
  await page.evaluate(() => window.releaseImagery(200));
  await page.waitForFunction(() => document.querySelector("#site-type").textContent === "Simulated study area");
  assert.doesNotMatch(await page.textContent("#map-credit"), /Synthetic aerial/);
  assert.doesNotMatch(await page.textContent("#map-mode-label"), /Imagery loading/);
});

test("throttled imagery leaves the measured terrain usable without satellite requests", async t => {
  const page = await setup(t, 375);
  await page.evaluate(() => window.releaseImagery(429));
  await page.waitForFunction(() => !document.querySelector("#map-mode-label").textContent.includes("Imagery loading"));
  assert.match(await page.textContent("#terrain-context"), /limited/i);
  assert.equal(await page.textContent("#site-title"), "Synthetic field");
  assert.equal(await page.isDisabled("#layer-aerial"), true);
});

test("provider denial on a saved viewport leaves the session and terrain in place", async t => {
  const page = await setup(t, 375);
  const navigations = [];
  page.on("framenavigated", frame => navigations.push(frame.url()));
  await page.evaluate(() => window.releaseImagery(403));
  await page.waitForFunction(() => document.querySelector("#terrain-context").textContent.includes("Imagery access is unavailable."));
  assert.deepEqual(navigations, []);
  assert.equal(await page.textContent("#site-title"), "Synthetic field");
  assert.equal(await page.isDisabled("#layer-aerial"), true);
});

test("revocation while imagery loads checks the session again and clears the live study", async t => {
  const page = await setup(t, 1280);
  await page.route("**/api/v1/me", route => route.fulfill({ json: { access: "demo", user: null } }));
  const reload = page.waitForEvent("load");
  await page.evaluate(() => window.releaseImagery(401));
  await reload;
  await page.locator("body[data-demo] #project-workspace").waitFor();
  assert.match(await page.textContent("#site-title"), /Transou/);
  assert.equal(await page.isVisible("#explorer-button"), false);
  assert.equal(await page.evaluate(() => !!window.heldSignal), false);
});

function sentinelFixture({ wide = false } = {}) {
  const dates = ["2024-06-27", "2023-06-17"];
  const features = dates.map((date, i) => {
    const id = "S2A_17PNK_" + date.replaceAll("-", "") + "_0_L2A";
    const path = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/17/P/NK/" + date.slice(0,4) + "/6/" + id;
    return {id, collection:"sentinel-2-l2a", properties:{datetime:date + "T16:00:00Z","proj:epsg":32617,"eo:cloud_cover":i},
      assets:{visual:{href:path+"/TCI.tif"},scl:{href:path+"/SCL.tif"}}};
  });
  const requests = [];
  return {
    wide, requests, retired: null,
    async route(route, file, west, north) {
      requests.push(new URL(route.request().url()));
      if (this.retired && file.endsWith(this.retired)) return route.fulfill({ status: 410 });
      if (file === "api/remote/earth") return route.fulfill({json:{features}});
      const mask = file.endsWith("SCL.tif");
      const first = file.includes(features[0].id);
      const n = mask ? 48 : 96, step = mask ? 20 : 10, bands = mask ? 1 : 3;
      const buffer = writeArrayBuffer(Uint8Array.from({length:n*n*bands}, (_, i) =>
        mask ? (first && i % n > n / 2 ? 9 : 4) : first ? 70 : 150), {
        width:n,height:n,BitsPerSample:Array(bands).fill(8),SampleFormat:Array(bands).fill(1),
        SamplesPerPixel:bands, PhotometricInterpretation:mask ? 1 : 2, GTRasterTypeGeoKey:1, GTModelTypeGeoKey:1,
        ProjectedCSTypeGeoKey:32617,ModelTiepoint:[0,0,0,west,north,0],ModelPixelScale:[step,step,0],
      });
      return sendRange(route, buffer);
    }
  };
}
for (const width of [1280, 375]) test("inspect a single clear date without changing the stored overview at "+width, async t=>{
  const fixture = sentinelFixture();
  const page = await setup(t,width,fixture);
  await page.evaluate(()=>window.releaseImagery());
  await page.waitForFunction(()=>!document.querySelector("#map-mode-label").textContent.includes("loading"));
  await page.locator("#atlas-info-tab").click();
  const select = page.locator("#satellite-date");
  assert.equal(await select.isVisible(), true);
  const image = page.locator('#map [data-layer="aerial"] image').first();
  const mixed = await image.getAttribute("href");
  const view = await page.getAttribute("#map","viewBox");
  const count = fixture.requests.length;
  await select.focus();
  await select.selectOption("2024-06-27");
  assert.equal(await page.evaluate(()=>document.activeElement.id),"satellite-date");
  assert.notEqual(await image.getAttribute("href"), mixed);
  assert.match(await page.textContent("#satellite-status"), /clear/i);
  assert.match(await page.textContent("#map-mode-label"), /2024-06-27/);
  assert.equal(await page.getAttribute("#map","viewBox"),view);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator("#map").click({position:{x:Math.floor(width * .3),y:110}});
  assert.match(await page.textContent("#satellite-probe"), /S2A_17PNK/);
  if (process.env.LANDFORM_GEOGRAPHY_SHOTS)
    await page.screenshot({path: join(process.env.LANDFORM_GEOGRAPHY_SHOTS, "satellite-" + width + ".png")});
  if (width === 1280) {
    await page.click("#print-button");
    assert.match(await page.textContent("#sheet-quality"), /Contains modified Copernicus Sentinel data 2023, 2024/);
    assert.equal(await page.locator('#sheet-map [data-layer="aerial"] image').getAttribute("href"),mixed);
    await page.click("#back-from-print");
    const dir = await mkdtemp(join(tmpdir(), "landform-acquisition-"));
    t.after(() => rm(dir, {recursive:true,force:true}));
    await page.click("#atlas-landscape-tab");
    const [file] = await Promise.all([page.waitForEvent("download"), page.click("#ls-save")]);
    const saved = join(dir,"study.html");
    await file.saveAs(saved);
    const reopened = await browser.newPage({offline:true});
    t.after(()=>reopened.close());
    await reopened.goto(pathToFileURL(saved).href);
    const copy = await reopened.evaluate(()=>{
      const d = window.LandformLandscape.offline.site.dataset;
      return {overview:d.aerial, dates:d.imageryContributions.map(row=>row.date), local:"satelliteOverview" in d};
    });
    assert.deepEqual(copy,{overview:mixed,dates:["2024-06-27","2023-06-17"],local:false});
    await page.click("#atlas-info-tab");
  }
  await select.selectOption("2023-06-17");
  await select.selectOption("");
  assert.equal(await image.getAttribute("href"), mixed);
  assert.equal(fixture.requests.length,count);
  await page.click("#atlas-property-menu summary");
  await page.click("#sample-button");
  assert.equal(await select.isVisible(),false);
  assert.equal(await select.locator("option").count(),0);
});

async function zoomForDetail(page) {
  await page.locator("#zoom-in").evaluate(button => {
    for (let i = 0; i < 7; i++) button.click();
  });
}

async function checkRetirement(page, requests, title) {
  await page.waitForFunction(() => document.querySelector("#satellite-review").hidden);
  const stopped = requests.length;
  assert.ok(await page.isVisible("#terrain-context"));
  assert.match(await page.innerText("#terrain-context"), /source is no longer available/i);
  assert.equal(await page.textContent("#site-title"), title);
  assert.ok(await page.isDisabled("#layer-aerial"));
  assert.ok(await page.isHidden("#map-credit"));
  assert.equal(await page.locator("#satellite-date option, #imagery-provider option").count(), 0);
  assert.equal(await page.textContent("#satellite-probe"), "");
  assert.equal(await page.textContent("#imagery-evidence"), "");
  const images = page.locator('#map [data-layer="aerial"] image, #map [data-aerial-detail]');
  assert.equal(await images.count(), 0);
  assert.equal(await page.locator("#map").evaluate(map => map.imageCredits), undefined);
  await page.click("#zoom-in");
  await page.click("#view-terrain");
  await page.locator("#terrain-3d").waitFor();
  assert.equal(await page.getAttribute("#terrain-3d", "data-aerial-status"), "unavailable");
  await page.click("#view-map");
  await page.click("#zoom-out");
  await page.click("#print-button");
  assert.equal(await page.locator('#sheet-map [data-layer="aerial"] image').count(), 0);
  await page.click("#back-from-print");
  assert.equal(await images.count(), 0);
  assert.equal(requests.length, stopped);
}

async function openSatellitePreview(t, fixture, width) {
  const page = await setup(t, width, fixture);
  await page.evaluate(() => window.releaseImagery());
  await page.waitForFunction(() => !document.querySelector("#map-mode-label").textContent.includes("loading"));
  await page.click("#atlas-info-tab");
  const image = page.locator('#map [data-layer="aerial"] image').first();
  const overview = await image.getAttribute("href");
  await page.selectOption("#satellite-date", "2023-06-17");
  assert.notEqual(await image.getAttribute("href"), overview);
  await page.click("#imagery-center");
  assert.match(await page.innerText("#satellite-probe"), /2023-06-17.*S2A_17PNK/);
  return page;
}

test("Earth Search retirement on a second reviewed lookup clears the preview before a delayed zoom can paint", async t => {
  const fixture = sentinelFixture({ wide: true });
  const page = await openSatellitePreview(t, fixture, 1280);
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "sentinel-2");
  await page.fill("#imagery-start", "2024-06-27");
  await page.fill("#imagery-end", "2024-06-27");
  await page.click("#imagery-search");
  await page.locator("#imagery-search:enabled").waitFor();
  await page.fill("#imagery-start", "2023-06-17");
  await page.fill("#imagery-end", "2023-06-17");

  // Hold a successful, fully received colour range beyond cancellation.
  await page.evaluate(() => {
    const request = window.fetch;
    window.fetch = async (path, init) => {
      const response = await request(path, init);
      if (!String(path).endsWith("/TCI.tif") || response.status !== 206 || window.releaseColor) return response;
      const bytes = await response.arrayBuffer();
      window.colorSignal = init.signal;
      await new Promise(resolve => { window.releaseColor = resolve; });
      return new Response(bytes, response);
    };
  });
  await zoomForDetail(page);
  await page.waitForFunction(() => !!window.releaseColor);
  assert.equal(await page.evaluate(() => window.colorSignal.aborted), false);
  fixture.retired = "/earth";
  const before = fixture.requests.length;
  await page.click("#imagery-search");
  await page.waitForFunction(() => document.querySelector("#satellite-review").hidden);
  assert.deepEqual(fixture.requests.filter(u => u.pathname === "/api/remote/earth").map(u => u.searchParams.get("start")),
    [null, "2024-06-27", "2023-06-17"]);
  assert.equal(await page.evaluate(() => window.colorSignal.aborted), true);
  assert.equal(await page.locator('#map [data-layer="aerial"] image').count(), 0);
  await page.evaluate(() => window.releaseColor());
  await checkRetirement(page, fixture.requests, "Synthetic field");
  assert.equal(fixture.requests.length, before + 1);
});

for (const band of ["SCL", "TCI"]) test("Sentinel " + band + " retirement during pinned zoom removes the displayed imagery", async t => {
  const fixture = sentinelFixture({ wide: true });
  const page = await openSatellitePreview(t, fixture, 375);
  // The original and the date preview have separate pinned detail readers.
  if (band === "SCL") {
    await page.click("#imagery-original");
    assert.match(await page.innerText("#satellite-probe"), /Overview pixel/);
  }
  const before = fixture.requests.length;
  fixture.retired = "/" + band + ".tif";
  await zoomForDetail(page);
  await checkRetirement(page, fixture.requests, "Synthetic field");
  assert.deepEqual(fixture.requests.slice(before).map(u => u.pathname.split("/").at(-1)),
    band === "SCL" ? ["SCL.tif"] : ["SCL.tif", "TCI.tif"]);
});

test("regional aerial retirement on a previously displayed NC pin removes preview and overview", async t => {
  const imagePath = "/api/imagery/nc-2024/image";
  let retired = false;
  const { page, requests } = await openImagery(t, browser, {
    intercept: url => retired && url.pathname === imagePath
      ? new Response(null, { status: 410 }) : undefined,
  });
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "nc-2024");
  await page.click("#imagery-search");
  await page.selectOption("#satellite-date", "2026-02-28");
  assert.match(await page.innerText("#map-credit"), /NC OneMap/);
  const pin = requests.find(u => u.pathname === imagePath)?.searchParams.get("pins");
  assert.ok(pin);
  const before = requests.length;
  retired = true;
  await zoomForDetail(page);
  await checkRetirement(page, requests, "Clover field");
  const detail = requests.slice(before);
  assert.ok(detail.length > 0 && detail.length <= 2, "Only the initial concurrent detail reads may start");
  assert.ok(detail.every(u => u.pathname === imagePath && u.searchParams.get("pins") === pin));
});

for (const status of [403, 410]) test("installed elevation retires after " + status + " even behind Map", async t => {
  const page = await setup(t, 1180, null, true);
  const canvas = page.locator("#terrain-3d");
  await page.click("#view-terrain");
  await page.locator("#zoom-in").evaluate(b => { for (let i = 0; i < 13; i++) b.click(); });
  await page.waitForFunction(() => document.querySelector("#terrain-3d").dataset.lodElevation === "source");
  await page.click("#view-map");
  await page.evaluate(code => window.releaseImagery(code), status);
  await page.waitForFunction(() => document.querySelector("#terrain-context").textContent.includes("Imagery access is unavailable."));
  assert.notEqual(await canvas.getAttribute("data-lod-elevation"), "source");
  await page.click("#view-terrain");
  await page.waitForFunction(() => document.querySelector("#terrain-3d").dataset.lodStatus === "local");
  assert.equal(await canvas.getAttribute("data-lod-elevation"), "native");
});

test("temporary ground alone stops recording and clears on hidden study replacement", async t => {
  const page = await setup(t, 1180, null, true);
  const canvas = page.locator("#terrain-3d");
  await page.click("#view-terrain");
  await page.selectOption("#terrain-surface", "none");
  await page.click(".ft-camera summary");
  await page.click("#ft-record");
  assert.equal(await page.textContent("#ft-record"), "Finish video");
  await page.locator("#zoom-in").evaluate(b => { for (let i = 0; i < 13; i++) b.click(); });
  await page.waitForFunction(() => document.querySelector("#terrain-3d").dataset.lodElevation === "source");
  assert.equal(await page.isDisabled("#ft-snapshot"), true);
  assert.equal(await page.isDisabled("#ft-record"), true);
  assert.equal(await page.textContent("#ft-record"), "Record video");
  assert.equal(await page.locator("#ft-replay").evaluate(b => b.hidden), true);
  assert.match(await page.textContent("#map-mode-label"), /Terrain preview/);
  assert.match(await page.textContent(".ft-camera-status"), /Zoom out/);
  await page.click("#view-map");
  await page.click("#atlas-property-menu summary");
  await page.click("#sample-button");
  await page.evaluate(() => window.releaseImagery(200));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await canvas.getAttribute("data-lod-elevation"), null);
  assert.equal(await canvas.evaluate(c => {
    const gl = c.getContext("webgl");
    const pixels = new Uint8Array(4 * c.width * c.height);
    gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels.some(Boolean);
  }), false);
  await page.click("#view-terrain");
  await page.waitForFunction(() => document.querySelector("#terrain-3d").dataset.lodElevation === "overview");
  assert.equal(await page.isDisabled("#ft-snapshot"), false);
});
