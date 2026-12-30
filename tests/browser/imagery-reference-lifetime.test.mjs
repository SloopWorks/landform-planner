import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import worker from "../../worker/index.mjs";
import { handleFieldData } from "../../worker/field-data.mjs";
import { mapPixels, openImagery } from "../fixtures/imagery-browser.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
});
after(() => browser?.close());

const source = id => "**/api/reference/" + id + "?**";
const input = id => '.ft-reference input[data-reference="' + id + '"]';
const satellite = source("satellite");
const frame = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
const clean = { map: false, print: false, credit: false, selected: false };
const inspect = page => page.evaluate(() => window.referenceState());

// Keep the fixture's registered 2 m overview. A pinned 1 m source makes
// zooming in 3D eligible for a real elevation detail request.
async function fineElevationPage(options) {
  const page = await browser.newPage(options);
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      if (!response.ok || !response.url.includes("/api/us/elevation?")) return response;
      const headers = new Headers(response.headers);
      headers.set("X-Terrain-Native-Meters", "1");
      headers.set("X-Raster-Source-Ids", "27");
      return new Response(response.body, { headers });
    };
  });
  return page;
}

async function study(t, { shade = false, original = true, onQuery, fineElevation, sideMeters } = {}) {
  const pages = fineElevation ? { newPage: fineElevationPage } : browser;
  const { page, hosts } = await openImagery(t, pages, { onQuery, sideMeters });
  const png = await page.evaluate(() => {
    window.referenceState = () => {
      const remote = id => {
        const surface = document.querySelector("#" + id + " image[data-field-surface]")?.fieldCanvas;
        if (!surface) return false;
        const [r, g] = surface.getContext("2d").getImageData(0, 0, 1, 1).data;
        return r - g > 40;
      };
      return {
        map: remote("map"), print: remote("sheet-map"),
        credit: [...document.querySelectorAll(".ft-map-key, #map-legend, #sheet-legend")]
          .some(node => /ESA WorldCover|Sentinel-2 imagery|U.S. county lines|U.S. [25] ft contours/.test(node.textContent)),
        selected: !!document.querySelector(".ft-reference input:checked"),
      };
    };
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const paint = canvas.getContext("2d");
    paint.fillStyle = "#ff0000";
    paint.fillRect(0, 0, 32, 32);
    return canvas.toDataURL().split(",")[1];
  });
  const raster = { contentType: "image/png", body: Buffer.from(png, "base64") };
  const bound = [];
  await page.route("**/api/reference/**", route => {
    bound.push(route.request().headers()["x-landform-profile"]);
    return route.fulfill(raster);
  });
  // Auto-selected fine tiles are a live preview. Start the reference
  // lifecycle cases on the approved original to check an actual overlay.
  if (original) {
    await page.click("#atlas-info-tab");
    await page.click("#imagery-original");
  }
  await page.click("#layers-button");
  await page.click(".ft-open");
  if (shade) {
    await page.selectOption("#ft-mode", "gray");
    await page.locator("#map image[data-field-surface]").waitFor({ state: "attached" });
  }
  return { page, hosts, raster, bound };
}

async function mount(page) {
  await page.check(input("satellite"));
  await page.waitForFunction(() => window.referenceState().map && window.referenceState().credit);
}

async function closeReferenceLegend(page) {
  await page.click(".atlas-legend > summary");
  await page.locator("#map-legend").filter({ hasText: satelliteLabel }).waitFor();
  await page.click(".atlas-legend > summary");
}

const redTerrain = page => page.evaluate(async () => {
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const canvas = document.querySelector("#terrain-3d");
  const gl = canvas.getContext("webgl");
  const pixels = new Uint8Array(32 * 32 * 4);
  gl.readPixels(canvas.width / 2 - 16, canvas.height / 2 - 16, 32, 32, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  let matches = 0;
  for (let i = 0; i < pixels.length; i += 4)
    if (pixels[i] - pixels[i + 1] > 100) matches++;
  return matches > 512;
});

async function preview(page) {
  await page.click(".ft-done");
  await page.click("#print-button");
  assert.equal((await inspect(page)).print, true);
  await page.click("#back-from-print");
}

async function blockReload(page) {
  await page.evaluate(() => {
    addEventListener("beforeunload", () => { window.outgoing = window.referenceState(); }, { once: true });
  });
  await page.route(page.url(), route => route.request().isNavigationRequest() ? route.abort("aborted") : route.fallback());
}

test("an old tab binds its reference lookup to the expected profile before quota and upstream work", async t => {
  const { page, hosts } = await study(t);
  const budget = t.mock.fn(async () => ({ success: false }));
  const env = {
    RASTER_RATE: { limit: budget },
    LANDFORM_INVITES: JSON.stringify([{ subject: "42", emails: [] }]),
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: "brook", github_id: "42" }) }) }) },
  };
  const before = hosts.length;
  await page.route(satellite, async route => {
    const request = route.request();
    const headers = new Headers(request.headers());
    headers.set("Cookie", "__Host-lf=" + "a".repeat(43));
    const result = await worker.fetch(new Request(request.url(), { headers }), env);
    await route.fulfill({ status: result.status, body: "" });
  });
  await blockReload(page);
  const [response] = await Promise.all([page.waitForResponse(satellite), page.click(input("satellite"))]);
  assert.equal(response.request().headers()["x-landform-profile"], "river");
  assert.equal(response.status(), 401);
  assert.equal(budget.mock.callCount(), 0);
  assert.equal(hosts.length, before);
});

