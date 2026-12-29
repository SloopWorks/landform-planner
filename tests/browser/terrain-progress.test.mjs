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

async function setup(t, width, satellite) {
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
  await page.addInitScript(({coords,international}) => {
    localStorage.setItem("landform-last-atlas-view:river", JSON.stringify({
      kind: "live", input: { name: "Synthetic field", ...coords },
    }));
    localStorage.setItem("landform-atlas-layers", JSON.stringify({ aerial: true, terrainSurface: "aerial" }));
    // The test controls the optional response while the software renderer
    // initializes. Keep real navigation and study cancellation signals.
    const deadline = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = ms => ms === 10000 || ms === 35000 ? new AbortController().signal : deadline(ms);
    const request = window.fetch;
    window.fetch = async (input, init) => {
      const url = new URL(input, location.href);
      if (international && url.pathname === "/api/remote/earth") {
        await new Promise(resolve => { window.releaseImagery = resolve; });
        return request(input, init);
      }
      if (url.pathname !== "/api/us/imagery") return request(input, init);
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
  await page.route("**/*", async route => {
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
        originX = frame.west; originY = frame.north;
        const body=writeArrayBuffer(new Uint8Array(frame.columns*frame.rows).fill(105), {
          width:frame.columns, height:frame.rows, GTModelTypeGeoKey:1, GTRasterTypeGeoKey:1,
          ProjectedCSTypeGeoKey:32617, ModelTiepoint:[0,0,0,originX,originY,0], ModelPixelScale:[15,15,0],
        });
        return route.fulfill({status:206, body:Buffer.from(body), contentType:"image/tiff",
          headers:{"Content-Range":"bytes 0-"+(body.byteLength-1)+"/"+body.byteLength}});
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
          headers: { "X-Terrain-Quality": "bare-earth", "X-Terrain-Native-Meters": "2" } });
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

function sentinelFixture() {
  const dates = ["2024-06-27", "2023-06-17"];
  const features = dates.map((date, i) => {
    const id = "S2A_17PNK_" + date.replaceAll("-", "") + "_0_L2A";
    const path = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/17/P/NK/" + date.slice(0,4) + "/6/" + id;
    return {id, properties:{datetime:date + "T16:00:00Z","proj:epsg":32617,"eo:cloud_cover":i},
      assets:{visual:{href:path+"/TCI.tif"},scl:{href:path+"/SCL.tif"}}};
  });
  let requests = 0;
  return {
    count: () => requests,
    async route(route, file, west, north) {
      requests++;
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
      const [,start,end] = /bytes=(\d+)-(\d+)/.exec(route.request().headers().range);
      const last = Math.min(+end,buffer.byteLength-1);
      return route.fulfill({status:206,body:Buffer.from(buffer.slice(+start,last+1)),contentType:"image/tiff",
        headers:{"Content-Range":"bytes "+start+"-"+last+"/"+buffer.byteLength}});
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
  const count = fixture.count();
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
  assert.equal(fixture.count(),count);
  await page.click("#atlas-property-menu summary");
  await page.click("#sample-button");
  assert.equal(await select.isVisible(),false);
  assert.equal(await select.locator("option").count(),0);
});
