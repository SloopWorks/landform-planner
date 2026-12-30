import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { decodeStudy } from "../../landscape/offline-codec.ts";
import { openImagery } from "../fixtures/imagery-browser.mjs";
import { colors } from "../fixtures/imagery-service.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
});
after(() => browser?.close());

const drawer = (page, key) => page.locator('.wp-drawer [data-wp="' + key + '"]').first().click();
const confirm = (page) => page.click(".wp-confirm [data-wp=confirm]");
const photo = '#map [data-layer="aerial"] image';
const marker = "#map [data-project-room] text";

async function privateStudy(t, { localNote, ...viewport } = {}) {
  // The fixture blocks service workers and all external traffic. Save the
  // actual synthetic overview, then reopen its JPEG through the project API.
  const { page } = await openImagery(t, browser, viewport);
  const project = { id: crypto.randomUUID(), name: "Private pasture", role: "owner", revision: 1, updatedAt: 1 };
  const path = "**/api/v1/projects/" + project.id;
  let snapshot, attachment, reads = 0;
  const fileId = crypto.randomUUID(), markId = crypto.randomUUID();
  await page.route("**/api/v1/projects", route => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { projects: snapshot ? [project] : [] } });
    snapshot = route.request().postDataJSON().snapshot;
    attachment = Buffer.from(snapshot.grid.aerial.split(",")[1], "base64");
    return route.fulfill({ json: { project } });
  });
  await page.route(path, route => {
    reads++;
    return route.fulfill({ json: { project, snapshot, notes: "Private note" } });
  });
  await page.route(path + "/media/" + fileId, route => route.fulfill({ body: attachment, contentType: "image/jpeg" }));
  await page.route(path + "/room", route => route.fulfill({ json: {
    participants: [], layers: [], revision: 1, role: "owner",
    annotations: [{
      id: markId, label: "Private gate", version: 1, color: "#084021", kind: "pin",
      author: "River", authorId: "river", points: [[snapshot.grid.width / 2, snapshot.grid.height / 2, 0]],
      media: [{ fileId, kind: "image", mime: "image/jpeg", bytes: attachment.length }],
    }],
  } }));
  await page.click("#project-workspace");
  await drawer(page, "create");
  await page.fill(".wp-drawer [name=name]", project.name);
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
  assert.ok(snapshot.grid.aerial.startsWith("data:image/jpeg;base64,"));
  await drawer(page, "close");
  await page.click("#atlas-property-menu > summary");
  await page.click("#farm-button");
  if (localNote) {
    await page.click("#atlas-landscape-tab");
    await page.click('[data-section="marks"] summary');
    await page.fill("#ls-note", localNote);
    await page.click('[data-do="note"]');
    await page.locator('[data-section="marks"]').getByText(localNote).waitFor();
    await page.click("#mobile-editor");
  }
  const open = async () => {
    await page.click("#project-workspace");
    await drawer(page, "open");
    await confirm(page);
    await page.locator(".wp-drawer").getByText(/Project opened/).waitFor();
    await drawer(page, "close");
    await page.locator(marker).filter({ hasText: "Private gate" }).waitFor({ state: "attached" });
    assert.ok((await page.getAttribute(photo, "href")) === snapshot.grid.aerial);
  };
  await open();
  await page.evaluate(() => {
    window.privateView = () => ({
      study: document.querySelector("#site-title").textContent === "Clover field",
      jpeg: !!document.querySelector('#map image[href^="data:image/jpeg"], #sheet-map image[href^="data:image/jpeg"]'),
      mark: !!document.querySelector("#map [data-project-room], #edit-tools .ed-mark"),
      workspace: !!document.querySelector(".wp-drawer[open], .wp-confirm[open], .wp-bar:not([hidden])"),
      viewer: !!document.querySelector(".ed-viewer, .ed-attachment img, .site-model[open]"),
      labels: /Private gate|Private pasture|Private note|Clover field/.test(document.body.textContent),
    });
  });
  return { page, path, open, jpeg: snapshot.grid.aerial, reads: () => reads };
}

const cleared = { study: false, jpeg: false, mark: false, workspace: false, viewer: false, labels: false };

