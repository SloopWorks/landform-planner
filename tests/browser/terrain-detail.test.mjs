import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { before, after, test } from "node:test";
import { chromium } from "playwright";
import { verifyMapAerial } from "./map-detail-2d.mjs";

// The standalone property and its tiles can be tested from source. LANDFORM_URL
// runs the same journeys through a Worker preview or a deployed release.
const project = new URL("../../", import.meta.url);
const tilePattern = /\/assets\/transou-detail\/(2|1|0\.5)\/(\d+)-(\d+)\.jpg$/;
const mediaTypes = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".jpg": "image/jpeg", ".png": "image/png", ".json": "application/json",
};
const fieldWidth = 4000;
const fieldHeight = 2400;
let browser, server, url;

before(async () => {
  url = process.env.LANDFORM_URL;
  if (!url) {
    server = createServer(async (request, response) => {
      const path = new URL(request.url, "http://127.0.0.1").pathname;
      const fileName = path === "/" ? "/index.html" : path;
      const contentType = mediaTypes[extname(fileName)];
      if (!contentType || !/^\/[\w./-]+$/.test(fileName) || fileName.includes("/.")) {
        response.writeHead(404).end();
        return;
      }
      try {
        const contents = await readFile(new URL("." + fileName, project));
        response.writeHead(200, { "Content-Type": contentType }).end(contents);
      } catch {
        response.writeHead(404).end();
      }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    url = "http://127.0.0.1:" + server.address().port;
  }
  browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
});

after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

async function newPage(t, viewport = { width: 1366, height: 768 }) {
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  return page;
}

async function observeGL(page) {
  await page.addInitScript(() => {
    const terrain = { uploads: [], draws: 0, elements: 0, meshes: 0, matrix: null, imageFrame: null };
    window.terrainTest = terrain;
    const gl = WebGLRenderingContext.prototype;
    const { texImage2D, drawElements, uniformMatrix4fv, getUniformLocation, uniform4f } = gl;
    const frames = new WeakSet();
    const bufferData = gl.bufferData;
    gl.bufferData = function (...args) {
      if (this.canvas.id === "terrain-3d" && args[0] === this.ELEMENT_ARRAY_BUFFER && args[2] === this.STATIC_DRAW) {
        terrain.meshes++;
        terrain.indexBytes = args[1].BYTES_PER_ELEMENT;
      }
      return bufferData.apply(this, args);
    };
    gl.texImage2D = function (...args) {
      const result = texImage2D.apply(this, args);
      if (this.canvas.id === "terrain-3d") {
        const source = args[5];
        terrain.uploads.push(args.length === 6
          ? [source.naturalWidth || source.width, source.naturalHeight || source.height]
          : [args[3], args[4]]);
      }
      return result;
    };
    gl.drawElements = function (...args) {
      if (this.canvas.id === "terrain-3d") {
        terrain.elements = args[1];
        terrain.drawBytes = args[2] === this.UNSIGNED_INT ? 4 : args[2] === this.UNSIGNED_SHORT ? 2 : 0;
        terrain.draws++;
      }
      return drawElements.apply(this, args);
    };
    gl.uniformMatrix4fv = function (...args) {
      if (this.canvas.id === "terrain-3d") terrain.matrix = Array.from(args[2]);
      return uniformMatrix4fv.apply(this, args);
    };
    gl.getUniformLocation = function (program, name) {
      const location = getUniformLocation.call(this, program, name);
      if (location && name === "uDetailFrame" && this.canvas.id === "terrain-3d") frames.add(location);
      return location;
    };
    gl.uniform4f = function (location, ...values) {
      if (location && frames.has(location)) terrain.imageFrame = values;
      return uniform4f.call(this, location, ...values);
    };
  });
}

async function enterTerrain(page) {
  await page.goto(url);
  const canvas = page.locator("#terrain-3d");
  await page.locator("#view-terrain").click();
  await canvas.waitFor({ state: "visible" });
  await page.locator("#terrain-surface").selectOption("aerial");
  await page.waitForFunction(() => {
    const data = document.querySelector("#terrain-3d").dataset;
    return data.aerialStatus === "ready" && data.lodStatus === "overview";
  });
  return canvas;
}

async function readDetail(canvas) {
  return canvas.evaluate(element => {
    const data = element.dataset;
    return {
      status: data.lodStatus,
      elevation: data.lodElevation,
      bounds: JSON.parse(data.lodBounds || "null"),
      meshSpacing: Number(data.lodMeshSpacing),
      baseSpacing: Number(data.lodBaseSpacing),
      vertices: Number(data.lodVertices),
      triangles: Number(data.lodTriangles),
      width: Number(data.lodImageWidth),
      height: Number(data.lodImageHeight),
      imageBounds: JSON.parse(data.lodImageBounds || "null"),
      center: JSON.parse(data.lodCenter || "null"),
      zoom: Number(data.lodZoom),
    };
  });
}

async function waitForFrame(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function zoomIn(page, clicks = 8) {
  for (let click = 0; click < clicks; click++) {
    await page.locator("#zoom-in").click();
  }
}

async function getFrame(canvas, fileName) {
  const data = await canvas.evaluate(element => element.toDataURL("image/png"));
  const image = Buffer.from(data.split(",")[1], "base64");
  if (process.env.LANDFORM_ARTIFACTS) {
    const directory = process.env.LANDFORM_ARTIFACTS;
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, fileName), image);
  }
  return image;
}

class TileGate {
  pending = [];
  requests = [];
  #respond;

  async attach(page) {
    await page.route(url => tilePattern.test(url.pathname), route => {
      const pathname = new URL(route.request().url()).pathname;
      const tile = tilePattern.exec(pathname);
      if (!tile) return route.continue();
      this.requests.push(tile.slice(1).map(Number));
      if (this.#respond) return this.#respond(route);
      return new Promise(resolve => this.pending.push({ route, resolve }));
    });
  }

  async open(respond = route => route.continue().catch(() => {})) {
    this.#respond = respond;
    await Promise.all(this.pending.splice(0).map(async ({ route, resolve }) => {
      try {
        await respond(route);
      } finally {
        resolve();
      }
    }));
  }
}

function assertRegistered(detail, requests, glImageFrame) {
  const [left, top, right, bottom] = detail.imageBounds;
  assert.ok(left >= 0 && top >= 0 && right <= fieldWidth && bottom <= fieldHeight);
  assert.ok(left < right && top < bottom);
  assert.ok(detail.width > 0 && detail.height > 0);
  assert.ok(detail.width <= 1024 && detail.height <= 1024);
  const [x, y] = detail.center;
  assert.ok(x >= left && x <= right && y >= top && y <= bottom);
  const cellX = (right - left) / detail.width;
  const cellY = (bottom - top) / detail.height;
  // Composition can round independently to the nearest whole pixel.
  assert.ok(Math.abs(cellX - cellY) <= Math.max(cellX, cellY) *
    (1 / detail.width + 1 / detail.height + .002), "detail texture pixels are square in the terrain frame");
  const tilesWithinExtent = requests.every(([spacing, col, row]) =>
    col * 512 * spacing < fieldWidth && row * 512 * spacing < fieldHeight);
  assert.ok(tilesWithinExtent, "detail only addresses tiles belonging to the property");
  const expected = [left / fieldWidth, top / fieldHeight, (right - left) / fieldWidth, (bottom - top) / fieldHeight];
  assert.deepEqual(glImageFrame, expected, "the shader receives the registered north-up frame normalized to the full property extent");
}

test("the default property's aerial and mesh sharpen inside the 3D camera window", async t => {
  const page = await newPage(t);
  await observeGL(page);
  const gate = new TileGate();
  await gate.attach(page);
  t.after(() => gate.open(route => route.abort().catch(() => {})));

  const canvas = await enterTerrain(page);
  await waitForFrame(page);
  const overview = await readDetail(canvas);
  const overviewGL = await page.evaluate(() => window.terrainTest);
  assert.equal(overview.width, 0);
  assert.equal(overview.imageBounds, null);
  assert.equal(overviewGL.elements, overview.triangles * 3);
  await getFrame(canvas, "terrain-overview.png");
  assert.equal(gate.requests.length, 0, "overview does not request any high-resolution tiles");

  // Request one window. Spaced clicks can install an intermediate mesh
  // before the final camera's debounce, even while every photo is held.
  await page.locator("#zoom-in").evaluate(button => {
    for (let i = 0; i < 11; i++) button.click();
  });
  await page.waitForFunction(() => {
    const data = document.querySelector("#terrain-3d").dataset;
    // A view can report its new zoom while an earlier refinement is still displayed.
    return Number(data.lodZoom) >= 16 && data.lodBounds && Number(data.lodMeshSpacing) < Number(data.lodBaseSpacing) / 2;
  });
  await waitForFrame(page);
  const zoomed = await readDetail(canvas);
  const zoomGL = await page.evaluate(() => window.terrainTest);
  const before = await getFrame(canvas, "terrain-zoom-overview-aerial.png");
  assert.equal(zoomed.width, 0, "overview imagery stays visible while details load");
  assert.equal(zoomed.elevation, "native", "the zoomed mesh samples the bundled LiDAR grid");
  assert.ok(zoomed.meshSpacing < overview.meshSpacing / 2, "zoom meaningfully reduces terrain sample spacing");
  assert.ok(zoomed.vertices > 0 && zoomed.vertices < 160000);
  assert.equal(zoomGL.indexBytes, zoomed.vertices > 65535 ? 4 : 2);
  assert.equal(zoomGL.drawBytes, zoomGL.indexBytes);
  assert.ok(zoomed.vertices * 40 + zoomGL.elements * zoomGL.indexBytes < 11 * 1024 ** 2);
  assert.equal(zoomGL.elements, zoomed.triangles * 3);
  assert.ok(zoomGL.meshes > overviewGL.meshes, "zoom installed the new terrain window");
  assert.ok(zoomGL.draws > overviewGL.draws);
  assert.notDeepEqual(zoomGL.matrix, overviewGL.matrix);

  await gate.open();
  await page.waitForFunction(() => {
    const data = document.querySelector("#terrain-3d").dataset;
    return data.lodStatus === "ready" && Number(data.lodImageWidth) > 0;
  });
  await waitForFrame(page);
  const refined = await readDetail(canvas);
  const refinedGL = await page.evaluate(() => window.terrainTest);
  const final = await getFrame(canvas, "terrain-zoom-detailed-aerial.png");
  assert.ok(gate.requests.length > 0);
  assertRegistered(refined, gate.requests, refinedGL.imageFrame);
  assert.deepEqual(refined.bounds, zoomed.bounds, "the same ground window spans both photo states");
  assert.equal(refinedGL.meshes, zoomGL.meshes, "a sharper photo on the same window leaves mesh buffers alone");
  const overviewWidth = Math.max(...overviewGL.uploads.map(([width]) => width));
  const zoomedWidth = refined.imageBounds[2] - refined.imageBounds[0];
  const aerialOverviewSpacing = fieldWidth / overviewWidth;
  const aerialDetailSpacing = zoomedWidth / refined.width;
  assert.ok(overviewWidth > 0 && aerialDetailSpacing < aerialOverviewSpacing / 2,
    "the detail texture contains at least twice the linear aerial sampling density");
  t.diagnostic("Zoom " + refined.zoom.toFixed(1) + "× · mesh " + overview.meshSpacing.toFixed(2) +
    " → " + refined.meshSpacing.toFixed(2) + " ft/sample · aerial " + aerialOverviewSpacing.toFixed(2) +
    " → " + aerialDetailSpacing.toFixed(2) + " ft/pixel · " + refined.width + "×" + refined.height + " registered pixels");
  assert.deepEqual(refined.center, zoomed.center);
  assert.equal(refined.zoom, zoomed.zoom);
  assert.deepEqual(refinedGL.matrix, zoomGL.matrix, "the compared frames use the same camera");
  assert.ok(refinedGL.uploads.some(([w, h]) => w === refined.width && h === refined.height), "detail reaches the WebGL texture");
  assert.notDeepEqual(before, final, "loaded image actually changes the displayed surface pixels");

  await canvas.press("ArrowRight");
  await waitForFrame(page);
  const orbited = await page.evaluate(() => window.terrainTest.matrix);
  assert.notDeepEqual(orbited, refinedGL.matrix, "the camera can orbit while zoomed");
  await canvas.press("Control+ArrowRight");
  await waitForFrame(page);
  assert.notDeepEqual((await readDetail(canvas)).center, refined.center, "keyboard controls can pan the 3D view");
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + box.width * .28, box.y + box.height * .5);
  await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .72, box.y + box.height * .5, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await page.waitForFunction(previous => {
    const data = document.querySelector("#terrain-3d").dataset;
    const center = JSON.parse(data.lodCenter);
    const bounds = JSON.parse(data.lodImageBounds || "null");
    return data.lodStatus === "ready" && bounds &&
      center.some((position, index) => Math.abs(position - previous.center[index]) > 1) &&
      bounds.some((position, index) => Math.abs(position - previous.imageBounds[index]) > 1);
  }, refined);
  const panned = await readDetail(canvas);
  const pannedFrame = await page.evaluate(() => window.terrainTest.imageFrame);
  assertRegistered(panned, gate.requests, pannedFrame);
  assert.equal(panned.zoom, refined.zoom, "panning changes position without changing zoom");

  await page.locator("#fit-map").click();
  await page.waitForFunction(() => document.querySelector("#terrain-3d").dataset.lodStatus === "overview");
  assert.deepEqual(await readDetail(canvas), overview, "reset restores the overview mesh, target, and base imagery");
});

test("a rapid camera reset and changing properties discard stale tile requests", async t => {
  const page = await newPage(t);
  const gate = new TileGate();
  await gate.attach(page);
  t.after(() => gate.open(route => route.abort().catch(() => {})));
  const canvas = await enterTerrain(page);
  const overview = await readDetail(canvas);
  await page.evaluate(() => {
    const detail = window.LandformDetail;
    const request = detail.request;
    const trace = { windows: [], hold: false };
    window.detailRequestTrace = trace;
    detail.request = (dataset, options, signal) => {
      const entry = { signal, held: trace.hold, closed: false };
      trace.windows.push(entry);
      if (!entry.held) return request(dataset, options, signal);
      return new Promise(resolve => {
        entry.complete = () => {
          const image = document.createElement("canvas");
          image.width = image.height = 24;
          const ctx = image.getContext("2d");
          ctx.fillStyle = "#ff00ff";
          ctx.fillRect(0, 0, image.width, image.height);
          resolve({ bounds: options.bounds, image, close: () => { entry.closed = true; } });
        };
      });
    };
  });

  await Promise.all([
    page.waitForRequest(request => tilePattern.test(new URL(request.url()).pathname)),
    zoomIn(page)
  ]);
  const active = await page.waitForFunction(() => {
    const id = window.detailRequestTrace.windows.findLastIndex(entry => !entry.signal.aborted);
    return id >= 0 && { id };
  });
  const { id } = await active.jsonValue();
  await page.locator("#fit-map").click();
  await page.waitForFunction(index => window.detailRequestTrace.windows[index].signal.aborted, id);
  await page.waitForFunction(() => document.querySelector("#terrain-3d").dataset.lodStatus === "overview");
  assert.deepEqual(await readDetail(canvas), overview);
  assert.ok(gate.requests.length <= 32, "nearby zoom levels share a bounded tile request budget");
  await gate.open();

  await page.evaluate(() => { window.detailRequestTrace.hold = true; });
  await zoomIn(page);
  const late = await page.waitForFunction(() => {
    const id = window.detailRequestTrace.windows.findLastIndex(entry => entry.held && !entry.signal.aborted);
    return id >= 0 && { id };
  });
  const { id: lateId } = await late.jsonValue();
  await page.locator("#atlas-property-menu summary").click();
  await page.locator("#sample-button").click();
  await page.waitForFunction(() => !document.querySelector("#site-title").textContent.includes("3805 Transou"));
  await page.waitForFunction(index => window.detailRequestTrace.windows[index].signal.aborted, lateId);
  if (!(await canvas.isVisible())) await page.locator("#view-terrain").click();
  await page.waitForFunction(() => {
    const data = document.querySelector("#terrain-3d").dataset;
    return data.lodStatus === "overview" && data.aerialStatus === "ready";
  });

  await waitForFrame(page);
  const sample = await readDetail(canvas);
  const before = await canvas.evaluate(element => element.toDataURL());
  // A provider that completes despite cancellation must release its image
  // without painting it on the replacement property.
  await page.evaluate(index => window.detailRequestTrace.windows[index].complete(), lateId);
  await page.waitForFunction(index => window.detailRequestTrace.windows[index].closed, lateId);
  await waitForFrame(page);
  assert.equal(sample.width, 0);
  assert.equal(sample.imageBounds, null);
  assert.deepEqual(await readDetail(canvas), sample);
  assert.equal(await canvas.evaluate(element => element.toDataURL()), before);
});

test("one missing tile retains its sharp neighbor and uses only the matching parent quadrant", async t => {
  const page = await newPage(t);
  await page.route("**/transou-detail/0.5/1-0.jpg", route => route.fulfill({status:404}));
  await page.goto(url);
  const result = await page.evaluate(async () => {
    const detail = await window.LandformDetail.request(window.LandformTransou,
      {bounds:[0,0,512,256], pixels:1024, imagery:true}, new AbortController().signal);
    const ctx = detail.image.getContext("2d");
    const expected = document.createElement("canvas");
    expected.width = 1024;
    expected.height = 512;
    const reference = expected.getContext("2d");
    for (const step of ["0.5", "1"]) {
      const tile = await createImageBitmap(await (await fetch("assets/transou-detail/" + step + "/0-0.jpg")).blob());
      if (step === "0.5") reference.drawImage(tile, 0, 0);
      else reference.drawImage(tile, 256, 0, 256, 256, 512, 0, 512, 512);
      tile.close();
    }
    const pixels = ctx.getImageData(0, 0, 1024, 512).data;
    const wanted = reference.getImageData(0, 0, 1024, 512).data;
    const matches = pixels.every((v,i) => Math.abs(v - wanted[i]) <= 1);
    detail.close();
    return {matches, degraded: detail.degraded, closed: !detail.image.width};
  });
  assert.deepEqual(result, { matches: true, degraded: true, closed: true });
});

test("missing tile and parent leave the overview visible through a clipped edge", async t => {
  const page = await newPage(t);
  for (const path of ["0.5/15-9.jpg","1/7-4.jpg"])
    await page.route("**/transou-detail/" + path, route => route.fulfill({status:404}));
  await page.goto(url);
  const result = await page.evaluate(async () => {
    const detail = await window.LandformDetail.request(window.LandformTransou,
      {bounds:[3584,2304,4000,2400], pixels:832, imagery:true}, new AbortController().signal);
    const ctx = detail.image.getContext("2d");
    const alpha = x => ctx.getImageData(x, 50, 1, 1).data[3];
    const checks = [detail.degraded, alpha(0), alpha(510), alpha(514), alpha(831)];
    detail.close();
    return checks;
  });
  assert.deepEqual(result, [true, 255, 255, 0, 0]);
});

test("a broad bundled window stays within the canvas budget without a gap at either join", async t => {
  const page = await newPage(t, { width: 375, height: 812 });
  await page.goto(url);
  const stats = await page.evaluate(async () => {
    const proto = CanvasRenderingContext2D.prototype;
    const draw = proto.drawImage;
    let largest = 0;
    const scratch = new Set();
    proto.drawImage = function (source, ...args) {
      if (source instanceof ImageBitmap) scratch.add(this.canvas);
      largest = Math.max(largest, this.canvas.width, this.canvas.height);
      return draw.call(this, source, ...args);
    };
    const bounds = [401.375, 170.125, 1647.375, 1416.125];
    const frame = await window.LandformDetail.request(window.LandformTransou,
      { bounds, pixels: 2048, imagery: true, display: true }, new AbortController().signal);
    proto.drawImage = draw;
    const { width, height } = frame.image;
    const context = frame.image.getContext("2d");
    const alpha = (x, y, w, h) => context.getImageData(x, y, w, h).data
      .every((value, i) => i % 4 !== 3 || value === 255);
    const opaque = alpha(0, height / 2 - 1, width, 2) && alpha(width / 2 - 1, 0, 2, height);
    const released = [...scratch].every(canvas => canvas.width === 0 && canvas.height === 0);
    frame.close();
    return { width, height, opaque, largest, released };
  });
  assert.ok(stats.width > 1662 && stats.width === stats.height && stats.width <= 2048);
  assert.ok(stats.opaque, "both sides of each join retain their registered photography");
  assert.ok(stats.largest <= 2048, "largest decoded canvas edge " + stats.largest);
  assert.ok(stats.released);
});

test("missing detail imagery leaves the usable base aerial and adaptive LiDAR mesh", async t => {
  const page = await newPage(t, { width: 390, height: 844 });
  const gate = new TileGate();
  await gate.attach(page);
  await gate.open(route => route.fulfill({ status: 404, body: "No detail tile" }));

  const canvas = await enterTerrain(page);
  const overview = await readDetail(canvas);
  await Promise.all([
    page.waitForResponse(response => tilePattern.test(new URL(response.url()).pathname) && response.status() === 404),
    zoomIn(page)
  ]);
  await page.waitForFunction(() => {
    const data = document.querySelector("#terrain-3d").dataset;
    return Number(data.lodZoom) >= 8 && ["partial", "fallback", "local"].includes(data.lodStatus);
  });
  const degraded = await readDetail(canvas);
  assert.ok(gate.requests.length > 0);
  assert.ok(degraded.meshSpacing < overview.meshSpacing);
  assert.equal(degraded.width, 0);
  assert.equal(await canvas.getAttribute("data-aerial-status"), "ready");
  await canvas.press("Home");
  await page.waitForFunction(() => document.querySelector("#terrain-3d").dataset.lodStatus === "overview");
  assert.deepEqual(await readDetail(canvas), overview);
});

test("WebGL context restoration recreates the aerial and mesh at the current camera", async t => {
  const page = await newPage(t);
  await observeGL(page);
  const canvas = await enterTerrain(page);
  await zoomIn(page);
  await page.waitForFunction(() => document.querySelector("#terrain-3d").dataset.lodStatus === "ready");
  const beforeLoss = await readDetail(canvas);
  const previousDraws = await page.evaluate(() => window.terrainTest.draws);
  const hasExtension = await canvas.evaluate(element => {
    window.terrainContextLoss = element.getContext("webgl").getExtension("WEBGL_lose_context");
    window.terrainContextLoss?.loseContext();
    return Boolean(window.terrainContextLoss);
  });
  if (!hasExtension) {
    t.skip("this Chromium WebGL implementation cannot simulate a context loss");
    return;
  }
  await page.waitForFunction(() => document.querySelector("#terrain-3d").getAttribute("aria-busy") === "true");
  await page.evaluate(() => window.terrainContextLoss.restoreContext());
  await page.waitForFunction(priorDraws => {
    const canvas = document.querySelector("#terrain-3d");
    return canvas.dataset.aerialStatus === "ready" && canvas.dataset.lodStatus === "ready" &&
      !canvas.hasAttribute("aria-busy") && window.terrainTest.draws > priorDraws;
  }, previousDraws);
  await waitForFrame(page);
  const restored = await readDetail(canvas);
  assert.deepEqual(restored, beforeLoss);
  assert.equal(await page.evaluate(() => window.terrainTest.elements), restored.triangles * 3);
});

test("without WebGL the planner still opens the default property map", async t => {
  const page = await newPage(t);
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type === "webgl" || type === "webgl2" ? null : getContext.call(this, type, ...args);
    };
  });
  await page.goto(url);
  assert.match(await page.locator("#site-title").textContent(), /3805 Transou/);
  assert.equal(await page.locator("#view-terrain").isDisabled(), true);
  assert.equal(await page.locator("#map").isVisible(), true);
  await page.locator("#zoom-in").click();
  assert.equal(await page.locator("#map").isVisible(), true);
});