test("history clears displayed and pending references synchronously and retains local hillshade", async t => {
  const { page, raster, bound } = await study(t, { shade: true });
  await mount(page);
  const late = Promise.withResolvers(), account = Promise.withResolvers();
  t.after(() => { late.resolve(); account.resolve(); });
  await page.route(source("roads"), async route => {
    await late.promise;
    return route.fulfill(raster);
  });
  await Promise.all([page.waitForRequest(source("roads")), page.check(input("roads"))]);
  await preview(page);
  await closeReferenceLegend(page);
  await page.route("**/api/v1/me", async route => {
    await account.promise;
    return route.fulfill({ status: 503, json: {} });
  });
  const checked = page.waitForRequest("**/api/v1/me");
  const failed = page.waitForResponse("**/api/v1/me");
  const hidden = await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    const result = window.referenceState();
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    return result;
  });
  await checked;
  late.resolve();
  await frame(page);
  const pending = await inspect(page);
  account.resolve();
  assert.equal((await failed).status(), 503);
  assert.deepEqual(hidden, clean);
  assert.deepEqual(pending, clean);
  assert.deepEqual(bound, ["river"]);
  await frame(page);
  assert.deepEqual(await inspect(page), clean);
  assert.equal(await page.inputValue("#ft-mode"), "gray");
  assert.equal(await page.locator("#map image[data-field-surface]").count(), 1);
  assert.equal(await page.locator(".ft-reference input:enabled").count(), 0);
  await page.click("#print-button");
  assert.deepEqual(await inspect(page), clean);
});

async function delaySnapshot(page) {
  await page.click(".ft-camera summary");
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      HTMLCanvasElement.prototype.toBlob = encode;
      encode.call(this, blob => { window.finishImage = () => callback(blob); }, ...args);
    };
  });
  await page.click("#ft-snapshot");
  await page.waitForFunction(() => !!window.finishImage);
}

async function rejectLateCaptures(page) {
  const emitted = await page.evaluate(() => {
    const create = URL.createObjectURL;
    const types = [];
    URL.createObjectURL = blob => { types.push(blob.type); return create(blob); };
    window.finishImage();
    window.finishVideo?.();
    URL.createObjectURL = create;
    return types;
  });
  assert.deepEqual(emitted, []);
  assert.equal(await page.locator("#ft-replay:not([hidden]), .ft-playback a[href]").count(), 0);
}

test("a reference 401 clears Map, print, credits and the terrain frame before an interrupted reload", async t => {
  const { page } = await study(t);
  // Keep this capture eligible until the refusal. WorldCover is view and print only.
  await page.check(input("counties"));
  await page.waitForFunction(() => window.referenceState().map);
  const send = Promise.withResolvers();
  t.after(() => send.resolve());
  await page.route(source("roads"), async route => {
    await send.promise;
    return route.fulfill({ status: 401 });
  });
  await Promise.all([page.waitForRequest(source("roads")), page.check(input("roads"))]);
  await preview(page);
  await page.click("#atlas-info-tab");
  await page.click("#view-terrain");
  await page.locator('#terrain-3d[data-aerial-status="ready"]:not([data-preview-only])').waitFor();
  assert.ok(await redTerrain(page), "reference pixels reached the 3D surface");
  await delaySnapshot(page);
  await blockReload(page);
  const seen = page.waitForResponse(source("roads"));
  send.resolve();
  await seen;
  await page.waitForFunction(() => window.outgoing || document.querySelector('.ft-reference button'));
  assert.deepEqual(await page.evaluate(() => window.outgoing), clean);
  assert.deepEqual(await inspect(page), clean);
  assert.equal(await redTerrain(page), false);
  await rejectLateCaptures(page);
  assert.equal(await page.locator(".ft-reference button").count(), 0);
});