async function pendingAtlas(t, page, id, status) {
  const reply = Promise.withResolvers();
  t.after(() => reply.resolve());
  const lookup = id === "hls" ? /\/api\/atlas\/crops\/scenes\// : /\/api\/atlas\/crops\/radar/;
  await page.route(lookup, async route => {
    await reply.promise;
    return route.fulfill({ status });
  });
  await page.click("#open-atlas");
  const panel = page.locator("#landscape-tools .pa");
  const control = key => panel.locator('[data-atlas="' + key + '"]').first();
  await control(id === "hls" ? "lens:field" : "lens:water").click();
  await control("id").selectOption(id);
  const details = panel.locator('[data-section="pa-credit-' + id + '"]');
  if ((await details.count()) && !(await details.evaluate(el => el.open))) await details.locator("summary").click();
  const request = page.waitForRequest(lookup);
  await control("load:" + id).click();
  await request;
  return async () => {
    const response = page.waitForResponse(lookup);
    reply.resolve();
    assert.equal((await response).status(), status);
  };
}

async function interruptReload(page, release) {
  await page.evaluate(() => {
    addEventListener("beforeunload", () => { window.outgoing = window.privateView(); }, { once: true });
  });
  await page.route(page.url(), route => route.request().isNavigationRequest() ? route.abort("aborted") : route.fallback());
  const reload = page.waitForEvent("requestfailed", { predicate: request => request.isNavigationRequest() });
  await Promise.all([release(), reload]);
  assert.deepEqual(await page.evaluate(() => window.outgoing), cleared);
  assert.deepEqual(await page.evaluate(() => window.privateView()), cleared);
}

test("private JPEG, mark and project dialogs clear before a cancelled HLS expiry reload", async t => {
  const { page } = await privateStudy(t);
  await page.click("#print-button");
  await page.click("#back-from-print");
  const release = await pendingAtlas(t, page, "hls", 401);
  await page.click("#project-workspace");
  await drawer(page, "edit");
  await page.fill(".wp-drawer [name=notes]", "Private note changed");
  await drawer(page, "close");
  await page.locator(".wp-confirm[open]").waitFor();
  await interruptReload(page, release);
  await page.click("#print-button");
  assert.doesNotMatch(await page.textContent("#print-preview"), /Clover field|Private gate/);
});

test("OPERA expiry stops an unfinished private export and erases the 3D frame", async t => {
  const { page } = await privateStudy(t);
  const finish = Promise.withResolvers();
  t.after(() => finish.resolve());
  await page.route("**/app.js", async route => {
    await finish.promise;
    return route.fallback();
  });
  const downloads = [];
  page.on("download", file => downloads.push(file.suggestedFilename()));
  await page.click("#open-landscape");
  const save = await page.waitForSelector("#ls-save:enabled");
  await Promise.all([page.waitForRequest("**/app.js"), save.click()]);
  await page.click("#mobile-editor");
  const release = await pendingAtlas(t, page, "opera", 401);
  await page.click("#mobile-editor");
  await page.click("#view-terrain");
  await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  const originalVisible = () => page.evaluate(async color => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const canvas = document.querySelector("#terrain-3d");
    const gl = canvas.getContext("webgl");
    const pixels = new Uint8Array(32 * 32 * 4);
    gl.readPixels(canvas.width / 2 - 16, canvas.height / 2 - 16, 32, 32, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let matches = 0;
    for (let i = 0; i < pixels.length; i += 4)
      if (color.every((v, j) => Math.abs(v - pixels[i + j]) < 15)) matches++;
    return matches > 512;
  }, colors[100]);
  assert.ok(await originalVisible(), "The reopened JPEG is draped on the terrain");
  try {
    await interruptReload(page, release);
  } finally {
    finish.resolve();
  }
  await page.waitForFunction(button => !button.disabled, save);
  assert.equal(await originalVisible(), false);
  assert.deepEqual(downloads, []);
});

