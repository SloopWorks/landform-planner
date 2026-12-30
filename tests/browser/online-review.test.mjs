import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { strFromU8, unzipSync } from "fflate";
import { consentPage } from "../../desktop/consent.ts";
import { productionOrigin, desktopOrigin, visionJob, fingerprint } from "../../landscape/vision-contract.ts";
import { example } from "../../landscape/study-review.ts";

test("invited example, layer comparison, export and explicit consent for a matching result", async (t) => {
  const browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-accelerated-2d-canvas"],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1270, height: 900 }, offline: true, serviceWorkers: "block" });
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const errors = [];
  const incoming = [];
  context.on("page", (tab) => tab.on("pageerror", (err) => errors.push(err.message)));
  // Intercept every outbound request. Exercise the real popup and strict
  // schema without involving a remote image service, a login or an API key.
  await context.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin === desktopOrigin && url.pathname === "/")
      return route.fulfill({ contentType: "text/html", body: consentPage("local-test", false) });
    if (url.origin === desktopOrigin && url.pathname === "/review") {
      incoming.push(req);
      const job = visionJob.parse(req.postDataJSON());
      return route.fulfill({
        json: {
          ...example,
          digest: await fingerprint(job),
          prediction: { ...example.prediction, summary: "<em>Untrusted example</em>" },
        },
      });
    }
    if (url.origin !== productionOrigin) return route.abort();
    if (url.pathname === "/api/v1/me")
      return route.fulfill({ json: { access: "full", user: { id: "demo", name: "River", handle: "river", units: "imperial" } } });
    const path = url.pathname.slice(1) || "index.html";
    if (!/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(path)) return route.abort();
    return route.fulfill({ path: join(root, path) });
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    const old = WebGLRenderingContext.prototype.getUniformLocation;
    WebGLRenderingContext.prototype.getUniformLocation = function (program, name) {
      if (name === "uUseReview" && this.canvas.id === "terrain-3d") window.ground = program;
      return old.call(this, program, name);
    };
  });
  const waitTexture = (enabled) =>
    page.waitForFunction((wanted) => {
      const gl = document.querySelector("#terrain-3d").getContext("webgl");
      return (
        window.ground &&
        gl.getUniform(window.ground, gl.getUniformLocation(window.ground, "uUseReview")) === wanted
      );
    }, enabled);
  const act = (key) => page.locator('[data-do="' + key + '"]');
  const dl = async (key) => {
    const [download] = await Promise.all([page.waitForEvent("download"), act(key).click()]);
    return readFile(await download.path());
  };
  await page.goto(productionOrigin + "/#online");
  await act("vision-hit:1").waitFor();
  assert.equal(await page.locator('[data-do^="vision-hit:"]').count(), 6);
  assert.equal(await page.locator("#view-terrain").getAttribute("aria-pressed"), "true");
  const probe = page.locator(".ls-location p");
  const start = await probe.innerText();
  await act("vision-hit:1").click();
  assert.notEqual(await probe.innerText(), start);
  assert.match(await page.locator(".ls-checks").innerText(), /Check on site/);
  assert.ok(await page.isVisible("#ls-pixels"));
  const overlay = page.locator("[data-toggle=suggestions]");
  await waitTexture(true);
  await overlay.uncheck();
  await waitTexture(false);
  await page.locator("[data-toggle=analysisPhoto]").check();
  await waitTexture(true);
  assert.equal(await overlay.isChecked(), false);
  await page.locator("[data-section=compare] summary").click();
  assert.match(await page.locator("[data-section=compare]").innerText(), /Survey drainage/);
  const checks = JSON.parse((await dl("export")).toString()).features.filter(
    (f) => f.properties.layer === "Online review",
  );
  assert.equal(checks.length, 6);
  assert.equal(checks[1].properties.verified, false);
  const files = unzipSync(await dl("terrain-export"));
  assert.ok(files["classes.tif"] && files["agreement.tif"]);
  assert.equal(JSON.parse(strFromU8(files["metadata.json"])).image.kind, "example");
  await act("vision-new").click();
  await act("vision:prepare").click();
  await act("vision:connect").waitFor();
  const plain = visionJob.parse(JSON.parse((await dl("vision-job")).toString()));
  assert.equal(plain.atlas, undefined);
  const summaries = page.locator('[data-section="atlas-review"]');
  await summaries.locator("summary").click();
  assert.match(await summaries.innerText(), /NASA OPERA S1 · Requested catalog day 2026-12-06 · Observation day unverified/);
  assert.equal(await act("vision:atlas").getAttribute("aria-pressed"), "false");
  await act("vision:atlas").click();
  assert.equal(await act("vision:atlas").getAttribute("aria-pressed"), "true");
  const job = visionJob.parse(JSON.parse((await dl("vision-job")).toString()));
  assert.equal(job.image, plain.image);
  assert.deepEqual(job.cells, plain.cells);
  assert.ok(job.atlas.some((row) => row.source === "USFWS NWI" && row.mappedPonds === 2));
  assert.equal(job.soils.length, 6);
  assert.equal(job.rocks.length, 1);
  assert.ok(job.cells.some((c) => c.wetness != null && c.landform));
  const file = page.locator("#ls-import-review");
  await file.setInputFiles({
    name: "mismatch.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...example, digest: "1".repeat(64) })),
  });
  await page.locator(".ls-online [role=alert]").waitFor();
  assert.match(await page.locator(".ls-online [role=alert]").innerText(), /does not match/);
  const [popup] = await Promise.all([page.waitForEvent("popup"), act("vision:connect").click()]);
  await popup.waitForSelector("#submit:visible");
  assert.equal(incoming.length, 0);
  assert.equal(await popup.locator("#photo").getAttribute("src"), job.image);
  assert.match(await popup.locator("#count").innerText(), /whole-study atlas summaries/);
  assert.match(await popup.locator("main").innerText(), /NASA OPERA S1 date is the requested catalog day\. The observation day is unverified/);
  assert.deepEqual(JSON.parse(await popup.locator("#data").textContent()).atlas, job.atlas);
  await popup.click("#submit");
  await page.getByText("<em>Untrusted example</em>", { exact: true }).waitFor();
  assert.equal(incoming.length, 1);
  assert.deepEqual(incoming[0].postDataJSON().atlas, job.atlas);
  assert.equal(incoming[0].headers()["x-review"], "local-test");
  assert.equal(await page.locator(".ls-online em").count(), 0);
  assert.ok(await overlay.isChecked());
  await act("vision-reset").click();
  await waitTexture(false);
  assert.equal(await act("vision-hit:1").count(), 0);
  assert.ok(await act("vision:example").isVisible());
  assert.deepEqual(errors, []);
});

