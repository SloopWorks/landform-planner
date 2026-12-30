import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
});
after(async () => browser?.close());

async function fixture(t) {
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) => {
    errors.push("Unexpected network access");
    return route.abort();
  });
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.setContent(`
    <base href="https://terrain.test/">
    <svg width="1600" height="1200" viewBox="0 0 512 384"><g data-layer="aerial"></g></svg>
    <canvas width="512" height="512" style="width:512px;height:512px"></canvas>
  `);
  for (const name of ["terrain.js", "engineering-scene.js", "terrain-detail.js", "terrain3d.js"])
    await page.addScriptTag({ path: fileURLToPath(new URL("../../" + name, import.meta.url)) });
  await page.evaluate(() => {
    window.dataset = {
      width: 2048, height: 2048, spacing: 16, columns: 128, rows: 128,
      elevationOffset: 0, elevationScale: 1, elevations: new Float32Array(128 ** 2).fill(100),
    };
    window.paint = (width, height, color, fraction = 1) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, width * fraction, height);
      return canvas;
    };
    window.crop = (bounds, pixels, color, label) => {
      const w = bounds[2] - bounds[0], h = bounds[3] - bounds[1];
      const scale = pixels / Math.max(w, h);
      const image = paint(Math.round(w * scale), Math.round(h * scale), color);
      return {
        bounds, image, sample: () => label,
        close() { window.closedCrops++; image.width = image.height = 0; },
      };
    };
    window.closedCrops = 0;
    window.selected = {
      url: paint(8, 8, "lime", .5).toDataURL(),
      imagerySpacing: 1, overviewImagerySpacing: 64,
    };
    window.LandformLandscape = { imageryView: (source) => source === dataset ? window.selected : undefined };
    window.idle = () => new Promise((resolve) =>
      setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 240));
  });
  return page;
}

test("a 2,048 px view joins bounded crops by pixel edge, retaining masks, probe ownership and good neighbors", async t => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    const calls = [];
    let active = 0, peak = 0;
    selected.request = async (bounds, pixels) => {
      calls.push([bounds, pixels]);
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      const id = (bounds[0] > 0 ? 1 : 0) + (bounds[1] > 100 ? 2 : 0);
      if (id === 3) throw Error("One unavailable tile");
      const tile = crop(bounds, pixels, ["red", "lime", "blue"][id], "tile " + id);
      if (!id) {
        tile.image.getContext("2d").clearRect(0, 0, 1, 1);
        tile.sample = (x, y) => x < 1 && y < 101 ? "" : "tile 0";
      }
      return tile;
    };
    const options = { bounds: [0, 100, 2048, 1636], pixels: 2048, imagery: true };
    const request = (opts) => LandformDetail.request(dataset, opts, new AbortController().signal);
    const imageTooLarge = await request({ ...options, display: true, pixels: 2049 });
    const projectTooLarge = await request(options);
    const noDisplay = await request({ ...options, pixels: 1024 });
    const frame = await request({ ...options, display: true });
    if (!frame?.image) return { calls };
    const ctx = frame.image.getContext("2d");
    const at = (x, y) => [...ctx.getImageData(x, y, 1, 1).data];
    const result = {
      size: [frame.image.width, frame.image.height], degraded: frame.degraded,
      blocked: [imageTooLarge, projectTooLarge, noDisplay].every((entry) => !entry?.image),
      pixels: [at(0, 0), at(1023, 767), at(1024, 767), at(1023, 768), at(1024, 768)],
      samples: [[.5, 100.5], [1023.9, 867.9], [1024, 867.9], [1023.9, 868], [1024, 868], [-1, 100]]
        .map(([x, y]) => frame.sample(x, y)),
    };
    frame.close();
    return { ...result, calls, closedCrops, peak, cleared: !frame.image.width };
  });
  assert.deepEqual(result, {
    size: [2048, 1536], degraded: true, blocked: true,
    pixels: [[0, 0, 0, 0], [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [0, 0, 0, 0]],
    samples: ["", "tile 0", "tile 1", "tile 2", "", ""],
    calls: [
      [[0, 100, 1024, 868], 1024], [[1024, 100, 2048, 868], 1024],
      [[0, 868, 1024, 1636], 1024], [[1024, 868, 2048, 1636], 1024],
    ],
    closedCrops: 3, peak: 2, cleared: true,
  });
});