test("history drops the private image and expanded mark before a delayed, failed account check", async t => {
  const localNote = "Local orchard observation";
  const { page, open, jpeg, reads } = await privateStudy(t, { width: 375, height: 812, localNote });
  await page.click("#atlas-edit-tab");
  await page.locator("#edit-tools .ed-mark").click();
  await page.waitForFunction(() => document.querySelector(".ed-attachment img")?.naturalWidth > 0);
  await page.click("#edit-tools [data-edit=expand]");
  await page.locator(".ed-viewer[open] img").waitFor();
  const reply = Promise.withResolvers();
  t.after(() => reply.resolve());
  await page.route("**/api/v1/me", async route => {
    await reply.promise;
    return route.fulfill({ status: 503, json: {} });
  }, { times: 1 });
  const checking = page.waitForRequest("**/api/v1/me");
  const failed = page.waitForResponse("**/api/v1/me");
  const hidden = await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    const view = window.privateView();
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    return view;
  });
  await checking;
  try {
    assert.deepEqual(hidden, cleared);
    assert.deepEqual(await page.evaluate(() => window.privateView()), cleared);
    await page.click("#mobile-editor");
    await page.click("#open-landscape");
    const [download] = await Promise.all([page.waitForEvent("download"), page.click("#ls-save:enabled")]);
    const html = await readFile(await download.path(), "utf8");
    const payload = /<script[^>]*\bid="landform-study-snapshot"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    const { site, edits } = decodeStudy(payload[1]);
    assert.notEqual(site.name, "Clover field");
    assert.ok(!site.privateProject && site.dataset?.aerial !== jpeg);
    assert.equal(edits.marks.length, 0, "The fallback must not open a previous profile's local observations");
  } finally {
    reply.resolve();
  }
  assert.equal((await failed).status(), 503);
  assert.deepEqual(await page.evaluate(() => window.privateView()), cleared);
  assert.equal(reads(), 1);
  await open();
  assert.equal(reads(), 2, "The user must explicitly reopen with fresh project access");
  await page.click("#atlas-property-menu > summary");
  await page.click("#farm-button");
  await page.click("#atlas-landscape-tab");
  assert.ok((await page.textContent('[data-section="marks"]')).includes(localNote));
});

test("a late authorized project read cannot reattach private data after history navigation", async t => {
  const { page, path } = await privateStudy(t);
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  await page.route(path, async route => {
    await release.promise;
    return route.fallback();
  });
  const request = page.waitForRequest(path);
  await page.evaluate(id => { location.hash = "#project=" + id; }, path.split("/").at(-1));
  await confirm(page);
  const pending = await request;
  const checked = page.waitForResponse("**/api/v1/me");
  await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await checked;
  release.resolve();
  await pending.response();
  await page.locator(".wp-drawer:not([aria-busy])").waitFor({ state: "attached" });
  assert.deepEqual(await page.evaluate(() => window.privateView()), cleared);
});

test("an Atlas refusal or retirement leaves the authorized private study and marks open", async t => {
  const { page } = await privateStudy(t);
  for (const [source, status] of [["hls", 403], ["opera", 410]]) {
    const release = await pendingAtlas(t, page, source, status);
    await release();
    await page.locator("#landscape-tools .pa [role=alert]").filter({
      hasText: status === 403 ? /declined access/i : /no longer available/i,
    }).waitFor();
    assert.equal(await page.textContent("#site-title"), "Clover field");
    assert.equal(await page.textContent(marker), "Private gate");
    assert.ok((await page.getAttribute(photo, "href")).startsWith("data:image/jpeg"));
    await page.click("#mobile-editor");
  }
});

test("a cached account check preserves an independent local mark draft and packaged original", async t => {
  const { page } = await openImagery(t, browser);
  await page.click("#atlas-property-menu > summary");
  await page.click("#farm-button");
  await page.click("#atlas-edit-tab");
  await page.click("#edit-tools [data-tool=pin]");
  await page.locator("#map").press("Enter");
  const title = page.locator("#edit-tools [name=label]");
  await title.fill("Unshared local drawing");
  await page.route("**/api/v1/me", route => route.fulfill({ status: 503 }));
  const checked = page.waitForResponse("**/api/v1/me");
  await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await checked;
  assert.equal(await title.inputValue(), "Unshared local drawing");
  assert.match(await page.getAttribute(photo, "href"), /transou-aerial/);
});