test("companion shows only a single recognized JPEG credit on a decoded file preview", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ offline: true, serviceWorkers: "block" });
  const requests = [];
  await context.route("**/*", (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  const credit = "Contains modified Copernicus Sentinel data 2025, 2026";
  const jpeg = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    return canvas.toDataURL("image/jpeg").split(",")[1];
  }), "base64");
  const comment = (text) => {
    const bytes = Buffer.from(text);
    const header = Buffer.from([0xff, 0xfe, 0, 0]);
    header.writeUInt16BE(bytes.length + 2, 2);
    return Buffer.concat([header, bytes]);
  };
  const scan = jpeg.indexOf(Buffer.from([0xff, 0xda]));
  assert.ok(scan > 2);
  const open = async (comments, beforeScan = [], source = jpeg) => {
    await page.setContent(consentPage("local-test", false));
    const bytes = Buffer.concat([
      source.subarray(0, 2), ...comments.map(comment), source.subarray(2, scan),
      ...beforeScan.map(comment), source.subarray(scan),
    ]);
    const job = visionJob.parse({
      version: 1, image: "data:image/jpeg;base64," + bytes.toString("base64"),
      columns: 1, rows: 1, cellFeet: 10, terrainFeet: null, soils: [], rocks: [],
      cells: [{
        id: 1, heightFt: null, ndvi: null, map: null, slope: null, relativeFt: null, wetness: null,
        edge: null, landform: null, soil: null, rock: null, feature: null,
      }],
    });
    await page.locator("#file").setInputFiles({
      name: "synthetic.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(job)),
    });
    return job;
  };
  const select = async (comments, beforeScan) => {
    const job = await open(comments, beforeScan);
    await page.locator("#submit").waitFor();
    assert.equal(await page.locator("#photo").getAttribute("src"), job.image);
    assert.ok(await page.locator("#file-warning").isVisible());
    return page.locator("main").innerText();
  };
  assert.ok((await select([credit])).includes("Image credit reported by the file · " + credit));
  assert.doesNotMatch(await page.locator("main").innerText(), /OPERA/);
  for (const comments of [[], ["<b>untrusted</b>"], [credit + "\0"], [credit, credit], ["other", credit]]) {
    assert.doesNotMatch(await select(comments), /Image credit|Sentinel|untrusted/);
  }
  assert.doesNotMatch(await select([credit], ["other"]), /Image credit|Sentinel/);

  const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(frame > 2);
  const oversized = Buffer.from(jpeg), unreadable = Buffer.from(jpeg);
  oversized.writeUInt16BE(1025, frame + 7);
  unreadable[frame + 4] = 0; // Invalid sample precision, but valid dimensions.
  for (const invalid of [oversized, unreadable]) {
    await open([credit], [], invalid);
    await page.getByText(/Choose a valid Landform job/).waitFor();
    assert.equal(await page.locator("#image-credit").textContent(), "");
    assert.ok(await page.locator("#submit").isHidden());
  }
  assert.deepEqual(requests, []);
});