test("Map shows an early crop, ignores a late date and waits for navigation before reading again", async t => {
  const page = await fixture(t);
  await page.evaluate(() => {
    window.svg = document.querySelector("svg");
    window.layer = LandformDetail.mapLayer(svg);
    window.release = Promise.withResolvers();
    window.calls = [];
    selected.imagerySpacing = .1;
    selected.request = async (bounds, pixels, signal) => {
      calls.push(signal);
      if (calls.length > 1) await release.promise;
      return crop(bounds, pixels, "lime", "first day");
    };
    layer.update(dataset, true, 4);
    layer.update(dataset, true, 4);
  });
  const patch = page.locator("[data-aerial-detail]");
  await patch.waitFor({ state: "attached" });
  assert.deepEqual(await page.evaluate(() => [layer.sample(1, 1), layer.sample(500, 380), svg.dataset.imagePitch]),
    ["first day", "", "mixed"]);
  const state = await page.evaluate(async () => {
    window.selected = {
      ...selected, url: paint(8, 8, "blue").toDataURL(),
      request: async (bounds, pixels, signal) => { calls.push(signal); return crop(bounds, pixels, "blue", "second day"); },
    };
    layer.refresh(dataset);
    layer.update(dataset, true, 4);
    const count = calls.length;
    release.resolve();
    await idle();
    return [count, calls.length, calls.every((s) => s.aborted), closedCrops, layer.sample(1, 1), svg.dataset.imagePitch];
  });
  assert.deepEqual(state, [3, 3, true, 3, "", undefined]);
  assert.equal(await patch.count(), 0);
  await page.evaluate(() => {
    svg.setAttribute("viewBox", "20 0 512 384");
    layer.update(dataset, true, 4);
  });
  await page.waitForFunction(() => layer.sample(500, 380) === "second day");
  const second = await page.evaluate(async () => {
    const count = calls.length;
    await document.querySelector("[data-aerial-detail]").decode();
    layer.update(dataset, true, 4);
    await idle();
    window.selected = { ...selected, url: null };
    layer.refresh(dataset);
    svg.setAttribute("viewBox", "40 0 512 384");
    layer.update(dataset, true, 4);
    await idle();
    return [count, calls.length, layer.sample(20, 50)];
  });
  assert.deepEqual(second, [7, 7, ""]);
  assert.equal(await patch.count(), 0);
});