// Two saved projects and the local example share one packaged survey.
async function packagedStudy(t) {
  const { page } = await openImagery(t, browser);
  await page.click("#atlas-property-menu > summary");
  await page.click("#farm-button");
  const first = { id: crypto.randomUUID(), name: "East field", role: "owner", revision: 1, updatedAt: 1 };
  const second = { ...first, id: crypto.randomUUID(), name: "West field" };
  let snapshot, deleted = false;
  const mark = {
    id: crypto.randomUUID(), label: "Private orchard", kind: "pin", version: 1,
    author: "River", authorId: "river", color: "#084021", points: [[2000, 1200, 0]],
  };
  await page.route("**/api/v1/projects", route => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { projects: snapshot && !deleted ? [first, second] : [] } });
    const project = snapshot ? second : first;
    snapshot = route.request().postDataJSON().snapshot;
    return route.fulfill({ json: { project } });
  });
  await page.route("**/api/v1/projects/" + first.id, route => {
    if (route.request().method() === "DELETE") {
      deleted = true;
      return route.fulfill({ json: {} });
    }
    assert.equal(route.request().method(), "PUT");
    first.revision++;
    return route.fulfill({ json: { project: first } });
  });
  await page.route("**/api/v1/projects/" + second.id, route =>
    route.fulfill({ json: { project: second, snapshot, notes: "" } }));
  await page.route("**/api/v1/projects/*/room", route => route.fulfill({ json: {
    participants: [], layers: [], revision: route.request().url().includes(first.id) ? first.revision : 1,
    role: "owner", annotations: route.request().url().includes(first.id) ? [mark] : [],
  } }));
  const save = async () => {
    await page.click("#project-workspace");
    await drawer(page, "create");
    await page.fill(".wp-drawer [name=name]", deleted ? second.name : first.name);
    await page.click(".wp-drawer [data-form=save] [type=submit]");
    await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
    await drawer(page, "close");
    assert.equal(snapshot.kind, "transou");
    if (!deleted) await page.locator(marker).filter({ hasText: mark.label }).waitFor({ state: "attached" });
    else assert.equal(await page.locator(marker).count(), 0);
  };
  const open = async () => {
    await page.click("#project-workspace");
    await page.click('.wp-drawer [data-wp=open][data-id="' + second.id + '"]');
    await confirm(page);
    await page.locator(".wp-drawer").getByText(/Project opened/).waitFor();
    await drawer(page, "close");
    assert.match(await page.getAttribute(photo, "href"), /transou-aerial/);
    assert.equal(await page.locator(marker).count(), 0);
  };
  return { page, save, open };
}

// Exercise a real replay and a PNG whose encoder completes after the switch.
async function recordView(page) {
  await page.click("#view-terrain");
  await page.locator('#terrain-3d[data-aerial-status="ready"]:not([data-preview-only])').waitFor();
  await page.click(".ft-camera summary");
  await page.evaluate(() => {
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function (...args) {
      this.addEventListener("dataavailable", event => {
        if (event.data.size) window.hasFrames = true;
      });
      return start.apply(this, args);
    };
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      HTMLCanvasElement.prototype.toBlob = encode;
      encode.call(this, blob => { window.finishImage = () => callback(blob); }, ...args);
    };
  });
  await page.click("#ft-snapshot");
  await page.click("#ft-record");
  await page.waitForFunction(() => window.finishImage && window.hasFrames);
  await page.click("#ft-record");
  await page.click("#ft-replay");
  await page.waitForFunction(() => document.querySelector(".ft-playback[open] video")?.readyState >= 2);
  const url = await page.getAttribute(".ft-playback video", "src");
  assert.match(url, /^blob:/);
  assert.equal(await page.getAttribute(".ft-playback a", "href"), url);
  const inspect = () => page.evaluate(async url => ({
    replay: !document.querySelector("#ft-replay").hidden,
    player: document.querySelector(".ft-playback").open,
    source: !!document.querySelector(".ft-playback video[src]"),
    link: !!document.querySelector(".ft-playback a[href]"),
    readable: await fetch(url).then(() => true, () => false),
  }), url);
  assert.ok((await inspect()).readable);
  const finish = () => page.evaluate(() => {
    const create = URL.createObjectURL;
    const types = [];
    URL.createObjectURL = blob => { types.push(blob.type); return create(blob); };
    window.finishImage();
    URL.createObjectURL = create;
    return types;
  });
  return { inspect, finish };
}

async function recordedProject(t) {
  const { page, save, open } = await packagedStudy(t);
  await save();
  return { page, open, ...await recordView(page) };
}

const noRecording = { replay: false, player: false, source: false, link: false, readable: false };

async function checkHistory(t, page, check) {
  const reply = Promise.withResolvers();
  t.after(() => reply.resolve());
  await page.route("**/api/v1/me", async route => {
    await reply.promise;
    return route.fulfill({ status: 503, json: {} });
  });
  const checking = page.waitForRequest("**/api/v1/me");
  const failed = page.waitForResponse("**/api/v1/me");
  await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await checking;
  try {
    await check();
  } finally {
    reply.resolve();
  }
  assert.equal((await failed).status(), 503);
  await check();
}

test("history removes private 3D captures before the same packaged survey reappears", async t => {
  const { page, inspect, finish } = await recordedProject(t);
  await checkHistory(t, page, async () => {
    assert.deepEqual(await inspect(), noRecording);
    assert.match(await page.getAttribute(photo, "href"), /transou-aerial/);
    assert.equal(await page.locator(marker).count(), 0);
  });
  assert.deepEqual(await finish(), []);
});

