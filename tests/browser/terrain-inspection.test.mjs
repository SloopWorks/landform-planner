import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
});
after(() => browser?.close());
const url = new URL("../../index.html", import.meta.url).href;

async function open(t, width, fallback = false) {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    offline: true,
    hasTouch: width < 500,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  if (fallback)
    await page.addInitScript(() => {
      const get = WebGLRenderingContext.prototype.getExtension;
      WebGLRenderingContext.prototype.getExtension = function (key) {
        return key === "OES_element_index_uint" ? null : get.call(this, key);
      };
    });
  await page.goto(url);
  return page;
}

for (const fallback of [false, true])
  test("3D resolves supported detail and preserves the grid, 16-bit fallback " + fallback, async (t) => {
    const page = await open(t, 1440, fallback);
    await page.click("#view-terrain");
    await page.selectOption("#terrain-surface", "relief");
    const zoom = (n) =>
      page.locator("#zoom-in").evaluate((b, n) => {
        while (n-- && !b.disabled) b.click();
      }, n);
    await page.evaluate(() => {
      window.saved = window.LandformTransou.elevations.slice();
    });
    await zoom(7);
    await page.waitForFunction(() => document.querySelector("#terrain-3d").dataset.lodStatus === "local");
    const data = await page.locator("#terrain-3d").evaluate((el) => ({ ...el.dataset }));
    assert.ok(Number(data.lodMeshSpacing) < (fallback ? 8 : 4.2), data.lodMeshSpacing);
    assert.ok(Number(data.lodVertices) < (fallback ? 65536 : 160000));
    if (!fallback) assert.ok(Number(data.lodVertices) > 65535);
    await zoom(24);
    await page.waitForFunction(
      () => document.querySelector("#terrain-3d").dataset.lodMeshSpacing === "3.125",
    );
    assert.ok(
      await page.evaluate(() => window.saved.every((v, i) => v === window.LandformTransou.elevations[i])),
    );
  });
test("hillshade retains the packaged grid", async (t) => {
  const page = await open(t, 375);
  assert.deepEqual(
    await page.evaluate(async () => {
      const i = new Image();
      i.src = document.querySelector('#map [data-layer="hillshade"] image').getAttribute("href");
      await i.decode();
      return [i.width, i.height];
    }),
    [1280, 768],
  );
});
for (const width of [1440, 360])
  test("keyboard inspection survives a panel rebuild at " + width, async (t) => {
    const page = await open(t, width);
    await page.click("#atlas-landscape-tab");
    await page.waitForSelector("#ls-save:enabled");
    const section = page.locator("#ls-section");
    assert.equal(await section.getAttribute("role"), "slider");
    await section.scrollIntoViewIfNeeded();
    await section.focus();
    await section.press("Home");
    const first = Number(await section.getAttribute("aria-valuenow"));
    await page.keyboard.press("ArrowRight");
    assert.equal(Number(await section.getAttribute("aria-valuenow")) - first, 3.125);
    assert.equal(await page.evaluate(() => document.activeElement.id), "ls-section");
    assert.match(await section.getAttribute("aria-valuetext"), /ft/);
    assert.match(await page.locator("#ls-support").innerText(), /644/);
    assert.match(await page.locator("#ls-height").innerText(), /Interpolated/);
    await page.keyboard.press("End");
    assert.ok(Number(await section.getAttribute("aria-valuenow")) > first + 2000);
    if (width < 500) await section.tap();
    await page.click('[data-section="elevation"] summary');
    const evidence = page.locator('[data-section="elevation"]');
    assert.match(await evidence.innerText(), /3\.125 US survey ft/);
    assert.match(await evidence.innerText(), /GEOID12B/);
    assert.ok(await evidence.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  });

test("Mill Creek section and probe respect the simulated gap", async (t) => {
  const page = await open(t, 1280);
  await page.click("#atlas-property-menu summary");
  await page.click("#sample-button");
  await page.click("#atlas-landscape-tab");
  const graph = page.locator("#ls-section");
  await graph.waitFor();
  const point = await page.locator("#map").evaluate((map) => {
    const { x, y } = new DOMPoint(800, 479).matrixTransform(map.getScreenCTM());
    return { x, y };
  });
  await page.mouse.click(point.x, point.y);
  await graph.press("End");
  assert.match(await graph.getAttribute("aria-valuetext"), /No elevation here/);
  assert.match(await page.textContent("#ls-height"), /Simulated terrain · No elevation here/);
  assert.match(await page.textContent("#ls-support"), /· [1-9]\d* missing/);
  assert.equal(await page.locator(".ls-stats strong").nth(1).textContent(), "—");
  assert.doesNotMatch(await page.innerText("#landscape-tools"), /Falls toward/);
  await graph.press("Home");
  assert.doesNotMatch(await graph.getAttribute("aria-valuetext"), /No elevation here/);
});

test("section navigation keeps the graph in view while checking passes", async (t) => {
  const page = await open(t, 375);
  await page.click("#atlas-landscape-tab");
  await page.click('[data-do="mode:passes"]');
  const graph = page.locator("#ls-section");
  await graph.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await graph.press("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement.id), "ls-section");
  assert.ok(
    await graph.evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      const frame = el.closest("#landscape-tools").parentElement.getBoundingClientRect();
      return top >= frame.top - 1 && bottom <= frame.bottom + 1 && top >= 0 && bottom <= innerHeight;
    }),
  );
});