test("3D suppresses the original through a dated hole, camera motion and WebGL recovery", async t => {
  const page = await fixture(t);
  await page.evaluate(() => {
    window.canvas = document.querySelector("canvas");
    const green = window.selected;
    window.selected = undefined;
    dataset.aerial = paint(8, 8, "red").toDataURL();
    const scene = {
      dataset, boundary: [[0, 0], [2048, 0], [2048, 2048], [0, 2048]],
      layers: { aerial: true, contours: false, boundary: false },
    };
    window.view = LandformTerrain3D.create(canvas);
    view.render(scene);
    view.preset("above");
    view.zoom(8);
    window.calls = [];
    window.date = {
      ...green, imagerySpacing: .25,
      async request(bounds, pixels, signal) {
        calls.push({ bounds, pixels, signal });
        const left = bounds[0] < 1024;
        return crop(bounds, pixels, left ? "blue" : "transparent", left ? "dated detail" : "");
      },
    };
    window.read = () => {
      const gl = canvas.getContext("webgl");
      const pixel = (u) => {
        const rgb = new Uint8Array(4);
        gl.readPixels(Math.floor(canvas.width * u), canvas.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgb);
        const [r, g, b, a] = rgb;
        return !a ? "empty" : g < 30 && b < 30 ? "original" :
          r < 30 && b < 30 ? "dated" : r < 30 && g < 30 ? "detail" : "terrain";
      };
      return [pixel(.25), pixel(.75)];
    };
    window.choose = (choice) => {
      window.selected = choice;
      view.refreshImagery();
      view.render(scene);
    };
  });
  await page.waitForFunction(() => read().every((x) => x === "original") && canvas.dataset.lodBounds);
  const status = await page.evaluate(async () => {
    const before = [canvas.dataset.lodCenter, canvas.dataset.lodZoom, canvas.dataset.lodMeshSpacing];
    choose(date);
    const immediate = read();
    await idle();
    const after = [canvas.dataset.lodCenter, canvas.dataset.lodZoom, canvas.dataset.lodMeshSpacing];
    return { before, immediate, after, shown: read(), calls: calls.length };
  });
  assert.deepEqual(status.before, status.after);
  assert.ok(!status.immediate.includes("original"));
  assert.deepEqual(status.shown, ["dated", "terrain"]);
  assert.equal(status.calls, 0);
  await page.evaluate(() => view.zoom(1.1));
  await page.waitForFunction(() => canvas.dataset.lodStatus === "ready" && read()[0] === "detail");
  assert.deepEqual(await page.evaluate(() => [
    read(), view.sampleImagery(1000, 1024), view.sampleImagery(1050, 1024), calls.length,
    calls.every((call) => call.pixels <= 1024), closedCrops,
  ]), [["detail", "terrain"], "dated detail", "", 4, true, 4]);
  const camera = await page.evaluate(() => {
    window.lose = canvas.getContext("webgl").getExtension("WEBGL_lose_context");
    lose.loseContext();
    return [canvas.dataset.lodZoom, canvas.dataset.lodCenter];
  });
  await page.waitForFunction(() => canvas.getAttribute("aria-busy") === "true");
  await page.evaluate(() => {
    choose({ ...date, url: null });
    lose.restoreContext();
  });
  await page.waitForFunction(() => !canvas.hasAttribute("aria-busy") && read().every((x) => x === "terrain"));
  assert.deepEqual(await page.evaluate(() => [
    [canvas.dataset.lodZoom, canvas.dataset.lodCenter], canvas.dataset.lodImageWidth,
    view.sampleImagery(1000, 1024), calls.length,
  ]), [camera, "0", "", 4]);
  const restored = await page.evaluate(async () => {
    choose(undefined);
    await idle();
    const original = read();
    delete dataset.aerial;
    choose(date);
    await idle();
    const preview = read();
    view.destroy();
    return [original, preview, calls.length];
  });
  assert.deepEqual(restored, [["original", "original"], ["dated", "terrain"], 4]);
});

test("3D requests elevation once at its own size and never passes it to an imagery provider", async t => {
  const page = await fixture(t);
  await page.evaluate(() => {
    window.reads = [];
    window.canvas = document.querySelector("canvas");
    dataset.detailSource = { elevationSpacing: 1 };
    selected.imagerySpacing = .25;
    const held = new Promise(resolve => { window.releasePhotos = resolve; });
    selected.request = async (bounds, pixels) => {
      reads.push(["image", pixels]);
      await held;
      return crop(bounds, pixels, "blue", "dated detail");
    };
    const request = LandformDetail.request;
    LandformDetail.request = async (dataset, options, signal) => {
      if (options.elevation) {
        reads.push(["ground", options.pixels, options.imagery]);
        return { bounds: options.bounds, elevation: { rows: 32, columns: 32, values: new Float32Array(1024).fill(101) } };
      }
      return request(dataset, options, signal);
    };
    window.view = LandformTerrain3D.create(canvas);
    view.render({
      dataset, boundary: [[0, 0], [2048, 0], [2048, 2048], [0, 2048]],
      layers: { aerial: true, contours: false },
    });
    view.preset("above");
    view.zoom(8);
  });
  await page.waitForFunction(() => canvas.dataset.lodGroundStatus === "refined");
  assert.equal(await page.evaluate(() => canvas.dataset.lodStatus), "loading", "ground does not wait for photographs");
  await page.evaluate(() => releasePhotos());
  await page.waitForFunction(() => canvas.dataset.lodStatus === "ready");
  const state = await page.evaluate(async () => {
    const before = [canvas.dataset.lodElevation, canvas.dataset.lodSourceSpacing, canvas.dataset.lodMeshSpacing];
    window.selected = { ...selected, url: null };
    view.refreshImagery();
    await idle();
    const after = [canvas.dataset.lodElevation, canvas.dataset.lodSourceSpacing, canvas.dataset.lodMeshSpacing];
    view.destroy();
    return { before, after, reads };
  });
  assert.deepEqual(state.before, state.after);
  assert.equal(state.before[0], "source");
  assert.deepEqual(state.reads.filter(([kind]) => kind === "ground"), [["ground", 512, false]]);
  assert.equal(state.reads.filter(([kind, size]) => kind === "image" && size <= 1024).length, 4);
});