test("opening a project on the same survey retires the hidden marked 3D frame", async t => {
  const { page, save, open } = await packagedStudy(t);
  await save();
  await page.click("#view-terrain");
  const canvas = page.locator("#terrain-3d");
  await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  const frame = () => canvas.evaluate(c => {
    const gl = c.getContext("webgl");
    const pixels = new Uint8Array(c.width * c.height * 4);
    gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return { drawn: pixels.some(Boolean), diagnostics: Object.keys(c.dataset).some(key => key.startsWith("lod")) };
  });
  assert.deepEqual(await frame(), { drawn: true, diagnostics: true });
  await page.click("#view-map");
  await open();
  assert.deepEqual(await frame(), { drawn: false, diagnostics: false });
  await canvas.evaluate(c => {
    window.loss = c.getContext("webgl").getExtension("WEBGL_lose_context");
    loss.loseContext();
  });
  await page.waitForFunction(() => document.querySelector("#terrain-3d").hasAttribute("aria-busy"));
  await page.evaluate(() => loss.restoreContext());
  await page.waitForFunction(() => !document.querySelector("#terrain-3d").hasAttribute("aria-busy"));
  assert.deepEqual(await frame(), { drawn: false, diagnostics: false });
  await page.click("#view-terrain");
  await page.locator('#terrain-3d[data-aerial-status="ready"]').waitFor();
  assert.deepEqual(await frame(), { drawn: true, diagnostics: true });
});

test("a second private project on the same survey cannot inherit the first recording or a late PNG", async t => {
  const { page, open, inspect, finish } = await recordedProject(t);
  await page.click(".ft-playback button");
  await open();
  assert.deepEqual(await inspect(), noRecording);
  assert.deepEqual(await finish(), []);
});

const sheet = page => page.evaluate(() => ({
  viewBox: document.querySelector("#sheet-map").hasAttribute("viewBox"),
  children: [...document.querySelectorAll("#print-preview [id^=sheet-]")].filter(el => el.childNodes.length).map(el => el.id),
}));
const emptySheet = { viewBox: false, children: [] };

for (const [kind, action] of [
  ["open", "opening a saved project from the example"],
  ["save", "saving a first project from the example"],
  ["replace", "saving a new project after deleting the previous one"],
]) {
  test(action + " drops the prior recording, delayed PNG and closed sheet", async t => {
    const { page, save, open } = await packagedStudy(t);
    if (kind === "open") {
      await save();
      for (const button of ["#sample-button", "#farm-button"]) {
        await page.click("#atlas-property-menu > summary");
        await page.click(button);
      }
    } else if (kind === "replace") {
      await save();
      await page.click("#project-workspace");
      await drawer(page, "edit");
      await drawer(page, "delete");
      await confirm(page);
      await page.locator(".wp-drawer").getByText(/Saved project deleted/).waitFor();
      await drawer(page, "close");
    }
    await page.click("#print-button");
    assert.match(await page.getAttribute('#sheet-map [data-layer="aerial"] image', "href"), /transou-aerial/);
    await page.click("#back-from-print");
    const { inspect, finish } = await recordView(page);
    await page.click(".ft-playback button");
    assert.ok((await sheet(page)).viewBox);
    await (kind === "open" ? open() : save());
    assert.deepEqual({ replay: await inspect(), downloads: await finish(), sheet: await sheet(page) },
      { replay: noRecording, downloads: [], sheet: emptySheet });
  });
}

test("same-survey project replacement removes the previous Atlas date and probe reading", async t => {
  const { page, save, open } = await packagedStudy(t);
  await save();
  await page.click("#open-atlas");
  await page.click('[data-atlas="lens:field"]');
  await page.selectOption('[data-atlas="id"]', "hls");
  const caption = page.locator("#atlas-caption");
  assert.match(await caption.innerText(), /\d{4}-\d\d-\d\d.*NDVI/s);
  await page.click("#atlas-info-tab");
  await open();
  assert.equal(await caption.textContent(), "");

  // An already painted map coordinate and a hover queued for the next
  // frame must both leave with this project during a history transition.
  const probe = await page.locator("#map").evaluate(async map => {
    const badge = document.getElementById("atlas-probe");
    const { x, y, width, height } = map.getBoundingClientRect();
    const hover = () => map.dispatchEvent(new PointerEvent("pointermove", {
      pointerType: "mouse", clientX: x + width / 2, clientY: y + height / 2,
    }));
    hover();
    await new Promise(requestAnimationFrame);
    const shown = !badge.hidden && /°.*Ground/.test(badge.textContent);
    hover();
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    const cleared = () => badge.hidden && !badge.textContent;
    const immediate = cleared();
    await new Promise(requestAnimationFrame);
    return { shown, immediate, nextFrame: cleared() };
  });
  assert.deepEqual(probe, { shown: true, immediate: true, nextFrame: true });
});

