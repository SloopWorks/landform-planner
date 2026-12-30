import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { openImagery } from "../fixtures/imagery-browser.mjs";

let browser;
before(async () => {
  // Stay on Map while opening Groundwater. This journey exercises request
  // lifetime and the DOM controls, independent of a 3D context.
  browser = await chromium.launch({ args: ["--disable-webgl"] });
});
after(() => browser?.close());

const refresh = '[data-gw="refresh"]';
const photo = '#map [data-layer="aerial"] image';
const me = "**/api/v1/me";
const reloadFailed = page => page.waitForEvent("requestfailed", { predicate: request => request.isNavigationRequest() });

for (const [source, status] of [["Landscape", 403], ["Atlas", 410]]) {
  test(`USDA Soil Data Access stops across both views after ${source} receives ${status}`, async t => {
    const { page } = await openImagery(t, browser, { sideMeters: 180, waitForRefinement: false });
    const soil = [];
    let floods = 0;
    // Opening Atlas also starts Landscape. Leave the survey retryable until Atlas replies.
    await page.route("**/api/soils/ssurgo?*", route => {
      soil.push("ssurgo");
      return route.fulfill({ status: source === "Landscape" ? status : 503 });
    });
    await page.route("**/api/atlas/life/edit?*", route => {
      soil.push("edit");
      return route.fulfill({ status });
    });
    await page.route("**/api/soils/fema?*", route => {
      floods++;
      return route.fulfill({ status: 503 });
    });
    await page.click("#open-atlas");
    await page.locator("#ls-save:enabled").waitFor();
    assert.deepEqual(soil, ["ssurgo"]);
    await page.click('[data-atlas="lens:plant"]');
    await page.selectOption('[data-atlas="id"]', "edit");
    await page.click('[data-atlas="load:edit"]');
    const alert = page.locator(".pa [role=alert]").first();
    assert.match(await alert.innerText(), status === 403 ? /declined access/ : /no longer available/);

    await page.click('[data-do="mode:land"]');
    await page.click('[data-section="sources"] summary');
    await page.click('[data-do="retry"]');
    await page.locator("#ls-save:enabled").waitFor();
    assert.deepEqual(soil, source === "Landscape" ? ["ssurgo"] : ["ssurgo", "edit"]);
    assert.equal(floods, 2, "FEMA still accepts a separate retry");
    assert.ok(await page.locator(photo).count());
  });
}

async function stalledStudy(t, viewport = {}) {
  const { page } = await openImagery(t, browser, { ...viewport, sideMeters: 180, waitForRefinement: false });
  await page.route(page.url(), route => route.request().isNavigationRequest() ? route.abort("aborted") : route.fallback());
  await page.evaluate(() => {
    const original = window.fetch;
    const held = new Map();
    const reads = [];
    // Resolve even after abort. A completed catalog body must never start
    // tile reads for the old account, even if navigation is interrupted.
    window.fetch = async (path, init) => {
      if (typeof path !== "string" || !/^\/api\/(cover|geology|groundwater|soils|remote\/planet)/.test(path))
        return original(path, init);
      reads.push({ path, profile: new Headers(init.headers).get("X-Landform-Profile") });
      const [route] = path.split("?");
      if ((path === "/api/remote/planet" || route === "/api/groundwater/wells") && !held.has(route)) {
        const wait = Promise.withResolvers();
        held.set(route, { ...wait, signal: init.signal });
        return wait.promise;
      }
      return new Response(null, { status: 403 });
    };
    window.stalled = {
      held, reads,
      release(status = 200) {
        held.get("/api/remote/planet").resolve(status === 200
          ? Response.json({ tiles: ["https://tiles.openfreemap.org/planet/edition/{z}/{x}/{y}.pbf"] })
          : new Response(null, { status }));
        held.get("/api/groundwater/wells").resolve(new Response(null, { status: 403 }));
      },
    };
  });
  await page.click("#atlas-landscape-tab");
  await page.click('[data-do="mode:groundwater"]');
  await page.waitForFunction(() => window.stalled.held.size === 2);
  assert.ok(await page.locator(photo).count(), "provider-level 403s did not expire the account");
  assert.ok(await page.evaluate(() => [...window.stalled.held.values()].every(({ signal }) => !signal.aborted)));
  return page;
}

async function release(page, status = 200) {
  return page.evaluate(async status => {
    const { held, reads } = window.stalled;
    window.stalled.release(status);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      aborted: [...held.values()].every(({ signal }) => signal.reason?.name === "AbortError"),
      tiles: reads.filter(({ path }) => path.startsWith("/api/remote/planet?")).length,
    };
  }, status);
}

for (const reason of ["a reference 401", "an account switch"]) {
  test(reason + " stops a delayed Landscape catalog and groundwater before a failed reload", async t => {
    const page = await stalledStudy(t);
    const failed = reloadFailed(page);
    if (reason === "a reference 401") {
      await page.route("**/api/reference/roads?**", route => route.fulfill({ status: 401 }));
      await page.click("#layers-button");
      await page.click(".ft-open");
      await page.locator('.ft-reference input[data-reference="roads"]').evaluate(el => el.click());
    } else {
      await page.route(me, route => route.fulfill({
        json: { access: "full", user: { id: "brook", name: "Brook", handle: "brook", units: "imperial" } },
      }));
      await page.evaluate(() => dispatchEvent(new Event("focus")));
    }
    await failed;
    assert.deepEqual(await release(page), { aborted: true, tiles: 0 });
    assert.equal(await page.locator(photo).count(), 0);
    assert.equal(await page.locator(refresh).count(), 0);
  });
}

