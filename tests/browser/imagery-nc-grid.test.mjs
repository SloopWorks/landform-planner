import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { openImagery } from "../fixtures/imagery-browser.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-accelerated-2d-canvas"],
  });
});
after(() => browser?.close());

const aerial = '#map [data-layer="aerial"] image:not([data-aerial-detail])';

async function editedWindow(t, width) {
  let columns, rows;
  // Every other sample is missing. North is green, south is purple.
  const { page, requests, analysis } = await openImagery(t, browser, {
    width,
    nc: {
      reply(url) {
        if (url.pathname.endsWith("exportImage"))
          [columns, rows] = url.searchParams.get("size").split(",").map(Number);
      },
      pixels(data) {
        data.fill(0);
        const north = [40, 55, 120, 160], south = [120, 70, 30, 40];
        for (let y = 0; y < rows; y++)
          for (let x = 0; x < columns; x += 2)
            data.set(y < rows / 2 ? north : south, 4 * (columns * y + x));
      },
    },
  });
  await page.click("#atlas-property-menu > summary");
  await page.click("#custom-button");
  await page.click("#edit-area");
  const rect = await page.locator(aerial).boundingBox();
  // A nonsquare, off-center window on the existing survey.
  for (const [u, v] of [[.27, .23], [.76, .23], [.76, .66], [.27, .66]])
    await page.mouse.click(rect.x + u * rect.width, rect.y + v * rect.height);
  await page.click("#finish-area");
  await page.click("#load-terrain");
  await page.locator("#site-setup").waitFor({ state: "hidden" });
  await page.click("#layers-button");
  await page.click("#hide-all-layers");
  await page.check("#layer-aerial");
  await page.click("#layers-button");
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  const before = requests.length;
  const details = page.locator("#imagery-disclosure");
  for (const source of ["nc-2024", "sentinel-2"]) {
    await page.selectOption("#imagery-provider", source);
    const scope = await details.innerText();
    assert.match(scope, /original survey.*padding/i);
    assert.match(scope, /edited outline/i);
    assert.doesNotMatch(scope, /\d{5,}|\d+\.\d{4,}/);
  }
  await page.selectOption("#imagery-provider", "nc-rgbn");
  assert.match(await details.innerText(), /rectangle.*current outline/i);
  assert.doesNotMatch(await details.innerText(), /original survey/i);
  assert.equal(requests.length, before, "Describing the recipient and area must remain local");
  await page.click("#imagery-search");
  await page.waitForFunction(() => document.querySelector("#imagery-priority").value === "analysis");
  assert.match(await page.textContent("#satellite-status"), /50% valid four-band/);
  assert.equal(analysis.length, 3);
  assert.equal(columns, 1024);
  const field = requests.find(u => u.pathname === "/api/us/imagery").searchParams;
  const window = requests.find(u => u.pathname.endsWith("/nc-rgbn/image")).searchParams;
  const feet = (a, b) => (Number(a) - Number(b)) / .3048;
  const frame = {
    x: feet(window.get("west"), field.get("west")),
    y: feet(field.get("north"), window.get("north")),
    width: feet(window.get("east"), window.get("west")),
    height: feet(window.get("north"), window.get("south")),
  };
  return { page, columns, rows, frame, analysis };
}

// Classify pixels in a rendered transect, including the terrain or map
// background below actual holes. Allow for directional light in WebGL.
async function transect(surface) {
  const png = await surface.screenshot();
  return surface.evaluate(async (_, data) => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    return [.4, .6].map(y => {
      const line = ctx.getImageData(0, Math.floor(y * image.height), image.width, 1).data;
      const runs = [];
      for (let x = Math.floor(image.width * .4); x < image.width * .6; x++) {
        const [r, g, b] = line.subarray(x * 4, x * 4 + 3);
        const kind = g > r + 30 && g > b + 15 ? "green" : b > r + 18 && b > g + 18 ? "purple" : "gap";
        if (runs.at(-1)?.kind !== kind) runs.push({ kind, start:x });
        runs.at(-1).end = x;
      }
      return runs;
    });
  }, png.toString("base64"));
}

