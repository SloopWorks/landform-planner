import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { sceneSchema, snapshotSchema } from "../../shared/schema.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "http://127.0.0.1";
const contours = (page) =>
  page.locator('#map [data-layer="contours"]').evaluate((node) => {
    // Compare actual SVG geometry without copying megabytes of map text.
    const text = node.innerHTML;
    let hash = 0;
    for (let i = 0; i < text.length; i++)
      hash = (hash * 31 + text.charCodeAt(i)) | 0;
    return hash;
  });

test("review a grade on the map, reopen property and offline copy, undo to recover source contours", async (t) => {
  const browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  t.after(() => browser.close());
  const errors = [];
  const tab = async () => {
    const page = await browser.newPage({
      viewport: { width: 1360, height: 880 },
    });
    // Applying and undoing rebuild both full rasters on a software renderer.
    page.setDefaultTimeout(90000);
    page.on("pageerror", (error) => errors.push(error.message));
    return page;
  };
  const page = await tab();
  const user = {
    id: crypto.randomUUID(),
    name: "Robin",
    handle: "robin",
    color: "#225138",
    units: "imperial",
  };
  const project = {
    id: crypto.randomUUID(),
    name: "Field design",
    revision: 1,
    role: "owner",
    updatedAt: Date.now(),
  };
  const path = "projects/" + project.id;
  let saved;
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const file = url.pathname.slice(1) || "index.html";
    if (/^(?:assets\/(?:vendor-field\/)?)?[a-zA-Z0-9_.-]+$/.test(file))
      return route.fulfill({ path: join(root, file) });
    const endpoint = file.slice("api/v1/".length);
    const ok = (json) => route.fulfill({ json });
    if (endpoint === "me") return ok({ user, loginEnabled: true });
    if (endpoint === "projects") {
      if (request.method() === "POST") {
        saved = request.postDataJSON();
        return ok({ project });
      }
      return ok({ projects: saved ? [project] : [] });
    }
    if (endpoint === path)
      return ok({ project, snapshot: saved.snapshot, notes: "" });
    if (endpoint === path + "/room")
      return ok({
        role: "owner",
        revision: 1,
        participants: [],
        layers: [],
        annotations: [],
      });
    return route.abort();
  });
  await page.goto(origin);
  // The field controls have an in-memory draft even before persistence.
  const fieldRadius = page.locator('[data-key="radiusBrush"]');
  await fieldRadius.evaluate((input) => { input.value = "75"; });
  const baseline = await contours(page);
  const tools = page.locator("#edit-tools");
  await page.click("#atlas-edit-tab");
  await tools.locator("[data-tool=grade]").click();
  const units = async (value) => {
    await page.click("#layers-button");
    await page.selectOption("#atlas-units", value);
    await page.click("#layers-button");
  };
  await units("metric");
  const minRadius = await page.getAttribute("#edit-radius", "min");
  assert.equal(minRadius, "2.1336");
  await page.fill("#edit-radius", minRadius);
  await page.fill("#edit-delta", "-0.01524");
  assert.match(await tools.locator(".ed-brush").innerText(), /0\.01524 m/);
  await tools.locator("[data-edit=draw]").click();
  await page.locator("#field-draw-bar").waitFor();
  await page.keyboard.press("Escape");
  await tools.locator("[data-edit=draw]").waitFor();
  await units("imperial");
  assert.equal(await page.inputValue("#edit-radius"), "7");
  assert.equal(await page.inputValue("#edit-delta"), "-0.05");
  await page.fill("#edit-radius", "100");
  await page.fill("#edit-delta", "2");
  await tools.locator("[data-edit=draw]").click();
  const { x, y } = await page.locator("#map").evaluate((svg) => {
    // Center both passes on the packaged study's initial Landscape probe.
    const p = new DOMPoint(...window.LandformTransou.address).matrixTransform(svg.getScreenCTM());
    return { x: p.x, y: p.y };
  });
  await page.mouse.move(x - 65, y);
  await page.mouse.down();
  await page.mouse.move(x + 65, y, { steps: 8 });
  await page.mouse.move(x - 65, y, { steps: 8 });
  await page.mouse.up();
  await page.click("#field-draw-bar [data-finish]");
  await page.waitForSelector("[data-edit-preview]", { state: "attached" });
  assert.equal(await contours(page), baseline);
  await tools.locator("[data-edit=apply-grade]").click();
  await tools.locator("[data-edit=undo-grade]").waitFor();
  assert.equal(await fieldRadius.inputValue(), "75");
  assert.match(await page.textContent("#map-mode-label"), /Proposed grade/);
  const proposed = await contours(page);
  assert.notEqual(proposed, baseline);
  await page.click("#view-ar");
  await page.waitForSelector(".far");
  assert.ok(
    await page.locator('.far [data-act="camera"]').first().isDisabled(),
  );
  assert.match(await page.textContent("#far-site"), /Proposed grade/);
  await page.keyboard.press("Escape");
  await page.locator(".far").waitFor({ state: "hidden" });
  await page.click("#project-workspace");
  await page.click('.wp-drawer [data-wp="create"]');
  await page.click('.wp-drawer [data-form="save"] [type="submit"]');
  await page
    .locator(".wp-drawer")
    .getByText(/Project saved/)
    .waitFor();
  const snapshot = snapshotSchema.parse(saved.snapshot);
  const scene = sceneSchema.parse(saved.scene);
  assert.equal(snapshot.kind, "transou");
  assert.equal(snapshot.grid, undefined);
  assert.equal(snapshot.gradeStrokes.length, 1);
  assert.equal(snapshot.gradeStrokes[0].delta, 2);
  assert.equal(snapshot.field.controls["drainage.radiusBrush"], 75);
  assert.equal(scene.fieldEligible, false);
  assert.equal(scene.flags, undefined);
  assert.match(scene.terrainNote, /Proposed grade/);
  await page.goto(origin + "/#project=" + project.id);
  await page.click('.wp-confirm [data-wp="confirm"]');
  await page
    .locator(".wp-drawer")
    .getByText(/Project opened/)
    .waitFor();
  await page.click('.wp-drawer [data-wp="close"]');
  assert.equal(await fieldRadius.inputValue(), "75");
  assert.equal(await contours(page), proposed);
  await page.click("#atlas-landscape-tab");
  await page.waitForSelector("#ls-save:enabled");
  const elevation = page.locator(".ls-stats > div").filter({ hasText: "Elevation" }).locator("strong");
  const section = page.getByRole("slider", { name: "West–east section position" });
  const source = page.locator('[data-section="elevation"]');
  const original = source.locator('dt:text-is("Original height") + dd');
  await source.locator("summary").click();
  assert.equal(await original.innerText(), "919.46 ft");
  assert.equal(await elevation.innerText(), "923.5 ft");
  assert.match(await page.innerText("#ls-height"), /Proposed grade/);
  assert.equal(await section.getAttribute("aria-valuetext"), "2,001.24 ft east · Proposed grade · 923.45 ft");
  if (process.env.LANDFORM_OFFLINE_BROWSER === "1") {
    const dir = await mkdtemp(join(tmpdir(), "landform-grade-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "proposal.html");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.click("#ls-save"),
    ]);
    await download.saveAs(file);
    const offline = await tab();
    await offline.context().setOffline(true);
    await offline.goto(pathToFileURL(file).href);
    await offline.waitForSelector("#ls-save:enabled");
    assert.equal(await contours(offline), proposed);
    await offline.click("#atlas-edit-tab");
    await offline.click("[data-tool=grade]");
    await offline.click("[data-edit=undo-grade]");
    assert.equal(await contours(offline), baseline);
  }
  await page.click("#atlas-edit-tab");
  await tools.locator("[data-tool=grade]").click();
  await tools.locator("[data-edit=undo-grade]").click();
  assert.equal(await contours(page), baseline);
  assert.doesNotMatch(
    await page.textContent("#map-mode-label"),
    /Proposed grade/,
  );
  await page.click("#atlas-landscape-tab");
  assert.equal(await elevation.innerText(), "919.5 ft");
  assert.equal(await section.getAttribute("aria-valuetext"), "2,001.24 ft east · 919.46 ft");
  assert.equal(await original.count(), 0);
  assert.deepEqual(errors, []);
});