test("2D aerial detail stays registered, refines and resets", async t =>
  verifyMapAerial(await newPage(t), url));

test("all layers off clears reference contours, design and base surfaces across map, terrain and reload", async t => {
  const page = await newPage(t);
  await page.addInitScript(() => {
    const gl = WebGLRenderingContext.prototype;
    const original = gl.getUniformLocation;
    gl.getUniformLocation = function (program, name) {
      if (this.canvas.id === "terrain-3d" && name === "uHillshade") window.testGroundProgram = program;
      return original.call(this, program, name);
    };
  });
  // Use a deterministic reference image, including when the provider is unreachable.
  await page.route("**/api/reference/us-contour-2?**", route => route.fulfill({
    contentType: "image/png",
    body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFUlEQVR4nGP8z8DwnwEJMCFziBMAAIPRAgYEvCRHAAAAAElFTkSuQmCC", "base64"),
  }));
  await page.goto(url);
  const button = page.locator("#layers-button");
  const panel = page.locator("#layers-panel");
  await button.click();
  await panel.locator(".ft-open").click();
  await page.locator('#ft-mode').selectOption("gray");
  await panel.getByRole("checkbox", {name:"U.S. 2 ft contours"}).check();
  await page.waitForFunction(() => document.querySelector('.ft-reference input[data-reference="us-contour-2"]').closest(".ft-reference").querySelector("small").textContent === "");
  await panel.locator(".ft-back").click();
  await panel.getByRole("checkbox", {name:"U.S. 2 ft contours"}).waitFor();
  await panel.getByRole("checkbox", {name:"Grayscale hillshade"}).waitFor();
  await page.locator("#map image[data-field-surface]").waitFor({state:"attached"});
  await page.locator("#layer-contours").uncheck();
  assert.equal(await panel.getByRole("checkbox", {name:"U.S. 2 ft contours"}).isChecked(), true);
  await panel.getByRole("checkbox", {name:"U.S. 2 ft contours"}).click();
  await panel.getByRole("checkbox", {name:"U.S. 2 ft contours"}).waitFor({state:"hidden"});
  await panel.locator(".ft-open").click();
  await panel.getByRole("checkbox", {name:"U.S. 2 ft contours"}).check();
  await panel.locator(".ft-back").click();
  await page.locator("#hide-all-layers").click();
  await page.locator("#map image[data-field-surface]").waitFor({state:"detached"});
  async function assertPlainMap(id) {
    const layers = await page.locator(id).evaluate(svg => ({
      visible: [...svg.querySelectorAll("[data-layer]")].filter(g => getComputedStyle(g).display !== "none").map(g => g.dataset.layer),
      marks: svg.querySelectorAll(".map-boundary,.map-address-point,.map-candidate,[data-field-work] path,[data-plan-marks] path,[data-field-surface],[data-aerial-detail]").length
    }));
    assert.deepEqual(layers, {visible:[], marks:0});
    assert.equal(await page.locator(id + " > rect").first().evaluate(rect => getComputedStyle(rect).fill), "none");
  }
  await assertPlainMap("#map");
  assert.equal(await page.locator("#map-mode-label").textContent(), "No base map");
  assert.equal(await page.locator(".field-display-switch input").isChecked(), false);
  await button.click();
  await page.locator("#view-terrain").click();
  await page.locator("#terrain-surface").selectOption("aerial");
  await button.click();
  await page.locator("#layer-aerial").uncheck();
  assert.equal(await page.locator("#layer-hillshade").isChecked(), false);
  await page.locator("#layer-hillshade").check();
  await page.locator("#layer-hillshade").uncheck();
  assert.equal(await page.locator("#layer-aerial").isChecked(), false);
  assert.equal(await page.locator("#terrain-surface").inputValue(), "none");
  await button.click();
  await page.locator("#zoom-in").evaluate(btn => { for (let i=0; i<8; i++) btn.click(); });
  await waitForFrame(page);
  assert.deepEqual(await page.evaluate(() => {
    const gl = document.querySelector("#terrain-3d").getContext("webgl");
    return ["uUseAerial","uUseDetail","uHillshade","uDetailContours","uUseSlope","uHasFieldSurface"].map(name =>
      gl.getUniform(window.testGroundProgram, gl.getUniformLocation(window.testGroundProgram, name)));
  }), Array(6).fill(false));
  await page.locator("#view-map").click();
  await assertPlainMap("#map");
  await page.locator("#print-button").click();
  await assertPlainMap("#sheet-map");
  await page.reload();
  await page.locator("#view-terrain").waitFor();
  await assertPlainMap("#map");
  await page.locator("#view-terrain").click();
  assert.equal(await page.locator("#terrain-surface").inputValue(), "none");
  await page.locator("#view-map").click();
  await button.click();
  await page.locator("#layer-contours").check();
  assert.equal(await page.locator('#map [data-layer="contours"]').evaluate(g=>getComputedStyle(g).display), "inline");
  assert.equal(await page.locator('#map [data-layer="hillshade"]').evaluate(g=>getComputedStyle(g).display), "none");
});