test("WorldCover entering the 3D frame cancels a pending PNG and video until a clean frame is drawn", async t => {
  const { page, raster } = await study(t);
  const send = Promise.withResolvers();
  t.after(() => send.resolve());
  await page.route(satellite, async route => {
    await send.promise;
    return route.fulfill(raster);
  });
  await Promise.all([page.waitForRequest(satellite), page.check(input("satellite"))]);
  await page.click(".ft-done");
  await page.click("#view-terrain");
  await page.locator('#terrain-3d[data-aerial-status="ready"]:not([data-preview-only])').waitFor();
  await delaySnapshot(page);
  await page.evaluate(() => {
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function (...args) {
      MediaRecorder.prototype.start = start;
      window.recording = this;
      this.addEventListener("dataavailable", event => {
        if (event.data.size) this.hasFrames = true;
      });
      this.addEventListener("stop", event => {
        event.stopImmediatePropagation();
        window.finishVideo = () => this.dispatchEvent(new Event("stop"));
      }, {capture: true, once: true});
      return start.apply(this, args);
    };
  });
  await page.click("#ft-record");
  await page.waitForFunction(() => window.recording?.hasFrames);
  send.resolve();
  await page.waitForFunction(() => window.referenceState().map);
  assert.ok(await redTerrain(page));
  assert.ok(await page.isDisabled("#ft-snapshot"));
  assert.ok(await page.isDisabled("#ft-record"));
  assert.match(await page.textContent(".ft-camera-status"), /Sentinel-2 imagery.*2021.*Field map/);
  await page.waitForFunction(() => !!window.finishVideo);
  assert.equal(await page.evaluate(() => window.recording.stream.getTracks()[0].readyState), "ended");
  const desktop = page.viewportSize();
  await page.setViewportSize({width: 375, height: 812});
  await frame(page);
  assert.ok(await page.locator(".ft-camera-status").evaluate(status => {
    const menu = status.closest(".ft-camera-menu");
    menu.scrollTop = menu.scrollHeight;
    const {left, bottom} = status.getBoundingClientRect();
    return document.elementFromPoint(left + 4, bottom - 6) === status;
  }), "Legend & sources must not cover the camera guidance on a phone");
  await page.setViewportSize(desktop);
  await page.selectOption("#terrain-surface", "relief");
  assert.ok(await redTerrain(page));
  assert.ok(await page.isDisabled("#ft-snapshot"));
  assert.ok(await page.isDisabled("#ft-record"));
  await page.click("#layers-button");
  await page.click(".ft-open");
  const blocked = await page.locator(input("satellite")).evaluate(async box => {
    box.click();
    await Promise.resolve();
    return [...document.querySelectorAll("#ft-snapshot, #ft-record")].map(button => button.disabled);
  });
  assert.deepEqual(blocked, [true, true], "the previous frame still contains reference pixels");
  await page.locator("#terrain-3d:not([data-preview-only])").waitFor();
  assert.equal(await redTerrain(page), false);
  assert.ok(await page.isEnabled("#ft-snapshot"));
  assert.ok(await page.isEnabled("#ft-record"));
  assert.equal(await page.textContent(".ft-camera-status"), "");
  await rejectLateCaptures(page);
});

test("terminal reference failures stop that layer and ordinary failures remain retryable", async t => {
  const { page } = await study(t);
  await mount(page);
  for (const [id, status] of [["roads", 403], ["counties", 410], ["places", 429], ["us-contour-2", 503], ["us-contour-5", 404]]) {
    await page.route(source(id), route => route.fulfill({ status }));
    const box = page.locator(input(id));
    await box.click();
    const row = page.locator('.ft-reference:has([data-reference="' + id + '"])');
    await page.waitForFunction(id => {
      const message = document.querySelector('[data-reference="' + id + '"]').closest(".ft-reference").querySelector("small");
      return message.textContent && !message.textContent.includes("Loading");
    }, id);
    const terminal = [403, 410, 429].includes(status);
    assert.equal(await row.locator("button").count(), terminal ? 0 : 1);
    assert.equal(await box.isDisabled(), terminal);
    assert.equal((await inspect(page)).map, true);
  }
});

test("a reference 503 with Retry-After holds Retry and reselection for that service until the deadline", async t => {
  const { page, bound } = await study(t);
  const now = Date.UTC(2026, 11, 1, 12);
  await page.clock.setFixedTime(now);
  const upstream = t.mock.fn(() => new Response(null, { status: 503, headers: { "Retry-After": "12" } }));
  const contour = source("us-contour-2");
  await page.route(contour, async route => {
    const result = await handleFieldData(new Request(route.request().url()), upstream);
    await route.fulfill({ status: result.status, headers: Object.fromEntries(result.headers), body: await result.text() });
  });
  // Deliver the Worker's headers but stall the error body indefinitely.
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      if (!response.url.includes("/api/reference/us-contour-2?")) return response;
      window.fetch = fetch;
      return new Response(new ReadableStream({
        cancel() { window.referenceBodyCancelled = true; }
      }), response);
    };
  });
  const box = page.locator(input("us-contour-2"));
  const row = page.locator('.ft-reference:has([data-reference="us-contour-2"])');
  const retry = row.getByRole("button", { name: /Retry/ });
  await box.check();
  await retry.click();
  await row.locator("button").waitFor({ state: "attached" });
  assert.equal(upstream.mock.callCount(), 1, "immediate Retry must not resend the study");
  assert.equal(await page.evaluate(() => window.referenceBodyCancelled), true);
  assert.match(await row.getByRole("status").innerText(), /Retry after/i);
  await box.uncheck();
  await page.clock.setFixedTime(now + 11999);
  await box.check();
  await retry.waitFor();
  assert.equal(upstream.mock.callCount(), 1, "reselection must honor the same deadline");
  await page.check(input("us-contour-5"));
  assert.match(await page.locator('.ft-reference:has([data-reference="us-contour-5"])').innerText(), /Retry after/i);
  assert.deepEqual(bound, [], "both contour intervals use the same service");
  await mount(page);
  assert.deepEqual(bound, ["river"], "other services remain available");
  await page.uncheck(input("satellite"));
  await page.waitForFunction(() => !window.referenceState().map);
  await page.unroute(contour);
  await page.clock.setFixedTime(now + 12000);
  await frame(page);
  assert.deepEqual(bound, ["river"], "expiry does not automatically retry");
  await Promise.all([page.waitForResponse(contour), retry.click()]);
  await page.waitForFunction(() => window.referenceState().map);
  assert.deepEqual(bound, ["river", "river"]);
});