for (const mode of ["Map", "3D"]) test("NC analysis keeps alternating samples in an edited outline on " + mode, async t => {
  const map = mode === "Map";
  const { page, columns, rows, frame, analysis } = await editedWindow(t, map ? 375 : 1280);
  const surface = page.locator(map ? "#map" : "#terrain-3d");
  if (map) {
    const image = await page.locator(aerial).evaluate(async el => {
      const png = new Image();
      png.src = el.getAttribute("href");
      await png.decode();
      const canvas = document.createElement("canvas");
      canvas.width = png.width;
      canvas.height = png.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(png, 0, 0);
      const data = ctx.getImageData(0, 0, png.width, png.height).data;
      let mismatches = 0;
      for (let i = 0; i < data.length / 4; i++)
        if (data[4*i+3] !== (i%2 ? 0 : 255)) mismatches++;
      const bounds = {};
      for (const key of ["x", "y", "width", "height"]) bounds[key] = el[key].baseVal.value;
      return { bounds, width:png.width, height:png.height, mismatches };
    });
    assert.equal(image.mismatches, 0, "zero displaced or discarded samples");
    for (const key of Object.keys(frame))
      assert.ok(Math.abs(image.bounds[key] - frame[key]) < .001, key + " must match the requested pixel edge");
    assert.deepEqual([image.width, image.height], [columns, rows]);
  } else {
    await page.click("#view-terrain");
    await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
    const camera = page.locator(".ft-camera summary");
    await camera.click();
    await page.selectOption("#ft-camera-scene", "above");
    await camera.click();
  }
  await page.locator("#zoom-in").evaluate(button => { for (let i = 0; i < 12; i++) button.click(); });
  if (!map) await page.waitForFunction(() => Number(document.querySelector("#terrain-3d").dataset.lodZoom) > 26);
  const lines = await transect(surface);
  const box = await surface.boundingBox();
  for (const [i, runs] of lines.entries()) {
    const paint = i === 0 ? "green" : "purple";
    assert.ok(runs.length >= 6, JSON.stringify(runs));
    assert.deepEqual([...new Set(runs.map(run => run.kind))].sort(), ["gap", paint]);
    // The cameras are centered on the revised frame. Column 512, the first
    // one east of the midpoint, must begin exactly at that midpoint.
    assert.ok(runs.some(run => run.kind === paint && Math.abs(run.start - box.width / 2) <= 1));
    const spans = runs.slice(1, -1).map(r => r.end - r.start + 1);
    assert.ok(Math.max(...spans) - Math.min(...spans) <= 2, JSON.stringify(spans));
    if (map) {
      const probe = page.locator("#satellite-probe");
      for (const { start, end, kind } of runs.slice(2, 4)) {
        await page.mouse.click(box.x + (start + end + 1) / 2, box.y + box.height * (i ? .6 : .4));
        assert.match(await probe.textContent(), kind === "gap" ? /No valid four-band/ :
          i ? /greenness -0\.50/i : /greenness 0\.60/i);
      }
    }
  }
  assert.equal(analysis.length, 3, "no further observations requested for zoom");
});

test("changing the view, grading and undo cannot stretch or revive an NC analysis", async t => {
  const { page, frame, analysis } = await editedWindow(t, 1280);
  const image = page.locator(aerial);
  const checkSource = async () => {
    assert.ok((await image.getAttribute("href")).startsWith("blob:"));
    assert.equal(Number(await image.getAttribute("x")), 0);
    assert.ok(Number(await image.getAttribute("width")) > 1.8 * frame.width);
  };
  await page.click("#imagery-original");
  await checkSource();
  await page.selectOption("#imagery-priority", "analysis");
  assert.ok(Math.abs(Number(await image.getAttribute("width")) - frame.width) < .001);
  await page.click("#print-button");
  assert.ok((await page.getAttribute('#sheet-map [data-layer="aerial"] image', "href")).startsWith("blob:"));
  await page.click("#back-from-print");
  await page.click("#atlas-edit-tab");
  await page.click("[data-tool=grade]");
  await page.fill("#edit-radius", "100");
  await page.fill("#edit-delta", "2");
  await page.click("[data-edit=draw]");
  const box = await page.locator("#map").boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x - 40, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y, { steps: 8 });
  await page.mouse.up();
  await page.click("#field-draw-bar [data-finish]");
  await page.click("[data-edit=apply-grade]");
  await page.locator("[data-edit=undo-grade]").waitFor();
  await checkSource();
  await page.click("[data-edit=undo-grade]");
  await checkSource();
  assert.equal(analysis.length, 3);
});
