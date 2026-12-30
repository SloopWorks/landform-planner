import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { openImagery } from "../fixtures/imagery-browser.mjs";
import { colors } from "../fixtures/imagery-service.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-accelerated-2d-canvas"],
  });
});
after(() => browser?.close());

// Modify only the synthetic upstream polygons, including on every pin check.
// The 930 m frame has its nearest overview centers at +/- 0.727 m.
function onQuery(delivery, features) {
  if (delivery === "nc-2024") {
    const ring = features[0].geometry.rings[0];
    const west = ring[0][0], middle = (west + ring[2][0]) / 2;
    for (const p of ring) p[0] = middle + (p[0] === west ? -0.65 : 0.65);
  }
  if (delivery === "seams" && features[0].attributes.exposuredate) {
    // The 2022 flight changes day 0.6 m west of the center. Part of the
    // last March 5 overview pixel is actually on the March 6 side.
    const edge = features[0].geometry.rings[0][2][0];
    for (const { geometry } of features)
      for (const p of geometry.rings[0]) if (p[0] === edge) p[0] -= 0.6;
  }
}

async function search(page, delivery) {
  const review = page.locator("#imagery-review-lookup");
  if (!await review.evaluate(el => el.open)) await review.locator("summary").click();
  await page.selectOption("#imagery-provider", delivery);
  await page.click("#imagery-search");
  await page.locator("#imagery-provider:enabled").waitFor({ state: "attached" });
  assert.match(await page.innerText("#imagery-notice"), /Loaded 1 observation/);
}

async function middlePixels(page) {
  return page.locator('#map [data-layer="aerial"] image:not([data-aerial-detail])').evaluate(async el => {
    const image = new Image();
    image.src = el.getAttribute("href");
    await image.decode();
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(image, image.width / 2 - 1, image.height / 2, 2, 1, 0, 0, 2, 1);
    return [image.width, ...ctx.getImageData(0, 0, 2, 1).data];
  });
}

// Check the composited screen. A transparent crop alone cannot distinguish
// exposed terrain from another photograph leaking through the overview.
async function transect(surface) {
  const png = await surface.screenshot();
  return surface.evaluate(async (el, data) => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    // The overhead camera is centered on the registered frame. Map fits
    // the outline instead, so project the registered midpoint explicitly.
    let center = image.width / 2, offsets = [-52, -5, 5, 52];
    if (el.id === "map") {
      const matrix = el.getScreenCTM();
      const width = el.querySelector('[data-layer="aerial"] image').width.baseVal.value;
      center = matrix.a * width / 2 + matrix.e - el.getBoundingClientRect().left;
      offsets = [-3, -0.3, 0.3, 3].map(m => m * matrix.a / 0.3048);
    }
    const positions = offsets.map(offset => ({ x: Math.round(center + offset), y: Math.round(image.height * 0.4) }));
    const pixels = positions.map(({ x, y }) => {
      const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
      // Allow for hillshade on Map and directional lighting in WebGL.
      if (g - r > 70 && g - b > 35) return 201;
      if (b - r > 60 && b - g > 45) return 202;
      if (r > 115 && r - g > 15 && g - b > 20) return r > 180 ? 301 : 302;
      if (r > 170 && g > r && b < r) return "terrain";
      return [r, g, b];
    });
    return { positions, pixels };
  }, png.toString("base64"));
}

