import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
});
after(async () => browser?.close());

// Read the actual composite, including the base photograph and terrain. The
// detail image alone is transparent for both a verified gap and a failed read.
async function pixels(page) {
  await page.evaluate(() => Promise.all([...document.querySelectorAll("image")].map(image => image.decode())));
  const png = await page.locator("#surface").screenshot();
  return page.evaluate(async data => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    const canvas = document.createElement("canvas");
    const w = canvas.width = image.width;
    const h = canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    function at(x, y) {
      const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
      if (r > 200 && g < 5 && b < 5) return "overview";
      if (b > 200 && r < 5 && g < 5) return "detail";
      if (g > 200 && r < 5 && b < 5) return "new date";
      if (r > 130 && r < 220 && g > r && b <= r) return "ground";
      return [r, g, b];
    }
    return [at(w / 10, h / 4), at(w / 2 - 1, h / 4), at(w / 2, h / 4), at(w * .9, h / 4),
      at(w / 4, h * .75), at(w * .75, h * .75)];
  }, png.toString("base64"));
}

for (const mode of ["Map", "3D"]) test(mode + " respects verified gaps at a shared edge and fallback elsewhere", async t => {
  const page = await browser.newPage({ viewport: { width: 768, height: 768 } });
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  await page.route("**/*", route => { errors.push("Unexpected network access"); return route.abort(); });
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.setContent('<base href="https://terrain.test/">' + (mode === "Map" ?
    '<body style="margin:0"><svg id="surface" width="768" height="768" viewBox="768 768 512 512">' +
      '<g data-layer="hillshade"><rect width="2048" height="2048" fill="#aabba0"/></g></svg>' :
    '<canvas id="surface" width="320" height="320" style="width:320px;height:320px"></canvas>'));
  for (const script of ["terrain.js", "graphics.js", "engineering-scene.js", "terrain-detail.js", "terrain3d.js"])
    await page.addScriptTag({ path: fileURLToPath(new URL("../../" + script, import.meta.url)) });
  await page.evaluate(mode => {
    const map = mode === "Map";
    const surface = document.querySelector("#surface");
    const dataset = {
      width: 2048, height: 2048, spacing: 16, columns: 128, rows: 128,
      elevationOffset: 0, elevationScale: 1, elevations: new Float32Array(128 ** 2).fill(100),
    };
    function paint(size, color) {
      const image = document.createElement("canvas");
      image.width = image.height = size;
      const ctx = image.getContext("2d");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, size, size);
      return image;
    }
    const gate = Promise.withResolvers(), late = Promise.withResolvers();
    window.release = gate.resolve;
    const signals = [];
    const urls = new Set();
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url = create(blob); urls.add(url); return url; };
    URL.revokeObjectURL = url => { urls.delete(url); revoke(url); };
    let closed = 0;
    let selected = {
      url: paint(8, "red").toDataURL(), imagerySpacing: .4, overviewImagerySpacing: 64,
      async request(bounds, pixels, signal) {
        signals.push(signal);
        // The next two zooms fit in single windows. Hold the second one
        // past the change of date, even if its caller has cancelled.
        if (signals.length > 4) {
          if (signals.length > 5) await late.promise;
          const image = paint(pixels, "transparent");
          return { bounds, image, replace: true, credits: signals.length > 5 ? ["Fixture late"] : [],
            sample: () => "verified gap",
            close() { closed++; image.width = image.height = 0; } };
        }
        const id = Number(bounds[0] >= 1024) + 2 * Number(bounds[1] >= 1024);
        if (id !== 1) await gate.promise;
        if (id === 3) throw Error("Missing southeast");
        const image = paint(pixels, id === 2 ? "transparent" : "blue");
        image.getContext("2d").clearRect(id ? 0 : pixels / 2, 0, pixels / 2, pixels);
        return {
          bounds, image, ...(id === 2 ? {} : { replace: true }),
          credits: id === 2 ? undefined : ["Fixture program", id === 1 ? "Fixture east" : "Fixture west"],
          sample: () => id === 2 ? "" : "mask " + id,
          close() { closed++; image.width = image.height = 0; },
        };
      },
    };
    window.LandformLandscape = { imageryView: () => selected };
    const view = map ? LandformDetail.mapLayer(surface) : LandformTerrain3D.create(surface);
    const recordCredits = () => {
      window.credited = surface.imageCredits?.slice() ?? [];
      if (surface.outerHTML.includes("Fixture") || credited.includes("Fixture late")) throw Error("Leaked credits");
    };
    surface.addEventListener(map ? "aerialdetailchange" : "terraindetailchange", recordCredits);
    surface.addEventListener("aerialstatuschange", recordCredits);
    window.sample = (x, y) => map ? view.sample(x, y) : view.sampleImagery(x, y);
    window.ready = () => map || surface.dataset.aerialStatus === "ready";
    window.zoom = size => {
      if (!map) return view.zoom(2);
      const start = 1024 - size / 2;
      surface.setAttribute("viewBox", [start, start, size, size].join(" "));
      view.update(dataset, true, 2048 / size);
    };
    window.pending = () => signals.length === 6;
    window.cleanup = () => [signals.length, signals.at(-1).aborted, closed, urls.size,
      sample(1024, 1024), surface.dataset.imagePitch ?? "", surface.imageCredits, credited];
    window.changeDate = () => {
      selected = { ...selected, url: paint(8, "lime").toDataURL() };
      if (map) {
        view.refresh(dataset);
        if (surface.querySelector("clipPath, [clip-path], [data-aerial-detail]")) throw Error("Stale crop");
        LandformGraphics.addAerial(surface, dataset, selected.url);
      } else view.refreshImagery();
      late.resolve();
    };
    if (map) {
      LandformGraphics.addAerial(surface, dataset, selected.url);
      view.update(dataset, true, 4);
    } else {
      view.render({ dataset, boundary: [[0, 0], [2048, 0], [2048, 2048], [0, 2048]],
        layers: { aerial: true, contours: false, boundary: false } });
      view.preset("above");
      view.zoom(8);
    }
  }, mode);
  await page.waitForFunction(() => ready() && sample(1100, 900) === "mask 1");
  const early = await pixels(page);
  assert.deepEqual(await page.evaluate(() => credited), ["Fixture program", "Fixture east"]);
  await page.evaluate(() => release());
  await page.waitForFunction(() => sample(940, 900) === "mask 0");
  const final = await pixels(page);
  assert.deepEqual(await page.evaluate(() => credited), ["Fixture program", "Fixture west", "Fixture east"]);
  assert.equal(await page.locator("#surface").getAttribute("data-image-pitch"), "mixed");
  await page.evaluate(() => zoom(256));
  await page.waitForFunction(() => sample(1024, 1024) === "verified gap");
  assert.deepEqual(await pixels(page), Array(6).fill("ground"));
  assert.deepEqual(await page.evaluate(() => credited), []);
  await page.evaluate(() => zoom(128));
  await page.waitForFunction(() => pending());
  await page.evaluate(() => changeDate());
  await page.waitForFunction(() => ready() && cleanup()[2] === 5);
  assert.deepEqual(await page.evaluate(() => cleanup()), [6, true, 5, 0, "", "", undefined, []]);
  assert.deepEqual(await pixels(page), Array(6).fill("new date"));
  assert.deepEqual(early, ["overview", "overview", "ground", "detail", "overview", "overview"]);
  assert.deepEqual(final, ["detail", "ground", "ground", "detail", "overview", "overview"]);
});