for (const fail of [false, true]) {
  test("late elevation retains matching credits and probe after a " + (fail ? "failed" : "successful") + " preview upload", async t => {
    const page = await fixture(t);
    await page.evaluate(fail => {
      window.canvas = document.querySelector("canvas");
      dataset.detailSource = { elevationSpacing: 1 };
      selected.imagerySpacing = .25;
      window.photos = Promise.withResolvers();
      window.ground = Promise.withResolvers();
      window.uploads = [];
      window.attempts = 0;
      const texture = WebGLRenderingContext.prototype.texImage2D;
      WebGLRenderingContext.prototype.texImage2D = function (...args) {
        const image = args.at(-1);
        if (image instanceof HTMLCanvasElement && image.width > 1024) {
          if (++window.attempts === 1 && fail) throw Error("Simulated first upload failure");
          uploads.push([...image.getContext("2d").getImageData(image.width * .75, image.height * .25, 1, 1).data]);
        }
        return texture.apply(this, args);
      };
      const request = LandformDetail.request;
      LandformDetail.request = async (dataset, options, signal) => {
        if (!options.elevation) return request(dataset, options, signal);
        await ground.promise;
        return { bounds: options.bounds, elevation: { rows: 32, columns: 32, values: new Float32Array(1024).fill(101) } };
      };
      let next = 0;
      selected.request = async (bounds, pixels) => {
        const id = next++;
        if (id >= 2) await photos.promise;
        if (id === 1) window.ne = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
        const tile = crop(bounds, pixels, id === 1 ? "blue" : "red", "tile " + id);
        return { ...tile, credits: ["credit " + id] };
      };
      window.view = LandformTerrain3D.create(canvas);
      view.render({
        dataset, boundary: [[0, 0], [2048, 0], [2048, 2048], [0, 2048]],
        layers: { aerial: true, contours: false },
      });
      view.preset("above");
      view.zoom(8);
    }, fail);
    await page.waitForFunction(fail => closedCrops === 2 && attempts === 1 && (fail || canvas.imageCredits?.length === 1), fail);
    const photo = () => page.evaluate(() => [uploads.at(-1), view.sampleImagery(...ne), canvas.imageCredits]);
    const initial = fail ? [undefined, "", undefined] : [[0, 0, 0, 0], "", ["credit 0"]];
    assert.deepEqual(await photo(), initial);
    await page.evaluate(() => ground.resolve());
    await page.waitForFunction(() => canvas.dataset.lodGroundStatus === "refined");
    assert.deepEqual(await photo(), initial);
    await page.evaluate(() => photos.resolve());
    await page.waitForFunction(() => canvas.dataset.lodStatus === "ready");
    assert.deepEqual(await photo(), [[0, 0, 255, 255], "tile 1", ["credit 0", "credit 1", "credit 2", "credit 3"]]);
    await page.evaluate(() => view.destroy());
  });
}