for (const [status, hint] of [[502, 8], [429, 12], [429, undefined]]) {
  test("reference " + status + (hint ? " with" : " without") + " Retry-After holds the other contour interval across reset", async t => {
    const { page, bound } = await study(t);
    const now = Date.UTC(2026, 11, 1, 12);
    const deadline = now + (hint ?? 60) * 1000;
    await page.clock.setFixedTime(now);
    await page.route(source("us-contour-5"), route => route.fulfill({
      status, headers: hint ? { "Retry-After": String(hint) } : {}
    }));
    await page.click(input("us-contour-5"));
    const original = page.locator('.ft-reference:has([data-reference="us-contour-5"])');
    await original.locator(status === 429 ? "input:disabled" : "button").waitFor();
    await page.click(".ft-reset");
    assert.equal(await page.isDisabled(input("us-contour-5")), status === 429);
    await page.check(input("us-contour-2"));
    await mount(page);
    assert.deepEqual(bound, ["river"], "only the unrelated satellite service can receive the study");
    await page.uncheck(input("satellite"));
    await page.waitForFunction(() => !window.referenceState().map);
    const sibling = page.locator('.ft-reference:has([data-reference="us-contour-2"])');
    assert.match(await sibling.innerText(), /Retry after/i);
    const retry = sibling.getByRole("button", { name: /Retry/ });
    await page.clock.setFixedTime(deadline - 1);
    await retry.click();
    await page.clock.setFixedTime(deadline);
    await frame(page);
    assert.deepEqual(bound, ["river"], "no early or automatic retry");
    await Promise.all([page.waitForResponse(source("us-contour-2")), retry.click()]);
    await page.waitForFunction(() => window.referenceState().map);
    assert.match(await page.textContent(".ft-map-key"), /U\.S\. 2 ft contours/);
    assert.deepEqual(bound, ["river", "river"]);
    assert.equal(await page.isDisabled(input("us-contour-5")), status === 429);
  });
}

async function openReferences(page) {
  if (await page.isVisible(".ft-done")) return;
  await page.click("#layers-button");
  await page.click(".ft-open");
}

async function tryReference(page, id) {
  await openReferences(page);
  const box = page.locator(input(id));
  if (await box.isDisabled()) return;
  const row = page.locator('.ft-reference:has([data-reference="' + id + '"])');
  if (await box.isChecked()) await row.getByRole("button", { name: /Retry/ }).click();
  else await box.click();
  await row.locator("input:disabled, button").waitFor();
}

async function tryWorldCereal(page) {
  const panel = page.locator("#landscape-tools .pa");
  if (await page.isVisible(".ft-done")) {
    await page.click(".ft-done");
    await page.click("#mobile-editor");
    await page.click("#open-atlas");
    await panel.locator('[data-atlas="lens:field"]').click();
    await panel.locator('[data-atlas="id"]').selectOption("worldcereal");
  }
  const load = panel.locator('[data-atlas="load:worldcereal"]');
  if (await load.isDisabled()) return;
  await load.click();
  await panel.getByRole("alert").waitFor();
}

async function tryElevation(page) {
  if (await page.isVisible(".ft-done")) {
    await page.click(".ft-done");
    await page.click("#view-terrain");
    await page.selectOption("#terrain-surface", "relief");
  } else {
    await page.locator("#terrain-3d").press("Home");
    await page.locator('#terrain-3d[data-lod-zoom="1"]').waitFor();
  }
  await page.locator("#zoom-in").evaluate(button => { for (let i = 0; i < 12; i++) button.click(); });
  // A denied elevation request withdraws the imagery session. A held
  // request or a temporary outage leaves the overview in the 3D view.
  await page.waitForFunction(() => document.querySelector("#satellite-review").hidden ||
    document.querySelector("#terrain-3d").dataset.lodStatus === "fallback");
}

