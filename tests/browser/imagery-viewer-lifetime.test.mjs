import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { gaussianFixture } from "../fixtures/gaussian.mjs";
import { mapPixels, openImagery } from "../fixtures/imagery-browser.mjs";
import { colors } from "../fixtures/imagery-service.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
});
after(() => browser?.close());

async function startLookup(page) {
  await page.click("#atlas-info-tab");
  await page.click("#imagery-review-lookup > summary");
  await page.selectOption("#imagery-provider", "nc-2024");
  const catalog = page.waitForRequest(/\/nc-2024\/catalog\?/);
  await page.click("#imagery-search");
  await catalog;
  await page.click("#mobile-editor");
}

async function checkRelief(page) {
  await page.click("#open-site-model");
  await page.locator(".sm-caption").filter({ hasText: /Study/ }).waitFor();
  assert.equal(await page.inputValue("#sm-layer"), "relief");
  assert.equal(await page.locator('#sm-layer option[value="aerial"]').count(), 0);
  await page.click('.site-model [data-site="close"]');
  await page.click("#view-ar");
  await page.locator(".far[data-alignment=preview]").waitFor();
  assert.equal(await page.locator('#far-tint option[value="aerial"]').count(), 0);
  assert.equal(await page.locator('#far-tint option[value="hillshade"]').count(), 1);
  assert.doesNotMatch(await page.textContent("#far-credit"), /OneMap|NAIP/);
  await page.click('.far [data-act="close"]');
}

test("a regional preview without an original stays out of Site model and Field AR", async t => {
  const { page } = await openImagery(t, browser, {
    waitForRefinement: false,
    intercept: url => url.pathname === "/api/us/imagery" ? new Response(null, { status: 204 }) : undefined,
  });
  await startLookup(page);
  await page.locator('#map [data-layer="aerial"] image').first().waitFor({ state: "attached" });
  assert.deepEqual((await mapPixels(page)).left, [...colors[301], 255]);
  await checkRelief(page);
  assert.deepEqual((await mapPixels(page)).left, [...colors[301], 255]);
});

for (const viewer of ["Field AR", "Site model", "Site model during decode"]) {
  test("access loss clears the original from " + viewer, async t => {
    const lookup = Promise.withResolvers();
    const { page } = await openImagery(t, browser, {
      intercept: url => url.pathname.endsWith("/nc-2024/catalog") ? lookup.promise : undefined,
    });
    const late = viewer.endsWith("decode");
    try {
      await startLookup(page);
      if (viewer === "Field AR") {
        await page.click("#view-ar");
        await page.locator('.far [data-act="layers"]:visible').first().click();
        await page.selectOption("#far-tint", "aerial");
        await page.locator("#far-legend").filter({ hasText: "Aerial imagery" }).waitFor();
        await page.evaluate(() => { window.previousLocator = document.querySelector("#far-locator canvas"); });
      } else {
        if (late) await page.evaluate(() => {
          // Hold the decoded original until the viewer has been withdrawn.
          const hold = Promise.withResolvers();
          window.finishDecode = hold.resolve;
          const decode = HTMLImageElement.prototype.decode;
          const draw = CanvasRenderingContext2D.prototype.drawImage;
          HTMLImageElement.prototype.decode = async function () {
            await decode.call(this);
            if (this.src.startsWith("blob:") && document.querySelector(".site-model[open]")) {
              window.pendingImage = this;
              await hold.promise;
            }
          };
          CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
            if (image === window.pendingImage) window.staleDraw = true;
            return draw.call(this, image, ...args);
          };
        });
        await page.click("#open-site-model");
        assert.equal(await page.inputValue("#sm-layer"), "aerial");
        if (late) await page.waitForFunction(() => !!window.pendingImage);
        else await page.locator(".sm-caption").filter({ hasText: /Study · Aerial/ }).waitFor();
      }
    } finally {
      lookup.resolve(new Response(null, { status: 403 }));
    }
    await page.waitForFunction(() => document.querySelector("#satellite-review").hidden);
    assert.equal(await page.locator("dialog.site-model,dialog.far").count(), 0);
    if (viewer === "Field AR")
      assert.equal(await page.evaluate(() => window.previousLocator.width), 0);
    if (late) {
      await page.evaluate(() => window.finishDecode());
      assert.equal(await page.evaluate(() => !!window.staleDraw), false);
    }
    await checkRelief(page);
  });
}

test("the first private save without a photograph preserves the local scene", async t => {
  const { page } = await openImagery(t, browser, {
    waitForRefinement: false,
    intercept: url => url.pathname === "/api/us/imagery" ? new Response(null, { status: 204 }) : undefined,
  });
  const project = { id: crypto.randomUUID(), name: "Clover field", role: "owner", updatedAt: 1, revision: 1 };
  await page.route("**/api/v1/projects", route =>
    route.fulfill({ json: route.request().method() === "GET" ? { projects: [] } : { project } }));
  await page.route("**/api/v1/projects/*/room", route =>
    route.fulfill({ json: { annotations: [], participants: [], layers: [], role: "owner", revision: 1 } }));
  await page.click("#open-site-model");
  await page.click('.site-model [data-site="capture"]');
  await page.locator(".site-model input[type=file]").setInputFiles({
    name: "synthetic.lfgauss", mimeType: "application/octet-stream", buffer: gaussianFixture(),
  });
  const caption = page.locator(".sm-caption").filter({ hasText: "Gaussian scene" });
  await caption.waitFor();
  await page.click('.site-model [data-site="close"]');
  await page.click("#project-workspace");
  await page.click(".wp-drawer [data-wp=create]");
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
  await page.click(".wp-drawer [data-wp=close]");
  await page.click("#open-site-model");
  await caption.waitFor();
});