test("same-survey project replacement discards visible and still decoding reference maps", async t => {
  const { page, save, open } = await packagedStudy(t);
  await save();
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    canvas.getContext("2d").fillRect(0, 0, 32, 32);
    return canvas.toDataURL().split(",")[1];
  });
  const requests = [];
  await page.route("**/api/reference/**", route => {
    requests.push(new URL(route.request().url()).pathname);
    return route.fulfill({ contentType: "image/png", body: Buffer.from(png, "base64") });
  });
  await page.click("#layers-button");
  await page.click(".ft-open");
  await page.check('.ft-reference input[data-reference="satellite"]');
  await page.locator("#map image[data-field-surface]").waitFor({ state: "attached" });
  assert.match(await page.textContent(".ft-map-key"), /ESA WorldCover/);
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
  await page.check('.ft-reference input[data-reference="roads"]');
  await page.waitForFunction(() => !!window.releaseDecode);
  await page.click(".ft-done");
  await page.click(".atlas-legend > summary");
  await page.locator('#map-legend [data-key="field-references"]').waitFor();
  await page.click(".atlas-legend > summary");
  await open();
  const inspect = () => page.evaluate(() => ({
    selected: document.querySelectorAll(".ft-reference input:checked").length,
    overlay: !!document.querySelector("#map image[data-field-surface]"),
    credit: !!document.querySelector(".ft-map-key").textContent ||
      !!document.querySelector('#map-legend [data-key="field-references"]'),
  }));
  const before = await inspect();
  const width = await page.evaluate(async () => {
    window.releaseDecode();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return window.lateImage.width;
  });
  const empty = { selected: 0, overlay: false, credit: false };
  assert.deepEqual({ before, after: await inspect(), width }, { before: empty, after: empty, width: 0 });
  assert.deepEqual(requests, ["/api/reference/satellite", "/api/reference/roads"]);
});

test("updating notes keeps a recording but saving a different property discards it", async t => {
  const { page, inspect, finish } = await recordedProject(t);
  await page.click(".ft-playback button");
  await page.click("#project-workspace");
  await drawer(page, "edit");
  await page.fill(".wp-drawer [name=notes]", "Review the orchard");
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project updated/).waitFor();
  assert.ok((await inspect()).readable);
  await drawer(page, "create");
  await page.fill(".wp-drawer [name=name]", "West field");
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
  assert.deepEqual(await inspect(), noRecording);
  assert.deepEqual(await finish(), []);
});

test("a closed private print sheet leaves no photograph, text or geometry after switching properties", async t => {
  const { page, jpeg } = await privateStudy(t);
  await page.click("#print-button");
  assert.equal(await page.getAttribute('#sheet-map [data-layer="aerial"] image', "href"), jpeg);
  assert.match(await page.textContent("#sheet-title"), /Clover field/);
  await page.click("#back-from-print");
  await page.click("#atlas-property-menu > summary");
  await page.click("#farm-button");
  const check = async () => {
    assert.deepEqual(await sheet(page), emptySheet);
  };
  await check();
  await checkHistory(t, page, check);
});

test("losing one property clears its imagery and rechecks the account before allowing new lookups", async t => {
  const { page, path, reads } = await privateStudy(t, { sideMeters:180 });
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  await page.route("**/api/v1/me", async route => {
    await release.promise;
    await route.fallback();
  });
  await page.route(path + "/room", route => route.fulfill({ status: 404, json: { message: "Access changed" } }));
  const explorer = page.locator("#explorer-button");
  assert.ok(await explorer.isEnabled());
  const checking = page.waitForRequest("**/api/v1/me");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await checking;
  assert.ok(await explorer.isDisabled());
  const withdrawn = async () => {
    const { study, jpeg, mark, viewer, labels } = await page.evaluate(() => window.privateView());
    assert.deepEqual([study, jpeg, mark, viewer, labels], [false, false, false, false, false]);
    assert.equal(reads(), 1);
  };
  await withdrawn();
  release.resolve();
  await page.locator("#explorer-button:enabled").waitFor({ state: "attached" });
  await withdrawn();
});