for (const [status, local, expected] of [
  [403, false, "native"], [410, false, "native"], [410, true, "source"], [429, false, "source"],
]) {
  test("installed 3DEP preview behind Map after " + (local ? "local" : "upstream") + " contour " + status, async t => {
    const { page } = await study(t, { fineElevation: true, sideMeters: 200 });
    const canvas = page.locator("#terrain-3d");
    const zoom = () => page.locator("#zoom-in").evaluate(button => { for (let i = 0; i < 12; i++) button.click(); });
    const read = () => canvas.getAttribute("data-lod-elevation");
    let reads = 0;
    await page.route("**/api/us/elevation?**", route => { reads++; return route.fallback(); });
    await page.click(".ft-done");
    await page.click("#view-terrain");
    await page.selectOption("#terrain-surface", "relief");
    await zoom();
    await page.waitForFunction(() => document.querySelector("#terrain-3d").dataset.lodElevation === "source");
    await page.click("#view-map");
    const afterZoom = reads;
    assert.ok(afterZoom > 0);
    await page.route(source("us-contour-2"), route => route.fulfill({
      status, headers: local ? { "X-Landform-Retired": "delivery" } : {},
    }));
    await tryReference(page, "us-contour-2");
    await frame(page);
    const hidden = await read();
    await page.click(".ft-done");
    await page.click("#view-terrain");
    await frame(page);
    const reopened = await read();
    await canvas.press("Home");
    await page.locator('#terrain-3d[data-lod-zoom="1"]').waitFor();
    await zoom();
    await page.waitForFunction(() => {
      const d = document.querySelector("#terrain-3d").dataset;
      return d.lodBounds && ["ready", "local", "fallback", "partial"].includes(d.lodStatus);
    });
    assert.deepEqual([hidden, reopened, await read(), reads - afterZoom], [expected, expected, expected, 0]);
  });
}

const cereal = "**/api/atlas/crops/worldcereal?**";
for (const [service, id, other, tryOther] of [
  ["Terrascope", "satellite", cereal, tryWorldCereal],
  ["3DEP", "us-contour-2", "**/api/us/elevation?**", tryElevation],
]) {
  for (const [status, referenceFirst] of [[403, true], [410, false], [429, true], [429, false]]) {
    test(service + " " + status + " across controls, reference " + (referenceFirst ? "first" : "second"), async t => {
      const { page, bound } = await study(t, { fineElevation: service === "3DEP", sideMeters: 200 });
      const now = Date.UTC(2026, 11, 1, 12);
      await page.clock.setFixedTime(now);
      const reads = [];
      for (const path of [source(id), other]) {
        await page.route(path, route => {
          reads.push(path);
          return route.fulfill({ status, headers: status === 429 ? { "Retry-After": "120" } : {} });
        });
      }
      const reference = () => tryReference(page, id);
      const [first, second] = referenceFirst ? [reference, tryOther] : [tryOther, reference];
      await first(page);
      const initial = referenceFirst ? source(id) : other;
      assert.deepEqual(reads, [initial]);
      await page.clock.setFixedTime(now + 119999);
      await second(page);
      assert.deepEqual(reads, [initial], "the other control cannot resend the study");
      if (status === 429) {
        await page.clock.setFixedTime(now + 120000);
        await frame(page);
        assert.deepEqual(reads, [initial], "expiry does not retry automatically");
        await second(page);
        assert.deepEqual(reads, [initial, referenceFirst ? other : source(id)]);
      }
      await openReferences(page);
      await Promise.all([page.waitForResponse(source("counties")), page.check(input("counties"))]);
      assert.deepEqual(bound, ["river"], "an unrelated service remains available");
    });
  }
}

for (const local of [false, true]) {
  test("Terrascope reference 410 across controls, " + (local ? "local delivery" : "upstream"), async t => {
    const { page } = await study(t, { sideMeters: 200 });
    const lookup = t.mock.fn(route => route.fulfill({ status: 404 }));
    await page.route(cereal, lookup);
    await page.route(satellite, route => route.fulfill({
      status: 410, headers: local ? { "X-Landform-Retired": "delivery" } : {},
    }));
    await tryReference(page, "satellite");
    assert.ok(await page.isDisabled(input("satellite")));
    await tryWorldCereal(page);
    assert.equal(lookup.mock.callCount(), local ? 1 : 0, "only a local retirement leaves WorldCereal available");
  });
}

test("late reference setup cannot replay saved checkboxes after the account goes away", async t => {
  const { page, bound } = await study(t);
  const late = Promise.withResolvers();
  t.after(() => late.resolve());
  await page.evaluate(() => localStorage.setItem("landform-field-rendering-v1", JSON.stringify({ references: ["satellite"] })));
  await page.route("**/field-data.mjs", async route => {
    await late.promise;
    await route.fallback();
  });
  await Promise.all([page.waitForRequest("**/field-data.mjs"), page.reload({ waitUntil: "domcontentloaded" })]);
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  late.resolve();
  await page.evaluate(async () => { await import("./field-data.mjs"); });
  await frame(page);
  assert.deepEqual(bound, []);
  assert.equal(await page.locator(".ft-reference input:enabled").count(), 0);
});

test("grade and undo cannot replay an old reference after cached navigation", async t => {
  const { page, bound } = await study(t);
  await mount(page);
  await preview(page);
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
  const rechecked = page.waitForResponse("**/api/v1/me");
  await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await rechecked;
  await page.click("[data-edit=undo-grade]");
  await frame(page);
  assert.deepEqual(await inspect(page), clean);
  assert.deepEqual(bound, ["river"]);
  await page.click("#layers-button");
  await page.click(".ft-open");
  await mount(page);
  assert.deepEqual(bound, ["river", "river"]);
});

