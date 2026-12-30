import assert from "node:assert/strict";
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

const february = "2026-02-28", march = "2026-03-02";
const photo = [...colors[301], 255], gap = [0, 0, 0, 0];
const overview = '#map [data-layer="aerial"] image:not([data-aerial-detail])';
const west = 0.22, disputed = 0.375, east = 0.75;

// Read the same three ground positions from the actual overview, detail
// window or Fields canvas, independently of the point and coverage labels.
async function samples(surface) {
  return surface.evaluate(async (el, positions) => {
    let canvas = el, frame = el;
    if (el instanceof SVGImageElement) {
      frame = el.parentElement.querySelector("image:not([data-aerial-detail])");
      const image = new Image();
      image.src = el.getAttribute("href");
      await image.decode();
      canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext("2d").drawImage(image, 0, 0);
    }
    const whole = frame.getBoundingClientRect(), crop = el.getBoundingClientRect();
    const paint = canvas.getContext("2d");
    return positions.map(fraction => {
      const x = Math.floor((whole.left + whole.width * fraction - crop.left) / crop.width * canvas.width);
      const y = Math.floor((whole.top + whole.height * 0.48 - crop.top) / crop.height * canvas.height);
      if (x < 0 || x >= canvas.width || y < 0 || y >= canvas.height) throw Error("Probe outside crop");
      return [...paint.getImageData(x, y, 1, 1).data];
    });
  }, [west, disputed, east]);
}

async function pick(page, surface, fraction) {
  const box = await surface.boundingBox();
  await page.mouse.click(box.x + fraction * box.width, box.y + 0.48 * box.height);
}

async function openFlight(t, options = {}) {
  const gate = Promise.withResolvers();
  let seams = 0;
  const { page, requests } = await openImagery(t, browser, {
    ...options,
    intercept(url) {
      // Delay the repeat before the Worker starts its short upstream timeout.
      if (seams && url.pathname === "/api/imagery/nc-2024/catalog") return gate.promise;
    },
    onQuery(delivery, features) {
      if (delivery !== "seams") return;
      seams++;
      if (seams === 1) return;
      // Leave tile 301 intact. First move the common edge from 50% to
      // 25%, then withdraw February and extend March over the full frame.
      const ring = features[0].geometry.rings[0];
      const left = ring[0][0], middle = ring[2][0];
      if (seams === 3) features.shift();
      for (const { geometry } of features)
        for (const point of geometry.rings[0]) if (point[0] === middle) point[0] = seams === 3 ? left : (left + middle) / 2;
    },
  });
  const done = () => page.locator("#imagery-provider:enabled").waitFor({ state: "attached" });
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "nc-2024");
  await page.click("#imagery-search");
  await done();
  assert.equal(seams, 1);
  await page.selectOption("#satellite-date", february);
  async function repeat(whilePending) {
    const before = requests.length, previous = seams;
    await page.click("#atlas-info-tab");
    await page.click("#imagery-search");
    try {
      await whilePending?.();
    } finally {
      gate.resolve();
    }
    await done();
    assert.equal(seams, previous + 1);
    assert.equal(await page.locator('#satellite-date option[value="item:nc-2024:301"]').count(), 1);
    assert.deepEqual(requests.slice(before).map(u => u.pathname), ["/api/imagery/nc-2024/catalog"]);
  }
  return { page, requests, repeat };
}