test("a phone can clear pending sources, switch properties and show one layer at a time", async t => {
  const page = await newPage(t, {width:390, height:844});
  await page.addInitScript(() => {
    localStorage.setItem("landform-atlas-layers", JSON.stringify({aerial:false, hillshade:false, terrainAerial:true}));
  });
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  await page.route("**/api/reference/us-contour-2?**", async route => {
    await hold;
    await route.fulfill({status:503, body:"Unavailable"});
  });
  await page.goto(url);
  await page.locator("#view-terrain").click();
  assert.equal(await page.locator("#terrain-surface").inputValue(), "none");
  await page.locator("#view-map").click();
  const button = page.locator("#layers-button");
  const panel = page.locator("#layers-panel");
  await button.click();
  await panel.locator(".ft-open").click();
  const requested = page.waitForRequest("**/api/reference/us-contour-2?**");
  await panel.getByRole("checkbox", {name:"U.S. 2 ft contours"}).check();
  await requested;
  await panel.locator(".ft-back").click();
  await page.locator("#hide-all-layers").click();
  release();
  await waitForFrame(page);
  assert.equal(await panel.getByRole("checkbox", {checked:true}).count(), 0);
  assert.equal(await page.locator("#map image[data-field-surface]").count(), 0);
  await button.click();
  await page.locator("#atlas-property-menu summary").click();
  await page.locator("#sample-button").click();
  const landmarks = page.locator('#map [data-layer="landmarks"]');
  await landmarks.waitFor({state:"attached"});
  assert.equal(await landmarks.evaluate(g=>getComputedStyle(g).display), "none");
  await button.click();
  await page.locator("#layer-hillshade").check();
  assert.equal(await landmarks.evaluate(g=>getComputedStyle(g).display), "inline");
  await page.locator("#layer-hillshade").uncheck();
  assert.equal(await landmarks.evaluate(g=>getComputedStyle(g).display), "none");
  assert.equal(await page.locator("#layer-aerial").isChecked(), false);
});