test("a changed account clears a reference and rejects a late decode before reload", async t => {
  const { page } = await study(t);
  await mount(page);
  // Hold a successfully decoded second reference past the actual access boundary.
  await page.evaluate(() => {
    const bitmap = window.createImageBitmap;
    window.createImageBitmap = async (...args) => {
      const image = await bitmap(...args);
      if (image.width === 32 && image.height === 32) {
        window.lateImage = image;
        await new Promise(resolve => { window.releaseDecode = resolve; });
      }
      return image;
    };
  });
  await page.check(input("roads"));
  await page.waitForFunction(() => !!window.releaseDecode);
  await preview(page);
  await blockReload(page);
  await page.route("**/api/v1/me", route => route.fulfill({
    json: { access: "full", user: { id: "brook", name: "Brook", handle: "brook", units: "imperial" } }
  }));
  const failed = page.waitForEvent("requestfailed", { predicate: request => request.isNavigationRequest() });
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await failed;
  assert.deepEqual(await page.evaluate(() => window.outgoing), clean);
  await page.evaluate(() => window.releaseDecode());
  await frame(page);
  assert.equal(await page.evaluate(() => window.lateImage.width), 0);
  assert.deepEqual(await inspect(page), clean);
});

async function letterPages(page, credit) {
  await page.emulateMedia({ media: "print" });
  const sheet = await page.innerText(".field-sheet");
  assert.match(sheet, credit);
  assert.match(sheet, /Verify elevations and grades/);
  const pdf = await page.pdf({ format: "Letter", preferCSSPageSize: true, printBackground: true });
  await page.emulateMedia({ media: null });
  const contents = pdf.toString("latin1");
  assert.match(contents, /\/MediaBox\s*\[0 0 612 792\]/);
  return [...contents.matchAll(/\/Type\s*\/Page\b/g)].length;
}

test("the packaged field map fits a Letter sheet with its NC OneMap credit and field warning", async t => {
  const page = await browser.newPage({ offline: true, serviceWorkers: "block" });
  t.after(() => page.close());
  await page.context().route(/^https?:/, route => route.abort());
  await page.goto(new URL("../../index.html", import.meta.url).href);
  await page.click("#layers-button");
  await page.check("#layer-aerial");
  await page.click("#layers-button");
  await page.click("#print-button");
  assert.equal(await letterPages(page, /NC OneMap.*NC 911 Board/), 1);
});