for (const path of ["/api/remote/planet", "/api/groundwater/wells"]) {
  test("a 401 from " + path + " clears imagery and stops both Landscape readers", async t => {
    const page = await stalledStudy(t);
    const failed = reloadFailed(page);
    await page.evaluate(path => window.stalled.held.get(path).resolve(new Response(null, { status: 401 })), path);
    await failed;
    assert.deepEqual(await release(page), { aborted: true, tiles: 0 });
    assert.equal(await page.locator(photo).count(), 0);
  });
}

test("phone history stops readers until the same profile returns and ignores a cancelled 401", async t => {
  const page = await stalledStudy(t, { width: 375, height: 812, hasTouch: true });
  const account = Promise.withResolvers();
  t.after(() => account.resolve());
  await page.route(me, async route => {
    await account.promise;
    await route.fulfill({ status: 503, json: {} });
  }, { times: 1 });
  const rejected = page.waitForResponse(me);
  const checking = page.waitForRequest(me);
  await page.evaluate(() => {
    document.querySelector('#gw-add [name="name"]').value = "Draft observation";
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await checking;
  assert.equal(await page.locator(refresh).count(), 0);
  assert.ok(await page.evaluate(() => [...window.stalled.held.values()].every(({ signal }) => signal.aborted)));
  account.resolve();
  assert.equal((await rejected).status(), 503);
  assert.equal(await page.locator(refresh).count(), 0);
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await page.locator(refresh + ":enabled").waitFor();
  assert.equal(await page.inputValue('#gw-add [name="name"]'), "Draft observation");
  assert.deepEqual(await release(page, 401), { aborted: true, tiles: 0 });
  await page.click(refresh);
  const reads = await page.evaluate(() => window.stalled.reads.filter(({ path }) => path.startsWith("/api/groundwater/wells?")));
  assert.deepEqual(reads.map(({ profile }) => profile), ["river", "river"]);
  await page.click('[data-do="mode:land"]');
  await page.click('[data-section="sources"] summary');
  await page.click('[data-do="retry"]');
  const catalogs = await page.evaluate(() => window.stalled.reads.filter(({ path }) => path === "/api/remote/planet"));
  assert.deepEqual(catalogs.map(({ profile }) => profile), ["river", "river"]);
});

for (const width of [1280, 375]) {
  test("a signed-in study retains its aerial after both groundwater services stop at " + width, async t => {
    const page = await stalledStudy(t, { width, height:812 });
    await release(page, 410);
    const panel = page.locator(".gw");
    await panel.getByText("Aquifer requests have stopped for this study.").waitFor();
    assert.match(await panel.innerText(), /Well requests have stopped for this study/);
    assert.equal(await page.locator(refresh).isDisabled(), true);
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await page.locator(photo).count());
    const count = () => page.evaluate(() => window.stalled.reads.length);
    const before = await count();
    await page.click('[data-do="mode:land"]');
    await page.click('[data-section="sources"] summary');
    await page.click('[data-do="retry"]');
    await page.click('[data-do="mode:groundwater"]');
    assert.equal(await count(), before);
    assert.equal(await page.locator(refresh).isDisabled(), true);
  });
}

for (const change of [false, true]) {
  test("applying the " + (change ? "adjusted" : "same") + " outline keeps refusals on the original survey", async t => {
    const { page } = await openImagery(t, browser, { sideMeters: 180, waitForRefinement: false });
    const blocked = [];
    const allowed = [];
    await page.route(/\/api\/(soils\/fema|geology\/point|atlas\/life\/landfire|remote\/planet|groundwater\/wells)\b/, route => {
      blocked.push(new URL(route.request().url()).pathname);
      return route.fulfill({ status: 403 });
    });
    await page.route("**/api/soils/ssurgo?*", route => {
      allowed.push(route.request().url());
      return route.fulfill({ status: 503 });
    });
    async function load() {
      await page.click("#open-atlas");
      await page.locator("#ls-save:enabled").waitFor();
      await page.click('[data-atlas="lens:plant"]');
      await page.selectOption('[data-atlas="id"]', "landfire");
      await page.click('[data-atlas="load:landfire"]');
      assert.match(await page.locator(".pa [role=alert]").first().innerText(), /declined access/);
      await page.click('[data-do="mode:land"]');
      await page.click('[data-do="mode:groundwater"]');
      await page.locator("#ls-save:enabled").waitFor();
    }
    await load();
    assert.deepEqual([...new Set(blocked)].sort(), [
      "/api/atlas/life/landfire", "/api/geology/point", "/api/groundwater/wells", "/api/remote/planet", "/api/soils/fema",
    ]);
    assert.equal(allowed.length, 1);
    blocked.length = 0;
    await page.click("#atlas-property-menu > summary");
    await page.click("#custom-button");
    if (change) {
      await page.click("#adjust-area");
      const corner = page.locator('#map [data-vertex-index="0"]');
      const position = await corner.getAttribute("transform");
      await corner.press("ArrowRight");
      assert.notEqual(await corner.getAttribute("transform"), position);
      await page.click("#finish-area");
    }
    await page.click("#load-terrain");
    await page.locator("#site-setup").waitFor({ state: "hidden" });
    await load();
    assert.deepEqual(blocked, [], "a new outline must not reopen refused services");
    assert.equal(allowed.length, 2, "another provider can still recalculate the outline");
    assert.ok(await page.locator(photo).count());
  });
}