test("Map clips both halves on an unsplit axis and drops a displaced neighbor and its credit", async t => {
  const page = await browser.newPage({ viewport: { width: 768, height: 768 } });
  t.after(() => page.close());
  await page.route("**/*", route => route.abort());
  await page.setContent('<svg id="surface"><rect width="1024" height="1024" fill="#aabba0"/>' +
    '<g data-layer="aerial"><image width="1024" height="1024"/></g></svg>');
  await page.addScriptTag({ path: fileURLToPath(new URL("../../terrain-detail.js", import.meta.url)) });
  await page.evaluate(() => {
    const surface = document.querySelector("svg");
    const layer = LandformDetail.mapLayer(surface);
    const dataset = { width: 1024, height: 1024, spacing: 16 };
    const base = document.createElement("canvas");
    base.width = base.height = 8;
    const ctx = base.getContext("2d");
    ctx.fillStyle = "red";
    ctx.fillRect(0, 0, 8, 8);
    const view = { url: base.toDataURL(), imagerySpacing: .4, overviewImagerySpacing: 64,
      async request(bounds, pixels) {
        const image = document.createElement("canvas");
        image.width = image.height = pixels;
        const shifted = bounds[0] > 0 || bounds[1] > 0;
        if (shifted) bounds[0]++;
        const paint = image.getContext("2d");
        if (view.imagerySpacing === 16) {
          paint.fillStyle = "blue";
          paint.fillRect(0, 0, pixels, pixels);
          paint.clearRect(pixels / 2, 0, 1, pixels);
        } else paint.fillRect(0, 0, 1, 1);
        return { bounds, image, replace: true, credits: [shifted ? "Displaced" : "Registered"] };
      },
    };
    surface.querySelector("image").setAttribute("href", view.url);
    window.LandformLandscape = { imageryView: () => view };
    window.split = (width, height) => {
      if (width === height) view.imagerySpacing = 16;
      surface.setAttribute("width", 1.5 * width);
      surface.setAttribute("height", 1.5 * height);
      surface.setAttribute("viewBox", [0, 0, width, height].join(" "));
      layer.update(dataset, true, 4);
    };
    window.clear = () => layer.clear();
  });
  for (const horizontal of [true, false]) {
    await page.evaluate(horizontal => horizontal ? split(512, 256) : split(256, 512), horizontal);
    await page.waitForFunction(() => surface.imageCredits?.length);
    assert.deepEqual(await page.evaluate(() => surface.imageCredits), ["Registered"]);
    assert.deepEqual(await pixels(page), horizontal
      ? ["ground", "ground", "overview", "overview", "ground", "overview"]
      : ["ground", "ground", "ground", "ground", "overview", "overview"]);
    await page.evaluate(() => clear());
    assert.deepEqual(await pixels(page), Array(6).fill("overview"));
    assert.equal(await page.evaluate(() => surface.imageCredits), undefined);
  }
  // A magnified one-sample gap must stay distinct from the adjacent image.
  await page.evaluate(() => split(512, 512));
  await page.waitForFunction(() => surface.imageCredits?.length);
  assert.deepEqual((await pixels(page)).slice(1, 3), ["detail", "ground"]);
});
