import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import worker from "../../worker/index.mjs";
import { handleFieldData } from "../../worker/field-data.mjs";
import { openImagery } from "../fixtures/imagery-browser.mjs";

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

async function study(t, { shade = false } = {}) {
  const { page, hosts } = await openImagery(t, browser);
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
          .some(node => /ESA WorldCover|Sentinel-2 imagery/.test(node.textContent)),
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

test("a reference 401 clears Map, print, credits and the terrain frame before an interrupted reload", async t => {
  const { page } = await study(t);
  await mount(page);
  const send = Promise.withResolvers();
  t.after(() => send.resolve());
  await page.route(source("roads"), async route => {
    await send.promise;
    return route.fulfill({ status: 401 });
  });
  await Promise.all([page.waitForRequest(source("roads")), page.check(input("roads"))]);
  await preview(page);
  await page.click("#atlas-info-tab");
  await page.click("#imagery-original");
  await page.click("#view-terrain");
  await page.locator('#terrain-3d[data-aerial-status="ready"]:not([data-preview-only])').waitFor();
  const red = () => page.evaluate(async () => {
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
  assert.ok(await red(), "reference pixels reached the 3D surface");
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
  await blockReload(page);
  const seen = page.waitForResponse(source("roads"));
  send.resolve();
  await seen;
  await page.waitForFunction(() => window.outgoing || document.querySelector('.ft-reference button'));
  assert.deepEqual(await page.evaluate(() => window.outgoing), clean);
  assert.deepEqual(await inspect(page), clean);
  assert.equal(await red(), false);
  const emitted = await page.evaluate(() => {
    const create = URL.createObjectURL;
    const types = [];
    URL.createObjectURL = blob => { types.push(blob.type); return create(blob); };
    window.finishImage();
    URL.createObjectURL = create;
    return types;
  });
  assert.deepEqual(emitted, []);
  assert.equal(await page.locator(".ft-reference button").count(), 0);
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

test("denial on reselect clears a previously printed reference and stops repeat attempts", async t => {
  const { page, bound } = await study(t);
  await mount(page);
  await preview(page);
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

test("ArcGIS reference refusals clear old prints and cannot be retried as outages", async t => {
  const { page } = await study(t);
  for (const [id, refusal] of [
    ["us-contour-2", () => new Response(null, {status:498})],
    ["us-contour-5", () => new Response(null, {status:499})],
    ["places", () => Response.json({error:{code:403}})],
  ]) {
    await page.check(input(id));
    await page.waitForFunction(() => window.referenceState().map);
    await preview(page);
    await page.click("#layers-button");
    await page.click(".ft-open");
    await page.uncheck(input(id));
    const upstream = t.mock.fn(refusal);
    await page.route(source(id),async route => {
      const result = await handleFieldData(new Request(route.request().url()),upstream);
      await route.fulfill({status:result.status, body:await result.text()});
    });
    const [response] = await Promise.all([page.waitForResponse(source(id)), page.check(input(id))]);
    assert.equal(response.status(),403,id);
    await page.locator(input(id) + ":disabled").waitFor();
    await frame(page);
    assert.deepEqual(await inspect(page), clean);
    await page.click(".ft-reset");
    assert.equal(await page.isDisabled(input(id)),true);
    assert.equal(upstream.mock.callCount(),1);
  }
});