async function inspect({ page, log }, { day, reads, expected, west, east }) {
  const credit = page.locator("#map-credit");
  const width = page.viewportSize().width;
  for (const id of ["map", "terrain-3d"]) {
    const map = id === "map";
    if (!map) {
      await page.click("#view-terrain");
      await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
      const camera = page.locator(".ft-camera summary");
      await camera.click();
      await page.selectOption("#ft-camera-scene", "above");
      await camera.click();
    }
    const start = log.length;
    const zoom = page.locator("#zoom-in");
    if (width === 375) await zoom.tap();
    else await zoom.click();
    // One burst keeps the test independent of software rendering speed.
    await zoom.evaluate((btn, n) => { for (let i = 0; i < n; i++) btn.click(); }, map ? 8 : 14);
    await page.waitForFunction(key => !!document.getElementById(key).dataset.imagePitch, id);
    const surface = page.locator("#" + id);
    const images = log.slice(start).filter(row => row.operation === "image").map(row => row.id).sort();
    assert.deepEqual(images, reads);
    assert.ok(await credit.isVisible());
    assert.match(await credit.innerText(), /NC OneMap/);
    const { positions, pixels } = await transect(surface);
    assert.deepEqual(pixels, expected);
    if (day) {
      assert.doesNotMatch(await credit.innerText(), /NAIP/);
      const label = await page.innerText("#map-mode-label");
      assert.ok(label.includes(day), label);
      if (day === "2026-02-28") assert.match(label, /Flight detail · 2026-02-28/);
    } else {
      assert.match(await credit.innerText(), /NAIP/);
      assert.equal(await surface.getAttribute("data-image-pitch"), "mixed");
    }
    const probe = page.locator("#satellite-probe");
    if (map) {
      const pick = position => width === 375 ? surface.tap({ position }) : surface.click({ position });
      await pick(positions[2]);
      assert.match(await probe.innerText(), east);
      await pick(positions[1]);
    }
    // The same ground point follows the change of view, even though the
    // two cameras have different centers and display scales.
    assert.match(await probe.innerText(), west);
    await probe.scrollIntoViewIfNeeded();
    if (process.env.LANDFORM_GEOGRAPHY_SHOTS) {
      const name = "synthetic-nc-" + (day ? day + "-gap" : "strip") + "-" + id + "-" + width + ".png";
      await page.screenshot({ path: join(process.env.LANDFORM_GEOGRAPHY_SHOTS, name) });
    }
    await page.click("#fit-map");
    await page.waitForFunction(key => !document.getElementById(key).dataset.imagePitch, id);
    if (!day) {
      assert.doesNotMatch(await credit.innerText(), /NC OneMap/);
      assert.match(await credit.innerText(), /NAIP/);
      assert.match(await probe.innerText(), /usgs-naip:201/);
    } else if (day === "2026-02-28") {
      assert.ok(await credit.isHidden());
      assert.match(await page.innerText("#map-mode-label"), /Zoom to check for detail · 2026-02-28/);
      assert.match(await probe.innerText(), /No eligible sample/);
    }
  }
  await page.click("#view-map");
}

