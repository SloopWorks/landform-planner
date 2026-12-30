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

async function explore(t, record = false, beforeOpen) {
  const { page } = await openImagery(t, browser, record ? {} : { sideMeters: 180 });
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
        remove() {}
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
  await beforeOpen?.(page);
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

async function startTerrain(page) {
  const pair = await page.evaluate(() => {
    const { lat, lon } = JSON.parse(localStorage.getItem("landform-last-atlas-view:river")).input;
    return lat + ", " + lon;
  });
  await search(page, pair);
  await page.click('[data-ui="load"]');
}

for (const cause of ["reference 401", "profile switch"]) {
  test(cause + " closes Explorer before reload and stops delayed geocoding and survey responses", async t => {
    const release = Promise.withResolvers();
    t.after(() => release.resolve());
    const page = await explore(t, false, async page => {
      if (cause !== "reference 401") return;
      const path = "**/api/reference/roads?**";
      await page.route(path, async route => {
        await release.promise;
        return route.fulfill({ status: 401 });
      });
      await page.click("#layers-button");
      await page.click(".ft-open");
      await Promise.all([page.waitForRequest(path), page.check('.ft-reference input[data-reference="roads"]')]);
      await page.click(".ft-done");
    });
    const holdImport = cause === "profile switch";
    const module = Promise.withResolvers();
    t.after(() => module.resolve());
    if (holdImport) {
      await page.route("**/address-results.mjs", async route => {
        await module.promise;
        await route.fallback();
      });
    }
    await page.evaluate(async holdImport => {
      if (!holdImport) await import("./address-results.mjs");
      const fetch = window.fetch;
      window.remoteSends = 0;
      window.fetch = (input, init) => {
        const url = new URL(input, location.origin);
        if (url.origin !== location.origin) {
          window.remoteSends++;
          return Promise.resolve(Response.json({ features: [] }));
        }
        if (url.pathname === "/api/search") {
          window.searchSignal = init.signal;
          // Pause either the successful descriptor body or its subsequent import.
          const response = Response.json({});
          response.json = () => new Promise(resolve => {
            window.sendDescriptor = () => resolve({ provider: "photon", transport: "browser" });
            if (holdImport) window.sendDescriptor();
          });
          return Promise.resolve(response);
        }
        if (url.pathname === "/api/us/elevation") {
          window.probeSignal = init.signal;
          return new Promise(resolve => { window.finishProbe = () => resolve(new Response(null, { status: 503 })); });
        }
        return fetch(input, init);
      };
      window.explorerState = () => ({
        search: window.searchSignal.aborted, probe: window.probeSignal.aborted,
        open: document.querySelector("#property-explorer").open,
        query: document.querySelector("#explorer-query").value,
        reading: document.querySelector('[data-ui="terrain-reading"]').textContent,
        disabled: document.querySelector("#explorer-button").disabled,
      });
      addEventListener("beforeunload", () => { window.leaving = window.explorerState(); });
    }, holdImport);
    await checkSurvey(page);
    const importing = holdImport && page.waitForRequest("**/address-results.mjs");
    await search(page);
    await page.waitForFunction(() => window.sendDescriptor && window.finishProbe);
    await importing;
    const reload = page.waitForEvent("requestfailed", { predicate: req => req.isNavigationRequest() });
    if (cause === "reference 401") release.resolve();
    else {
      await page.route("**/api/v1/me", route => route.fulfill({
        json: { access: "full", user: { id: "brook", name: "Brook", handle: "brook", units: "imperial" } },
      }));
      await page.evaluate(() => dispatchEvent(new Event("focus")));
    }
    await reload;
    module.resolve();
    const observed = await page.evaluate(async () => {
      window.sendDescriptor();
      window.finishProbe();
      await import("./address-results.mjs");
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return { outgoing: window.leaving, current: window.explorerState(), sends: window.remoteSends };
    });
    const clean = { search: true, probe: true, open: false, query: "", reading: "", disabled: true };
    assert.deepEqual(observed, { outgoing: clean, current: clean, sends: 0 });
  });
}

test("a terrain load 401 closes Explorer before an interrupted reload", async t => {
  const page = await explore(t);
  await page.route(elevation, route => route.fulfill({ status: 401 }));
  await page.evaluate(() => {
    addEventListener("beforeunload", () => {
      window.terrainOpen = document.querySelector("#property-explorer").open;
    });
  });
  const reload = page.waitForEvent("requestfailed", { predicate: req => req.isNavigationRequest() });
  await startTerrain(page);
  await reload;
  assert.equal(await page.evaluate(() => window.terrainOpen), false);
  assert.equal(await page.inputValue(query), "");
  assert.equal(await page.textContent('[data-ui="load-status"]'), "");
  assert.equal(await page.locator(aerial).count(), 0);
});

test("cached history aborts a pending terrain load and waits for the same profile to resume Explorer", async t => {
  const page = await explore(t);
  const account = Promise.withResolvers();
  t.after(() => account.resolve());
  await page.route("**/api/v1/me", async route => { await account.promise; await route.fallback(); });
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      if (new URL(input, location.origin).pathname === "/api/us/elevation") {
        window.loadSignal = init.signal;
        return new Promise(resolve => { window.finishLoad = () => resolve(new Response(null, { status: 401 })); });
      }
      return fetch(input, init);
    };
  });
  await startTerrain(page);
  await page.waitForFunction(() => !!window.finishLoad);
  const checking = page.waitForRequest("**/api/v1/me");
  const state = await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    const open = document.querySelector("#property-explorer").open;
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    window.finishLoad();
    return { open, aborted: window.loadSignal.aborted, disabled: document.querySelector("#explorer-button").disabled };
  });
  await checking;
  assert.deepEqual(state, { open: false, aborted: true, disabled: true });
  account.resolve();
  await page.click("#explorer-button");
  assert.equal(await page.inputValue(query), "");
  assert.equal(await page.textContent('[data-ui="load-status"]'), "");
  assert.equal(await page.evaluate(() => window.outgoing), undefined);
});