test("a photo-only retry retires a cached ground preview and reports the study mesh", async t => {
  const page = await fixture(t);
  await page.evaluate(() => {
    window.canvas = document.querySelector("canvas");
    dataset.detailSource = { elevationSpacing: 1, imagerySpacing: .25, overviewImagerySpacing: 64 };
    window.selected = undefined;
    let reads = 0;
    LandformDetail.request = async (_, { bounds, elevation }) => {
      if (elevation) {
        if (++reads > 1) return null;
        return { bounds, elevation: { rows: 32, columns: 32, values: new Float32Array(1024).fill(101) } };
      }
      if (reads === 1) return null;
      await new Promise(resolve => { window.releasePhoto = resolve; });
      return crop(bounds, 64, "blue", "retry");
    };
    window.view = LandformTerrain3D.create(canvas);
    view.render({
      dataset, boundary: [[0, 0], [2048, 0], [2048, 2048], [0, 2048]],
      layers: { aerial: true, contours: false },
    });
    window.openDetail = () => { view.preset("above"); view.zoom(8); };
    openDetail();
  });
  await page.waitForFunction(() => canvas.dataset.lodStatus === "partial" && canvas.dataset.lodElevation === "source");
  await page.evaluate(() => view.reset());
  await page.waitForFunction(() => canvas.dataset.lodElevation === "overview");
  await page.evaluate(() => openDetail());
  await page.waitForFunction(() => window.releasePhoto && canvas.dataset.lodElevation === "source");
  const status = () => page.evaluate(() => {
    const { lodGroundStatus, lodElevation, previewOnly } = canvas.dataset;
    return [lodGroundStatus, lodElevation, Boolean(previewOnly)];
  });
  assert.deepEqual(await status(), ["refined", "source", true]);
  await page.evaluate(() => releasePhoto());
  await page.waitForFunction(() => canvas.dataset.lodStatus === "partial" && canvas.dataset.lodElevation === "native");
  assert.deepEqual(await status(), ["unavailable", "native", false]);
  await page.evaluate(() => view.destroy());
});

test("a slower fine crop survives a coarser first reply and rejects a shifted window", async t => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    const read = async (shift) => {
      selected.request = async (bounds, pixels) => {
        if (bounds[0] > 0) return crop(bounds, pixels / 2, "lime", "coarse");
        await new Promise((resolve) => setTimeout(resolve, 10));
        const result = crop(bounds, pixels, "red", "fine");
        if (shift) result.bounds[0] += 1;
        return result;
      };
      const frame = await LandformDetail.request(dataset, {
        bounds: [0, 0, 2048, 512], imagery: true, pixels: 2048, display: true,
      }, new AbortController().signal);
      const ctx = frame.image.getContext("2d");
      const at = x => [...ctx.getImageData(x, 50, 1, 1).data];
      const result = [frame.image.width, frame.degraded, at(1023), at(1024), frame.sample(1023, 50), frame.sample(1024, 50)];
      frame.close();
      return result;
    };
    return [await read(false), await read(true), closedCrops];
  });
  assert.deepEqual(result, [
    [2048, true, [255, 0, 0, 255], [0, 255, 0, 255], "fine", "coarse"],
    [2048, true, [0, 0, 0, 0], [0, 255, 0, 255], "", "coarse"],
    4,
  ]);
});

test("a retired source stops its sibling and cannot publish a late partial image", async t => {
  const page = await fixture(t);
  const state = await page.evaluate(async () => {
    const late = Promise.withResolvers();
    const signals = [];
    let progress = 0;
    selected.request = async (bounds, pixels, signal) => {
      signals.push(signal);
      if (!bounds[0]) throw Object.assign(Error("Access ended"), { reason: "retired" });
      await late.promise;
      return crop(bounds, pixels, "blue", "retired");
    };
    const reason = await LandformDetail.request(dataset, {
      bounds: [0, 0, 2048, 2048], imagery: true, pixels: 2048, display: true,
      onProgress() { progress++; },
    }, new AbortController().signal).catch((e) => e.reason);
    late.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return [reason, signals.length, signals[1].aborted, progress, closedCrops];
  });
  assert.deepEqual(state, ["retired", 2, true, 0, 1]);
});

