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

// Two saved projects can use the same packaged terrain and still have
// different access, marks and notes. Exercise a real replay and a PNG
// whose encoder completes only after leaving the private project.
async function recordedProject(t) {
  const { page } = await openImagery(t, browser);
  await page.click("#atlas-property-menu > summary");
  await page.click("#farm-button");
  const first = { id: crypto.randomUUID(), name: "East field", role: "owner", revision: 1, updatedAt: 1 };
  const second = { ...first, id: crypto.randomUUID(), name: "West field" };
  let snapshot;
  const mark = {
    id: crypto.randomUUID(), label: "Private orchard", kind: "pin", version: 1,
    author: "River", authorId: "river", color: "#084021", points: [[2000, 1200, 0]],
  };
  await page.route("**/api/v1/projects", route => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { projects: snapshot ? [first, second] : [] } });
    const project = snapshot ? second : first;
    snapshot = route.request().postDataJSON().snapshot;
    return route.fulfill({ json: { project } });
  });
  await page.route("**/api/v1/projects/" + first.id, route => {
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
  await page.click("#project-workspace");
  await drawer(page, "create");
  await page.fill(".wp-drawer [name=name]", first.name);
  await page.click(".wp-drawer [data-form=save] [type=submit]");
  await page.locator(".wp-drawer").getByText(/Project saved/).waitFor();
  await drawer(page, "close");
  assert.equal(snapshot.kind, "transou");
  await page.locator(marker).filter({ hasText: mark.label }).waitFor({ state: "attached" });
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
  return { page, inspect, finish };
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

test("a second private project on the same survey cannot inherit the first recording or a late PNG", async t => {
  const { page, inspect, finish } = await recordedProject(t);
  await page.click(".ft-playback button");
  await page.click("#project-workspace");
  await drawer(page, "open");
  await confirm(page);
  await page.locator(".wp-drawer").getByText(/Project opened/).waitFor();
  await drawer(page, "close");
  assert.match(await page.getAttribute(photo, "href"), /transou-aerial/);
  assert.equal(await page.locator(marker).count(), 0);
  assert.deepEqual(await inspect(), noRecording);
  assert.deepEqual(await finish(), []);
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
    assert.equal(await page.locator("#sheet-map image").count(), 0);
    assert.equal(await page.getAttribute("#sheet-map", "viewBox"), null);
    assert.deepEqual(await page.evaluate(() =>
      [...document.querySelectorAll("#print-preview [id^=sheet-]")].filter(el => el.childNodes.length).map(el => el.id)
    ), []);
  };
  await check();
  await checkHistory(t, page, check);
});