test("a verified return forgets previous matches and ignores old GPS and file callbacks", async t => {
  const page = await explore(t);
  const ui = key => page.locator('[data-ui="' + key + '"]');
  const restore = async () => {
    await page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await page.click("#explorer-button");
  };
  let calls = 0;
  await page.route(address, route => route.fulfill({
    json: { results: [{ lat: 0, lon: 0, name: "Fixture " + ++calls }] },
  }));
  await search(page);
  await page.click(".explorer-result");
  await search(page);
  await page.locator(".explorer-result").waitFor();
  assert.equal(calls, 1);
  await restore();
  assert.equal(await ui("results").textContent(), "");
  assert.doesNotMatch(await ui("location-name").textContent(), /Fixture/);
  await search(page);
  await page.locator(".explorer-result").filter({ hasText: "Fixture 2" }).waitFor();
  assert.equal(calls, 2);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "geolocation", {
      value: { getCurrentPosition(success) {
        window.place = () => success({ coords: { latitude: 0, longitude: 0, accuracy: 1 } });
      } },
    });
    const read = File.prototype.text;
    File.prototype.text = async function () {
      if (this.name === "delayed.geojson") await new Promise(resolve => { window.finishFile = resolve; });
      return read.call(this);
    };
  });
  await ui("gps").click();
  await restore();
  await page.evaluate(() => window.place());
  assert.doesNotMatch(await ui("location-name").textContent(), /My location/);
  await ui("outline-file").setInputFiles({
    name: "delayed.geojson", mimeType: "application/geo+json",
    buffer: Buffer.from(JSON.stringify({ type: "Feature", properties: { name: "Held outline" },
      geometry: { type: "Polygon", coordinates: [[[0, 0], [.01, 0], [.01, .01], [0, 0]]] } })),
  });
  await page.waitForFunction(() => !!window.finishFile);
  await restore();
  await page.evaluate(async () => {
    window.finishFile();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.equal(await ui("outline-file").inputValue(), "");
  assert.equal(await ui("field-choice").textContent(), "");
  assert.doesNotMatch(await ui("location-name").textContent(), /Held outline/);
  assert.equal(await ui("load-status").textContent(), "");
  await page.fill(query, "Temporary fixture");
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })));
  assert.equal(await page.inputValue(query), "");
  assert.equal(await page.locator("#property-explorer").isVisible(), false);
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