test("NC repeat lookup removes disputed days from Map and zoom while preserving the photograph", async t => {
  const { page, requests, repeat } = await openFlight(t, { width: 375, height: 812 });
  const image = page.locator(overview), probe = page.locator("#satellite-probe");
  const date = page.locator("#satellite-date");
  assert.deepEqual(await samples(image), [photo, photo, gap]);
  await pick(page, image, disputed);
  assert.match(await probe.textContent(), /2026-02-28.*nc-2024:301/);
  const coverage = async () => Number.parseFloat(await page.textContent("#satellite-status"));
  const initial = await coverage();
  await repeat();
  assert.deepEqual(await samples(image), [photo, gap, gap]);
  assert.equal(await date.inputValue(), february);
  assert.match(await probe.textContent(), /No eligible sample/);
  assert.match(await page.textContent("#imagery-notice"), /Flight maps changed.*confirmed days/);
  const remaining = await coverage();
  assert.ok(remaining > 0 && remaining < initial / 2, "The outline excludes the frame's outer margin");
  assert.match(await page.textContent("#map-mode-label"), /2026-02-28/);
  const before = requests.length;
  await date.selectOption(march);
  assert.deepEqual(await samples(image), [gap, gap, photo]);
  assert.match(await probe.textContent(), /No eligible sample/);
  await date.selectOption("");
  assert.deepEqual(await samples(image), [photo, photo, photo]);
  assert.match(await probe.textContent(), /Exposure day unknown.*nc-2024:301/);
  assert.match(await page.textContent("#imagery-evidence"), /Preview flight days inside the outline · 2026-02-28, 2026-03-02, Unknown day/);
  await pick(page, image, west);
  assert.match(await probe.textContent(), /2026-02-28.*nc-2024:301/);
  await pick(page, image, east);
  assert.match(await probe.textContent(), /2026-03-02.*nc-2024:301/);
  await date.selectOption(february);
  assert.equal(requests.length, before);
  await page.locator("#zoom-in").evaluate(button => { button.click(); button.click(); });
  const detail = page.locator('#map [data-aerial-detail][aria-busy="false"]');
  assert.deepEqual(await samples(detail), [photo, gap, gap]);
  assert.match(await page.textContent("#satellite-status"), /% of preview samples inside the outline are valid/);
  assert.match(await page.textContent("#imagery-scope"), /Zoom can reveal finer imagery/);
  const evidence = page.locator("#imagery-evidence");
  assert.match(await evidence.textContent(), /Preview selection · nc-2024:301/);
  const lines = await evidence.locator("p").allTextContents();
  assert.ok(lines.includes("Preview flight days inside the outline · " + february));
  assert.ok(lines.includes("Preview samples inside the outline · " + remaining + "% eligible · " + remaining + "% selected."));
  await pick(page, image, disputed);
  assert.match(await probe.textContent(), /No eligible sample/);
  assert.ok(requests.length > before);
  assert.ok(requests.slice(before).every(u => u.pathname === "/api/imagery/nc-2024/image"));

  await page.click("#fit-map");
  await detail.waitFor({ state: "detached" });
  await repeat();
  assert.equal(await date.inputValue(), february);
  assert.match(await date.locator("option:checked").textContent(), /2026-02-28.*no longer verified/i);
  assert.equal(await coverage(), 0);
  if (await image.count()) assert.deepEqual(await samples(image), [gap, gap, gap]);
  await date.selectOption("");
  assert.equal(await date.locator('option[value="2026-02-28"]').count(), 0);
  assert.deepEqual(await samples(image), [photo, photo, photo]);
});