for (const width of [1280, 375]) test("NC strip and exact-day seam survive Map and 3D zoom at " + width, async t => {
  const journey = await openImagery(t, browser, { width, height: 812, hasTouch: width === 375, onQuery });
  const { page, requests } = journey;
  await page.click("#atlas-info-tab");
  await search(page, "nc-2024");
  assert.deepEqual(await middlePixels(page), [640, ...colors[201], 255, ...colors[202], 255]);
  assert.doesNotMatch(await page.innerText("#map-credit"), /NC OneMap/);
  const february = /2026-02-28.*nc-2024:301/;
  const gap = /No eligible sample/;
  await inspect(journey, {
    reads: [201, 202, 301], expected: [201, 301, 301, 202], west: february, east: /2026-03-02.*nc-2024:301/,
  });

  for (const day of ["2026-02-28", "2026-03-02"]) {
    const label = await page.textContent('#satellite-date option[value="' + day + '"]');
    assert.match(label, /mapped flight.*zoom/i);
  }
  const initial = requests.length;
  await page.selectOption("#satellite-date", "2026-02-28");
  assert.equal(requests.length, initial);
  assert.deepEqual(await middlePixels(page), [640, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.ok(await page.isHidden("#map-credit"));
  assert.match(await page.innerText("#map-mode-label"), /Zoom to check for detail · 2026-02-28/);
  assert.match(await page.innerText("#imagery-title"), /Flight detail · 2026-02-28/);
  assert.match(await page.innerText("#satellite-status"), /No matching preview centers/);
  await inspect(journey, {
    day: "2026-02-28", reads: [301], expected: ["terrain", 301, "terrain", "terrain"], west: february, east: gap,
  });
  assert.deepEqual(requests.slice(initial).map(url => url.pathname), Array(2).fill("/api/imagery/nc-2024/image"));

  await search(page, "nc-2020");
  const before = requests.length;
  await page.selectOption("#satellite-date", "2022-03-05");
  assert.equal(requests.length, before);
  assert.deepEqual(await middlePixels(page), [640, ...colors[302], 255, 0, 0, 0, 0]);
  await inspect(journey, {
    day: "2022-03-05", reads: [302], expected: [302, "terrain", "terrain", "terrain"], west: gap, east: gap,
  });
  assert.deepEqual(requests.slice(before).map(url => url.pathname), Array(2).fill("/api/imagery/nc-2020/image"));
});

// Measure the rendered composite one fifth of a display cell inside each
// side of the acquisition boundary. Reading the PNG alone misses filtering
// by the SVG renderer between an opaque sample and its transparent neighbor.
async function seamColors(surface) {
  const png = await surface.screenshot();
  return surface.evaluate(async (map, data) => {
    const photo = map.querySelector('[data-layer="aerial"] image');
    const image = new Image(), source = new Image();
    image.src = "data:image/png;base64," + data;
    source.src = photo.getAttribute("href");
    await Promise.all([image.decode(), source.decode()]);
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const box = photo.getBoundingClientRect();
    const center = box.left + box.width / 2 - map.getBoundingClientRect().left;
    const pitch = box.width / source.width;
    const y = Math.round(image.height * .42);
    const at = x => [...ctx.getImageData(Math.floor(center + x * pitch), y, 1, 1).data];
    return { west:at(-.2), east:at(.2), center, pitch, y };
  }, png.toString("base64"));
}

for (const width of [1280,375]) test("fixed zoom keeps the exact-day preview out of adjacent gaps at " + width, async t => {
  const {page,requests} = await openImagery(t,browser,{width, height:820, hasTouch:width===375});
  await page.click("#atlas-info-tab");
  await search(page, "nc-2024");
  const surface = page.locator("#map");
  await page.locator("#zoom-in").evaluate(btn => { for (let i=0; i<10; i++) btn.click(); });
  await page.locator("#map[data-image-pitch]").waitFor();
  const before = requests.length;
  await page.selectOption("#satellite-date","2026-02-28");
  const photo = surface.locator('[data-layer="aerial"] image');
  await photo.waitFor();
  const selected = await seamColors(surface);
  assert.ok(selected.pitch > 5);
  assert.equal(await surface.locator("[data-aerial-detail]").count(),0);
  const box=await surface.boundingBox();
  await page.mouse.click(box.x + selected.center + .2 * selected.pitch, box.y + selected.y);
  assert.match(await page.textContent("#satellite-probe"), /No eligible sample/);
  await photo.evaluate(el => el.style.visibility="hidden");
  const terrain = await seamColors(surface);
  assert.notDeepEqual(selected.west,terrain.west);
  assert.deepEqual(selected.east,terrain.east);
  assert.equal(requests.length,before);
});

test("Map and 3D recover a native tile between enlarged preview centers without another read", async t => {
  // The 152 by 150 m frame holds 506 by 500 genuine samples. The first
  // source center east of the midpoint falls between preview centers.
  const {page, requests} = await openImagery(t, browser, {sideMeters:29, onQuery(id, features) {
    if (id !== "usgs-naip") return;
    const tile = features.find(f => f.attributes.OBJECTID === 201);
    if (!tile) return;
    const ring = tile.geometry.rings[0], mid = ring[2][0], west = ring[0][0];
    assert.equal(mid - west, 76);
    const center = mid + 76 / 506;
    for (const p of ring) p[0] = center + (p[0] === west ? -.02 : .02);
  }});
  await page.click("#atlas-info-tab");
  const before = requests.length;
  await page.selectOption("#satellite-date","item:usgs-naip:201");
  assert.deepEqual(await middlePixels(page), [640,0,0,0,0,0,0,0,0]);
  assert.match(await page.innerText("#satellite-status"), /No matching preview centers/);
  const pitch = 152 / 506 / .3048;
  for (const id of ["map","terrain-3d"]) {
    if (id !== "map") {
      await page.click("#view-terrain");
      await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
      await page.click(".ft-camera summary");
      await page.selectOption("#ft-camera-scene","above");
      await page.click(".ft-camera summary");
    }
    await page.locator("#zoom-in").evaluate(btn => { for (let i = 0; i < 8; i++) btn.click(); });
    const surface = page.locator("#" + id);
    await page.waitForFunction(key => !!document.getElementById(key).dataset.imagePitch, id);
    const actual = await surface.getAttribute("data-image-pitch");
    assert.ok(Math.abs(+actual - pitch) < 1e-6, id + " pitch " + actual + " vs " + pitch
      + " · " + await page.innerText("#map-credit") + " · " + requests.slice(before).map(u => u.pathname));
    assert.match(await page.innerText("#map-credit"), /NAIP/);
    if (id === "map") {
      const detail = surface.locator("[data-aerial-detail]");
      const colors = await detail.evaluate(async el => {
        const image = new Image();
        image.src = el.getAttribute("href");
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, Math.floor(image.height / 2), image.width, 1, 0, 0, image.width, 1);
        const row = ctx.getImageData(0, 0, image.width, 1).data;
        return Array.from({length:image.width}, (_, i) => [...row.slice(4*i,4*i+4)]).filter(p => p[3]);
      });
      assert.deepEqual(colors, [[10,141,83,255]]);
    } else {
      const [x,y,e,s] = JSON.parse(await surface.getAttribute("data-lod-image-bounds"));
      const dx = (e - x) / +await surface.getAttribute("data-lod-image-width");
      const dy = (s - y) / +await surface.getAttribute("data-lod-image-height");
      assert.ok(Math.abs(dx - pitch) < 1e-6 && Math.abs(dy - .3 / .3048) < 1e-6);
      assert.ok([x/dx,y/dy].every(n => Math.abs(n - Math.round(n)) < 1e-6));
    }
    await page.click("#fit-map");
  }
  assert.equal(requests.length, before);
});

// Within this 198 m survey the 640-column preview centers at ±0.1547 m
// straddle a narrow flight. Its own 30 cm samples must be reachable.
test("Map and 3D resolve a flight between similar-pitch preview centers through maximum zoom", async t => {
  const {page, requests} = await openImagery(t, browser, {sideMeters:76,
    onQuery(delivery, features) {
      if (delivery !== "usgs-naip") return;
      const west = features.find(f => f.attributes.OBJECTID === 201);
      if (!west) return;
      const ring = west.geometry.rings[0], center = ring[2][0];
      for (const pt of ring) pt[0] = center + (pt[0] === center ? .153 : -.153);
    },
  });
  await page.click("#atlas-info-tab");
  await page.selectOption("#satellite-date", "item:usgs-naip:201");
  assert.match(await page.textContent("#satellite-status"), /No matching preview centers/);
  assert.match(await page.textContent("#imagery-scope"), /0\.3094 m per sample/);
  let previous = "";
  for (const count of [4, 4, 8]) {
    const before = requests.length;
    await page.locator("#zoom-in").evaluate((button, n) => {
      for (let i = 0; i < n; i++) button.click();
    }, count);
    await page.waitForFunction(last => {
      const href = document.querySelector('#map [data-aerial-detail][aria-busy="false"]')?.getAttribute("href");
      return href && href !== last;
    }, previous);
    assert.deepEqual(requests.slice(before).map(url => url.pathname), ["/api/imagery/usgs-naip/image"]);
    const crop = await page.locator("#map [data-aerial-detail]").evaluate(async el => {
      const image = new Image();
      image.src = el.getAttribute("href");
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const row = ctx.getImageData(0, Math.floor(image.height / 2), image.width, 1).data;
      const columns = [];
      for (let i = 0; i < image.width; i++) if (row[4*i+3]) columns.push(i);
      const first = columns[0];
      const map = el.ownerSVGElement, m = map.getScreenCTM(), v = map.viewBox.baseVal;
      const x = el.x.baseVal.value + (first + .5) * el.width.baseVal.value / image.width;
      return {url:image.src, count:columns.length, pixel:[...row.slice(4*first, 4*first+4)],
        x:m.a*x + m.e, y:m.d*(v.y + v.height*.4) + m.f, pitch:Number(map.dataset.imagePitch)*.3048};
    });
    previous = crop.url;
    assert.ok(crop.count >= 1 && crop.count <= 2, "Only samples on the selected strip are opaque");
    assert.deepEqual(crop.pixel, [...colors[201], 255]);
    assert.ok(crop.pitch >= .3 - 1e-8 && crop.pitch < .309375 * .99, String(crop.pitch));
    await page.mouse.click(crop.x, crop.y);
    assert.match(await page.textContent("#satellite-probe"), /2023-06-12.*usgs-naip:201.*0\.3 m at source/);
  }

  await page.click("#fit-map");
  await page.click("#view-terrain");
  const terrain = page.locator('#terrain-3d[data-aerial-status="ready"]');
  await terrain.waitFor();
  const camera = page.locator(".ft-camera summary");
  await camera.click();
  await page.selectOption("#ft-camera-scene", "above");
  await camera.click();
  const start = requests.length;
  await page.locator("#zoom-in").evaluate(button => {
    for (let i = 0; i < 20; i++) button.click();
  });
  await page.locator('#terrain-3d[data-lod-status="ready"][data-lod-zoom="64"]').waitFor();
  const strip = await terrain.evaluate(el => {
    const gl = el.getContext("webgl");
    const row = new Uint8Array(el.width * 4);
    gl.readPixels(0, Math.floor(el.height / 2), el.width, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
    let green = 0;
    for (let i = 0; i < row.length; i += 4) {
      const [r, g, b] = row.subarray(i, i + 3);
      if (g - r > 70 && g - b > 35) green++;
    }
    return {pitch:Number(el.dataset.imagePitch) * .3048, green, width:el.width};
  });
  assert.deepEqual(requests.slice(start).map(r => r.pathname), ["/api/imagery/usgs-naip/image"]);
  assert.ok(Math.abs(strip.pitch - .3) < 1e-8);
  assert.ok(strip.green > 10 && strip.green < strip.width / 2, "A distinct green strip crosses the terrain");
  assert.match(await page.textContent("#satellite-probe"), /2023-06-12.*usgs-naip:201/);
});