test("3D discards late crops across a day change and releases the hidden selection", async t => {
  const page = await fixture(t);
  await page.evaluate(() => {
    window.canvas = document.querySelector("canvas");
    window.calls = [];
    window.release = Promise.withResolvers();
    window.selected = {
      ...selected, imagerySpacing: .25,
      async request(bounds, pixels, signal) {
        calls.push(signal);
        await release.promise;
        return crop(bounds, pixels, "red", "old");
      },
    };
    window.view = LandformTerrain3D.create(canvas);
    view.render({
      dataset, boundary: [[0, 0], [2048, 0], [2048, 2048], [0, 2048]],
      layers: { aerial: true, contours: false },
    });
    view.preset("above");
    view.zoom(8);
  });
  await page.waitForFunction(() => calls.length === 2);
  const state = await page.evaluate(async () => {
    window.selected = {
      ...selected, url: paint(8, 8, "blue").toDataURL(),
      async request(bounds, pixels, signal) {
        calls.push(signal);
        return crop(bounds, pixels, "blue", "new");
      },
    };
    view.refreshImagery();
    release.resolve();
    await idle();
    return [calls.length, calls.every((s) => s.aborted), closedCrops, view.sampleImagery(1000, 1000), canvas.dataset.lodImageWidth];
  });
  assert.deepEqual(state, [2, true, 2, "", "0"]);
  await page.evaluate(() => view.zoom(1.1));
  await page.waitForFunction(() => view.sampleImagery(1000, 1000) === "new" && canvas.dataset.lodStatus === "ready");
  const hidden = await page.evaluate(async () => {
    view.setVisible(false);
    const width = canvas.dataset.lodImageWidth;
    const count = calls.length;
    view.setVisible(true);
    await idle();
    const result = [width, calls.length === count, canvas.dataset.aerialStatus];
    view.destroy();
    return result;
  });
  assert.deepEqual(hidden, ["0", true, "ready"]);
});

test("an empty Map window drops the old detail, probe, credit and clip despite a late neighbor", async t => {
  const page = await fixture(t);
  await page.evaluate(() => {
    window.svg = document.querySelector("svg");
    const base = document.createElementNS(svg.namespaceURI,"image");
    base.setAttribute("href",selected.url);
    svg.querySelector("[data-layer]").append(base);
    window.layer = LandformDetail.mapLayer(svg);
    window.skipped = Promise.withResolvers();
    window.empty = Promise.withResolvers();
    window.events = [];
    svg.addEventListener("aerialdetailchange", () => events.push(svg.dataset.imagePitch ?? null));
    selected.request = async (bounds, pixels) => {
      if (bounds[0] >= 1024) {
        empty.resolve();
        return {bounds};
      }
      if (bounds[0] >= 512) await skipped.promise;
      return {...crop(bounds,pixels,"lime","previous pin"), replace:true, credits:["Imagery in west"]};
    };
    window.move = x => {
      svg.setAttribute("viewBox", x+" 0 512 384");
      layer.update(dataset,true,4);
    };
    move(0);
  });
  await page.waitForFunction(() => svg.dataset.imagePitch && layer.sample(10,5) === "previous pin");
  assert.deepEqual(await page.evaluate(() => [svg.imageCredits,svg.querySelectorAll("clipPath").length]),[["Imagery in west"],1]);
  const result = await page.evaluate(async () => {
    move(512);
    await idle();
    move(1024);
    await empty.promise;
    await idle();
    skipped.resolve();
    await idle();
    return [svg.querySelectorAll("[data-aerial-detail], clipPath, [clip-path]").length,
      svg.dataset.imagePitch,svg.imageCredits,layer.sample(10,5),layer.sample(530,5),events];
  });
  assert.deepEqual(result,[0,undefined,undefined,"","",["1",null]]);
});

test("a zoom grid retains distinct Sentinel delivery spacing even on one day", async t => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    const testWindow = async (east, sameId) => {
      selected.request = async (bounds, pixels) => {
        const tile = crop(bounds,pixels,"red","clear");
        const id = sameId || !bounds[0] ? "A" : "B";
        tile.contributors = [{
          id, date:"2024-06-01", product:"satellite", delivered:bounds[0] ? east : 20,
        }];
        return tile;
      };
      const frame = await LandformDetail.request(dataset, {
        bounds:[0,0,2048,512], pixels:2048, imagery:true, display:true,
      }, new AbortController().signal);
      const answer = [frame.degraded, frame.contributors.map(c => c.delivered ?? null)];
      frame.close();
      return answer;
    };
    return [await testWindow(10,false), await testWindow(20,false), await testWindow(10,true)];
  });
  assert.deepEqual(result, [[true,[20,10]], [false,[20,20]], [true,[null]]]);
});