test("NC repeat lookup refreshes both cached Fields panes, coverage and probes without adding a tile", async t => {
  const { page, repeat } = await openFlight(t);
  const key = name => page.locator('#landscape-tools [data-atlas="' + name + '"]').first();
  const canvas = page.locator("#map [data-landscape] canvas");
  const probes = page.locator(".pa-image-probes p");
  await page.click("#mobile-editor");
  await page.click("#open-atlas");
  await page.click("#view-map");
  await key("lens:field").click();
  await key("id").selectOption("imagery");
  await key("compare").click();
  await pick(page, canvas, disputed);
  const coverage = () => page.locator(".pa-comparison dd").allTextContents();
  const before = await coverage();
  assert.equal(before.length, 3);
  await repeat(async () => {
    // Hiding Fields releases the canvases. Reopen while the response is
    // pending so both panes and the support counts are already cached.
    await page.click("#atlas-landscape-tab");
    assert.deepEqual(await samples(canvas), [photo, photo, photo]);
    assert.match(await probes.nth(0).textContent(), /Left.*2026-02-28.*nc-2024:301/);
    assert.match(await probes.nth(1).textContent(), /Right.*2026-03-02.*No eligible/);
    assert.deepEqual(await coverage(), before);
  });
  assert.deepEqual(await samples(canvas), [photo, gap, photo]);
  assert.match(await probes.nth(0).textContent(), /Left.*2026-02-28.*No eligible/);
  assert.match(await probes.nth(1).textContent(), /Right.*2026-03-02.*No eligible/);
  const after = await coverage();
  assert.notEqual(after[0], before[0], "February loses the disputed strip");
  assert.deepEqual(after.slice(1), before.slice(1), "March and the common sample count stay unchanged");
  await key("split").press("End");
  assert.deepEqual(await samples(canvas), [photo, gap, gap]);
  await key("split").press("Home");
  assert.deepEqual(await samples(canvas), [gap, gap, photo]);
  const options = await key("pin").locator("option").allTextContents();
  const year = options.findIndex(label => label.includes("2026-01-01 to 2026-12-31 · day unknown"));
  assert.ok(year >= 0, "the disputed strip retains its tile year");
  await key("pin").selectOption(String(year));
  await key("split").press("End");
  assert.deepEqual(await samples(canvas), [gap, photo, gap]);
});

test("rechecking NC after the first flight service outage verifies a previously unknown date", async t => {
  let attempts = 0;
  const { page } = await openImagery(t, browser, {
    onQuery(delivery) {
      if (delivery === "seams" && ++attempts === 1) throw Error("Temporary flight service failure");
    },
  });
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "nc-2024");
  const option = page.locator('#satellite-date option[value="' + february + '"]');
  const search = async () => {
    await page.click("#imagery-search");
    await page.locator("#imagery-provider:enabled").waitFor({ state:"attached" });
  };
  await search();
  assert.equal(attempts,1);
  assert.equal(await option.count(),0);
  await search();
  assert.equal(attempts,2);
  assert.equal(await option.count(),1);
  await page.selectOption("#satellite-date", february);
  assert.match(await page.textContent("#imagery-evidence"), /2026-02-28/);
  assert.deepEqual(await samples(page.locator(overview)), [photo, photo, gap]);
});

test("NC flight days only in padding stay out of the outline summary but remain credited on the map", async t => {
  const { page } = await openImagery(t, browser, {
    onQuery(delivery, features) {
      if (delivery !== "seams") return;
      // Only the last 1% of the full frame is in the March flight.
      const ring = features[0].geometry.rings[0], left = ring[0][0], middle = ring[2][0];
      for (const { geometry } of features)
        for (const p of geometry.rings[0]) if (p[0] === middle) p[0] = left + 1.98 * (middle - left);
    },
  });
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "nc-2024");
  await page.click("#imagery-search");
  await page.locator('#satellite-date option[value="group:nc-2024"]').waitFor({ state: "attached" });
  await page.selectOption("#satellite-date", "group:nc-2024");
  await page.click("#imagery-center");
  assert.match(await page.textContent("#satellite-status"), /^100%/);
  assert.match(await page.textContent("#satellite-probe"), /2026-02-28.*nc-2024:301/);
  assert.match(await page.textContent("#map-mode-label"), /Multiple dates/);
  assert.match(await page.textContent("#map-credit"), /NC OneMap/);
  const dates = page.locator("#imagery-evidence p").filter({ hasText: "Preview flight days" });
  assert.deepEqual(await dates.allTextContents(), ["Preview flight days inside the outline · " + february]);
  await page.selectOption("#satellite-date", march);
  assert.match(await page.textContent("#satellite-status"), /^0%/);
  assert.match(await page.textContent("#satellite-probe"), /No eligible sample/);
  assert.equal(await dates.count(), 0);
});
