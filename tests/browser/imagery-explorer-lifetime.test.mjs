import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { surveyAtPoint } from "../../live-terrain.mjs";
import { openImagery } from "../fixtures/imagery-browser.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
});
after(() => browser?.close());

const profile = "x-landform-profile";
const address = "**/api/search";
const elevation = "**/api/us/elevation?**";
const aerial = '#map [data-layer="aerial"] image';
const query = "#explorer-query";
const reading = '[data-ui="terrain-reading"]';
const probe = '[data-ui="probe-center"]';
const searchStatus = '[data-ui="search-status"]';

async function explore(t, record = false) {
  const { page } = await openImagery(t, browser);
  if (record) {
    await page.click("#atlas-info-tab");
    await page.click("#imagery-original");
    await page.click("#view-terrain");
    await page.locator('#terrain-3d[data-aerial-status="ready"]:not([data-preview-only])').waitFor();
    await page.click(".ft-camera summary");
    await page.evaluate(() => {
      const start = MediaRecorder.prototype.start;
      MediaRecorder.prototype.start = function (...args) {
        this.addEventListener("dataavailable", e => { if (e.data.size) window.hasFrames = true; });
        return start.apply(this, args);
      };
    });
    await page.click("#ft-record");
    await page.waitForFunction(() => window.hasFrames);
    await page.click("#ft-record");
    await page.click("#ft-replay");
    await page.locator(".ft-playback[open] video[src]").waitFor();
    await page.click(".ft-playback button");
  }
  // Keep the map stationary over the synthetic study. No basemap or preview tiles.
  await page.evaluate(() => {
    const { lat, lon } = JSON.parse(localStorage.getItem("landform-last-atlas-view:river")).input;
    window.maplibregl = {
      Map: class {
        touchZoomRotate = { disableRotation() {} };
        getCenter() { return { lat, lng: lon }; }
        getZoom() { return 12; }
        getCanvas() { return document.createElement("canvas"); }
        isStyleLoaded() { return false; }
        getSource() {}
        addControl() {}
        resize() {}
        fitBounds() {}
        on() {}
      },
      NavigationControl: class {},
      ScaleControl: class {},
      LngLatBounds: class { extend() { return this; } },
    };
    window.outputs = () => ({
      aerial: !!document.querySelector('#map [data-layer="aerial"] image'),
      replay: !!document.querySelector("#ft-replay:not([hidden])"),
      playback: !!document.querySelector(".ft-playback video[src], .ft-playback a[href]"),
    });
    addEventListener("beforeunload", () => { window.outgoing = window.outputs(); });
  });
  await page.route(page.url(), route => route.request().isNavigationRequest() ? route.abort("aborted") : route.fallback());
  await page.click("#explorer-button");
  return page;
}

async function checkSurvey(page) {
  // Replace the debounced preview with the explicit probe in the same task.
  await page.evaluate(() => {
    const preview = document.querySelector('[data-ui="terrain-preview"]');
    if (!preview.checked) preview.click();
    document.querySelector('[data-ui="probe-center"]').click();
  });
}

async function search(page, value = "Clover fixture") {
  await page.fill(query, value);
  await page.press(query, "Enter");
}

for (const [name, path, trigger] of [["survey", elevation, checkSurvey], ["address", address, search]]) {
  test("Explorer " + name + " 401 removes photos and recording before an interrupted reload", async t => {
    const page = await explore(t, true);
    const photo = await page.getAttribute(aerial, "href");
    const clip = await page.getAttribute(".ft-playback a", "href");
    assert.match(photo, /^blob:/);
    assert.match(clip, /^blob:/);
    assert.deepEqual(await page.evaluate(() => window.outputs()), { aerial: true, replay: true, playback: true });
    await page.route(path, route => route.fulfill({ status: 401, body: "" }));
    const request = page.waitForRequest(path);
    const reload = page.waitForEvent("requestfailed", { predicate: req => req.isNavigationRequest() });
    await trigger(page);
    await reload;
    assert.equal((await request).headers()[profile], "river");
    const cleared = { aerial: false, replay: false, playback: false };
    assert.deepEqual(await page.evaluate(() => window.outgoing), cleared);
    assert.equal(await page.locator("#property-explorer").isVisible(), false);
    assert.deepEqual(await page.evaluate(() => window.outputs()), cleared);
    assert.deepEqual(await page.evaluate(urls => Promise.all(urls.map(url => fetch(url).then(() => true, () => false))),
      [photo, clip]), [false, false]);
  });
}