test("the annual reference names the recipient before selection and credits a finished map print", async t => {
  const { page, bound } = await study(t);
  const inputHint = page.locator("#ft-satellite-hint");
  assert.match(await inputHint.innerText(), /bounds to Terrascope/i);
  assert.deepEqual(bound, []);
  await mount(page);
  await page.click(".ft-done");
  await page.click("#print-button");
  assert.equal((await inspect(page)).print, true);
  for (const phrase of ["2021 annual median", "modified Copernicus Sentinel data (2021)",
      "Clipped and reprojected", "doi.org/10.71570/79k4-x482", "creativecommons.org/licenses/by/4.0/"])
    assert.ok((await page.locator("#sheet-legend").textContent()).includes(phrase), phrase);
  const license = /creativecommons\.org\/licenses\/by\/4\.0\//;
  assert.equal(await letterPages(page, license), 1);
  await page.click("#back-from-print");
  await closeReferenceLegend(page);
  assert.deepEqual(bound, ["river"]);

  // Additional keys may flow onto another page. Keep their credits in full.
  await page.click("#layers-button");
  await page.check("#layer-slope");
  await page.click(".ft-open");
  await page.selectOption("#ft-mode", "color");
  await page.click(".ft-done");
  await page.click("#print-button");
  assert.match(await page.innerText("#sheet-quality"), /National Agriculture Imagery Program/);
  assert.equal(await letterPages(page, license), 2);
  await page.setViewportSize({ width: 360, height: 800 });
  assert.ok(await page.locator(".field-sheet").evaluate(el =>
    el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
});

test("denial on reselect clears a previously printed reference and stops repeat attempts", async t => {
  const { page, bound } = await study(t);
  await mount(page);
  await preview(page);
  await closeReferenceLegend(page);
  await page.click("#layers-button");
  await page.click(".ft-open");
  await page.uncheck(input("satellite"));
  await page.route(satellite, route => route.fulfill({ status: 403 }));
  await page.click(input("satellite"));
  await page.locator(input("satellite") + ":disabled").waitFor();
  await frame(page);
  assert.deepEqual(await inspect(page), clean);
  assert.ok(await page.locator('#map [data-layer="aerial"] image').count());
  await page.click(".ft-reset");
  assert.equal(await page.isDisabled(input("satellite")), true);
  assert.deepEqual(bound, ["river"]);
});

test("changing studies clears a reference sheet over the packaged example without starting another lookup", async t => {
  const { page, bound } = await study(t);
  await page.click(".ft-done");
  await page.click("#atlas-property-menu > summary");
  await page.click("#farm-button");
  await page.click("#layers-button");
  await page.click(".ft-open");
  await mount(page);
  await preview(page);
  await page.click("#atlas-property-menu > summary");
  await page.click("#sample-button");
  await frame(page);
  assert.deepEqual(await inspect(page), clean);
  await page.click("#atlas-property-menu > summary");
  await page.click("#farm-button");
  await frame(page);
  assert.deepEqual(await inspect(page), clean);
  assert.deepEqual(bound, ["river"]);
});

for (const [id, previous, refusal] of [
  ["us-contour-2", "us-contour-5", () => new Response(null, {status:498})],
  ["us-contour-5", "us-contour-2", () => new Response(null, {status:499})],
  ["places", "places", () => Response.json({error:{code:403}})],
]) {
  test("ArcGIS reference refusals clear old prints and stop the service for " + id, async t => {
    const { page } = await study(t);
    await page.check(input(previous));
    await page.waitForFunction(() => window.referenceState().map);
    await preview(page);
    await page.click("#layers-button");
    await page.click(".ft-open");
    if (id === previous) await page.uncheck(input(id));
    // A terminal reply unchecks the control. Observe the checked state
    // before letting the provider undo it, even on a fast local response.
    const deliver = Promise.withResolvers();
    t.after(() => deliver.resolve());
    const upstream = t.mock.fn(refusal);
    await page.route(source(id), async route => {
      const result = await handleFieldData(new Request(route.request().url()), upstream);
      await deliver.promise;
      await route.fulfill({ status: result.status, body: await result.text() });
    });
    await Promise.all([page.waitForRequest(source(id)), page.check(input(id))]);
    const response = page.waitForResponse(source(id));
    deliver.resolve();
    assert.equal((await response).status(), 403, id);
    await page.locator(input(id) + ":disabled").waitFor();
    await frame(page);
    assert.equal(await page.isDisabled(input(previous)), true);
    assert.deepEqual(await inspect(page), clean);
    await page.click(".ft-reset");
    assert.equal(await page.isDisabled(input(id)), true);
    assert.equal(await page.isDisabled(input(previous)), true);
    assert.equal(upstream.mock.callCount(), 1);
  });
}

test("a reference 410 aborts a pending contour sibling and leaves an unrelated map displayed", async t => {
  const { page, raster } = await study(t);
  await mount(page);
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  await page.route(source("us-contour-2"), async route => {
    await release.promise;
    return route.fulfill(raster);
  });
  const [pending] = await Promise.all([page.waitForRequest(source("us-contour-2")), page.check(input("us-contour-2"))]);
  const failed = page.waitForEvent("requestfailed", { predicate: request => request === pending });
  await page.route(source("us-contour-5"), route => route.fulfill({ status: 410 }));
  await page.click(input("us-contour-5"));
  await page.locator(input("us-contour-5") + ":disabled").waitFor();
  release.resolve();
  await failed;
  await frame(page);
  assert.equal(await page.isDisabled(input("us-contour-2")), true);
  assert.equal(await page.isChecked(input("us-contour-2")), false);
  assert.equal(await page.isChecked(input("satellite")), true);
  assert.equal((await inspect(page)).map, true);
  assert.doesNotMatch(await page.textContent(".ft-map-key"), /contours/);
});

async function selectFlight(page) {
  await page.click("#atlas-info-tab");
  const lookup = page.locator("#imagery-review-lookup");
  if (!(await lookup.evaluate(el => el.open))) await lookup.locator("summary").click();
  await page.selectOption("#imagery-provider", "nc-2024");
  await page.click("#imagery-search");
  await page.locator('#satellite-date option[value="2026-02-28"]').waitFor({ state: "attached" });
  await page.selectOption("#satellite-date", "2026-02-28");
  await frame(page);
}

const paused = { ...clean, selected: true };
const satelliteLabel = /Sentinel-2 imagery/;
async function checkPaused(page) {
  await page.waitForFunction(() => !document.querySelector('[data-reference=satellite]')
    .closest(".ft-reference").textContent.includes("Loading"));
  await frame(page);
  assert.deepEqual(await inspect(page), paused);
}

test("a dated NC flight excludes the 2021 reference from both sides, the sheet and the 3D surface", async t => {
  const { page, bound } = await study(t);
  await mount(page);
  await preview(page);
  await closeReferenceLegend(page);
  await page.click("#view-terrain");
  await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  assert.ok(await redTerrain(page));
  await page.click("#view-map");
  await selectFlight(page);
  assert.deepEqual(await inspect(page), paused, "no stale credit or image in the closed legend and sheet");
  const pixels = await mapPixels(page);
  assert.equal(pixels.left[3], 255);
  assert.equal(pixels.right[3], 0, "the unobserved half has a real gap");
  await page.click(".atlas-legend > summary");
  assert.deepEqual(await inspect(page), paused);
  assert.equal(await page.locator("#map image[data-field-surface]").count(), 0);
  await page.click(".atlas-legend > summary");
  await page.click("#print-button");
  assert.deepEqual(await inspect(page), paused);
  await page.click("#back-from-print");
  await page.click("#view-terrain");
  await page.locator('#terrain-3d[data-aerial-status="ready"][data-preview-only]').waitFor();
  assert.equal(await redTerrain(page), false);
  await page.selectOption("#terrain-surface", "relief");
  await page.locator("#terrain-3d:not([data-preview-only])").waitFor();
  assert.equal(await redTerrain(page), false, "the selected reference is paused");
  assert.ok(await page.isEnabled("#ft-snapshot"));
  assert.ok(await page.isEnabled("#ft-record"));
  await page.selectOption("#terrain-surface", "aerial");
  await page.click("#imagery-original");
  await page.locator('#terrain-3d[data-aerial-status="ready"][data-preview-only]').waitFor();
  assert.equal(await redTerrain(page), true);
  assert.ok(await page.isDisabled("#ft-snapshot"));
  assert.ok(await page.isDisabled("#ft-record"));
  await page.click("#view-map");
  assert.equal((await inspect(page)).map, true);
  assert.match(await page.textContent(".ft-map-key"), satelliteLabel);
  assert.deepEqual(bound, ["river"]);
});

test("the 2021 reference cannot fill a swipe at zero opacity over the original", async t => {
  const { page, bound } = await study(t);
  await mount(page);
  await page.click(".ft-done");
  const key = id => page.locator('#landscape-tools [data-atlas="' + id + '"]').first();
  await page.click("#mobile-editor");
  await page.click("#open-atlas");
  await page.click("#view-map");
  await key("lens:field").click();
  await key("id").selectOption("imagery");
  await key("compare").click();
  assert.deepEqual(await inspect(page), paused);
  await key("opacity").press("Home");
  await page.waitForFunction(() => document.getElementById("map-credit").hidden);
  assert.deepEqual(await inspect(page), paused);
  await page.click("#view-terrain");
  await page.locator('#terrain-3d[data-preview-only]').waitFor();
  assert.equal(await redTerrain(page), false);
  await key("original").click();
  await page.locator('#terrain-3d[data-aerial-status="ready"][data-preview-only]').waitFor();
  assert.equal(await redTerrain(page), true);
  assert.deepEqual(bound, ["river"]);
});

test("a late 2021 reference stays paused through the exact day while hillshade remains", async t => {
  const { page, raster } = await study(t, { shade: true });
  const held = Promise.withResolvers();
  t.after(() => held.resolve());
  await page.route(satellite, async route => {
    await held.promise;
    return route.fulfill(raster);
  });
  await Promise.all([page.waitForRequest(satellite), page.check(input("satellite"))]);
  await page.click(".ft-done");
  await selectFlight(page);
  const received = page.waitForResponse(satellite);
  held.resolve();
  await received;
  await checkPaused(page);
  assert.equal(await page.locator("#map image[data-field-surface]").count(), 1);
  await page.click("#print-button");
  assert.match(await page.textContent("#sheet-legend"), /Grayscale hillshade/);
  assert.doesNotMatch(await page.textContent("#sheet-legend"), satelliteLabel);
  assert.deepEqual(await inspect(page), paused);
  await page.click("#back-from-print");
  await page.click("#imagery-original");
  await page.waitForFunction(() => window.referenceState().map && window.referenceState().credit);
});

test("the 2021 reference explains how to display it during an automatic fine preview", async t => {
  const { page, bound } = await study(t, { original: false });
  const row = page.locator('.ft-reference:has([data-reference="satellite"])');
  await page.check(input("satellite"));
  await checkPaused(page);
  assert.match(await row.innerText(), /Original overview/);
  await page.click(".ft-done");
  await page.click("#atlas-info-tab");
  await page.click("#imagery-original");
  await page.waitForFunction(() => window.referenceState().map && window.referenceState().credit);
  assert.deepEqual(bound, ["river"]);
  await page.click("#imagery-original");
  await page.click("#layers-button");
  await page.click(".ft-open");
  await page.uncheck(input("satellite"));
  await page.route(satellite, route => route.fulfill({ status: 403 }));
  await page.click(input("satellite"));
  await page.locator(input("satellite") + ":disabled").waitFor();
  assert.match(await row.innerText(), /declined access/);
  assert.doesNotMatch(await row.innerText(), /Original overview/);
});

test("the 2021 reference cannot cover a withdrawn original", async t => {
  const { page, bound } = await study(t, { onQuery(delivery, features) {
    if (delivery === "usgs-naip" && features.length > 1) features.shift();
  } });
  assert.match(await page.textContent("#terrain-quality"), /Visual reference only/);
  assert.match(await page.textContent("#map-mode-label"), /Visual reference only/);
  await page.check(input("satellite"));
  await checkPaused(page);
  assert.match(await page.locator('.ft-reference:has([data-reference="satellite"])').innerText(),
    /coverage changed.*Hillshade/i);
  await page.click(".ft-back");
  await page.check("#layer-hillshade");
  await page.waitForFunction(() => window.referenceState().map && window.referenceState().credit);
  await page.check("#layer-aerial");
  assert.deepEqual(await inspect(page), paused);
  assert.deepEqual(bound, ["river"]);
});
