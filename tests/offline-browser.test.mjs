import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

test(
  "saved study reopens on file: without a network, accepts edits and exports an updated copy",
  {
    skip:
      process.env.LANDFORM_OFFLINE_BROWSER !== "1" &&
      "Run with LANDFORM_OFFLINE_BROWSER=1 and Playwright Chromium",
  },
  async (t) => {
    const { chromium } = await import("playwright");
    const { build } = await import("esbuild");
    const root = fileURLToPath(new URL("../", import.meta.url));
    const dir = await mkdtemp(join(tmpdir(), "landform-offline-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const browser = await chromium.launch({
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    });
    t.after(() => browser.close());
    const app = await build({
      absWorkingDir: root,
      entryPoints: ["landscape/index.ts"],
      bundle: true,
      format: "iife",
      globalName: "LandformLandscape",
      platform: "browser",
      target: "es2022",
      write: false,
      minify: true,
    });
    const errors = [];
    async function tab() {
      const page = await browser.newPage({ viewport: { width: 1460, height: 950 } });
      page.on("pageerror", (error) => errors.push(error.message.slice(0, 256)));
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(msg.text().slice(0, 256));
      });
      return page;
    }
    const online = await tab();
    await online.route("https://planner.test/**", (route) => {
      const path = new URL(route.request().url()).pathname.slice(1) || "index.html";
      if (path === "api/v1/me") return route.fulfill({ json: {user:null,loginEnabled:false} });
      if (path === "assets/vendor-field/landscape.js")
        return route.fulfill({
          contentType: "text/javascript",
          body: Buffer.from(app.outputFiles[0].contents),
        });
      if (!/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(path)) return route.abort();
      return route.fulfill({ path: join(root, path) });
    });
    await online.goto("https://planner.test/");
    await online.locator("#plan-spacing").selectOption("60");
    await online.locator("#open-landscape").click();
    await online.waitForSelector("#ls-save:enabled");

    await online.click('[data-do="mode:ai"]');
    await online.click('[data-do="analyze"]');
    await online.waitForSelector(".ls-review");
    async function saveAndReopen(page, name) {
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.locator("#ls-save").click(),
      ]);
      const file = join(dir, name);
      await download.saveAs(file);
      const reopened = await tab();
      reopened.on("request", (request) => {
        if (/^https?:/.test(request.url())) errors.push(request.url());
      });
      await reopened.context().setOffline(true);
      await reopened.goto(pathToFileURL(file).href);
      await reopened.waitForSelector("#ls-save:enabled");
      await reopened.waitForFunction(
        () => document.querySelector("#terrain-3d").dataset.aerialStatus === "ready",
      );
      assert.equal(await reopened.locator("#plan-spacing").inputValue(), "60");
      await reopened.waitForSelector(".ls-review");
      assert.match(await reopened.locator("#landscape-tools").innerText(), /random forest/i);
      await reopened.click('[data-do="analyze"]');
      await reopened.waitForSelector("#ls-save:enabled");
      assert.equal(await reopened.locator("#landscape-tools [role=alert]").count(), 0);
      assert.equal(await reopened.locator("#atlas-landscape-tab").getAttribute("aria-selected"), "true");
      assert.equal(await reopened.locator("#explorer-button").isVisible(), false);
      assert.equal(
        await reopened.evaluate(() => window.LandformLandscape.offline.data.points.length),
        32000 * 4,
      );
      assert.equal(await reopened.evaluate(() => window.LandformTransou.elevations.length), 1280 * 768);
      assert.deepEqual(errors, []);
      return reopened;
    }

    const first = await saveAndReopen(online, "study.html");
    const note = "</script><script>throw Error(1)</script>";
    await first.locator("#ls-note").evaluate((el, value) => {
      el.value = value;
    }, note);
    await first.locator('[data-do="note"]').evaluate((el) => el.click());
    const second = await saveAndReopen(first, "study-with-notes.html");
    assert.equal(
      await second.evaluate(() => window.LandformLandscape.offline.edits.marks.at(-1).label),
      note,
    );
    await second.locator('[data-do="mode:atlas"]').click();
    await second.locator('[data-atlas="lens:model"]').click();
    await second.locator('[data-atlas="analog"]').click();
    assert.match(await second.locator(".pa-description").textContent(), /Similarity/);
    assert.equal(await second.evaluate(() => Object.keys(window.LandformLandscape.offline.atlas.layers).length), 33);
    assert.deepEqual(errors, []);
    await second.locator("#mobile-editor").click();
    await second.locator("#plan-bearing").press("ArrowRight");
    assert.match(await second.locator("#bearing-value").textContent(), /91°/);
    assert.deepEqual(errors, []);
  },
);