test("Explorer distinguishes survey refusal and outage from expiry", async t => {
  const page = await explore(t);
  let status = 403;
  await page.route(elevation, route => route.fulfill({ status }));
  await checkSurvey(page);
  await page.locator(reading).filter({ hasText: /declined/ }).waitFor();
  status = 410;
  await page.click(probe);
  await page.locator(reading).filter({ hasText: /no longer available/ }).waitFor();
  status = 503;
  await page.click(probe);
  await page.locator(reading).filter({ hasText: /unavailable.*retry/ }).waitFor();
  assert.ok(await page.locator(aerial).count());
  assert.equal(await page.evaluate(() => window.outgoing), undefined);
});

test("late 401s from cancelled Explorer requests leave a new search intact", async t => {
  const page = await explore(t);
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.late = [];
    window.fetch = (input, init) => {
      const path = new URL(input, location.origin).pathname;
      if (["/api/us/elevation", "/api/search"].includes(path) && window.late.length < 2) {
        // Model a transport that can settle after the dialog has closed.
        return new Promise(resolve => window.late.push({ signal: init.signal, resolve }));
      }
      return fetch(input, init);
    };
  });
  await checkSurvey(page);
  await search(page);
  await page.waitForFunction(() => window.late.length === 2);
  await page.click('[data-ui="close"]');
  await page.waitForFunction(() => window.late.every(request => request.signal.aborted));
  await page.route(address, route => route.fulfill({ json: { results: [] } }));
  await page.click("#explorer-button");
  await search(page, "New Clover fixture");
  await page.locator(searchStatus).filter({ hasText: /No matching address/ }).waitFor();
  await page.evaluate(async () => {
    for (const old of window.late) old.resolve(new Response(null, { status: 401 }));
    await new Promise(resolve => requestAnimationFrame(resolve));
  });
  assert.match(await page.textContent(searchStatus), /No matching address/);
  assert.ok(await page.locator(aerial).count());
  assert.equal(await page.evaluate(() => window.outgoing), undefined);
});

test("Explorer binds hosted address and Census calls but keeps Photon independent", async t => {
  const page = await explore(t);
  const calls = [];
  await page.route(address, route => {
    const req = route.request();
    calls.push([req.headers()[profile], req.postDataJSON().provider]);
    return route.fulfill({ json: req.postDataJSON().provider ? { results: [] } : { provider: "photon", transport: "browser" } });
  });
  const remote = "https://photon.komoot.io/api/**";
  await page.route(remote, route => route.fulfill({ status: 401, headers: { "Access-Control-Allow-Origin": "*" } }));
  const photon = page.waitForRequest(remote);
  await search(page);
  assert.equal((await photon).headers()[profile], undefined);
  await page.locator(searchStatus).filter({ hasText: /temporarily unavailable/ }).waitFor();
  await page.click('[data-ui="census"]');
  await page.locator(searchStatus).filter({ hasText: /No matching address/ }).waitFor();
  assert.deepEqual(calls, [["river", undefined], ["river", "census"]]);
  for (const status of [403, 503]) {
    const message = "Search unavailable (" + status + ")";
    await page.route(address, route => route.fulfill({ status, json: { message } }), { times: 1 });
    await search(page);
    await page.locator(searchStatus).filter({ hasText: message }).waitFor();
  }
  assert.ok(await page.locator(aerial).count());
  assert.equal(await page.evaluate(() => window.outgoing), undefined);
});

test("border probes prefer session expiry, then refusal, over a sibling failure", async t => {
  let codes;
  t.mock.method(globalThis, "fetch", async path => new Response(null, {
    status: codes[String(path).startsWith("/api/us/elevation?") ? 0 : 1],
  }));
  for (const [us, ca, expected] of [[403, 401, 401], [401, 410, 401], [429, 401, 401], [410, 403, 403]]) {
    codes = [us, ca];
    await assert.rejects(surveyAtPoint({ lat: 49, lon: -110 }), { status: expected });
  }
});

test("a border probe expires and cancels its peer without waiting for a stalled response", { timeout: 3000 }, async t => {
  const stalled = Promise.withResolvers();
  t.after(() => stalled.resolve(new Response(null, { status: 503 })));
  let peer;
  t.mock.method(globalThis, "fetch", async (path, { signal }) => {
    if (path.startsWith("/api/us/elevation?")) {
      peer = signal;
      return stalled.promise;
    }
    return new Response(null, { status: 401 });
  });
  await assert.rejects(surveyAtPoint({ lat: 49, lon: -110 }), { status: 401 });
  assert.ok(peer.aborted);
});
