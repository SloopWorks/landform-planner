import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { openImagery } from "../fixtures/imagery-browser.mjs";
import { colors } from "../fixtures/imagery-service.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
});
after(() => browser?.close());

async function openCamera(t, detailStatus) {
  const { page } = await openImagery(t, browser, {
    intercept: async url => {
      if (url.pathname === "/api/us/imagery" && url.searchParams.has("sourceIds")) {
        return new Response(null, { status: await detailStatus });
      }
    },
  });
  await page.click("#atlas-info-tab");
  await page.click("#imagery-original");
  await page.click("#view-terrain");
  await page.locator('#terrain-3d[data-aerial-status="ready"]:not([data-preview-only])').waitFor();
  await page.click(".ft-camera summary");
  await page.evaluate(() => {
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function (...args) {
      window.currentRecorder = this;
      this.addEventListener("dataavailable", event => {
        if (event.data.size) this.hasFrames = true;
      });
      return start.apply(this, args);
    };
  });
  return page;
}

async function record(page) {
  await page.click("#ft-record");
  await page.waitForFunction(() => window.currentRecorder?.hasFrames);
  await page.click("#ft-record");
}

async function requestDetail(page) {
  const request = page.waitForRequest(/\/api\/us\/imagery\?.*sourceIds=/);
  await page.locator("#zoom-in").evaluate(button => {
    for (let i = 0; i < 8; i++) button.click();
  });
  await request;
}

async function replay(page) {
  await page.click("#ft-replay");
  await page.locator(".ft-playback[open] video").waitFor();
  const url = await page.getAttribute(".ft-playback video", "src");
  assert.match(url, /^blob:/);
  assert.equal(await page.getAttribute(".ft-playback a", "href"), url);
  await page.waitForFunction(() => document.querySelector(".ft-playback video").readyState >= 2);
  return url;
}

test("a 503 for 3D detail keeps the authorized original recording playable", async t => {
  const page = await openCamera(t, 503);
  await record(page);
  await requestDetail(page);
  await page.locator('#terrain-3d[data-lod-status="fallback"]').waitFor();
  await replay(page);
});

test("a later 403 for the current 3D study removes the unsaved video, player and download", async t => {
  const detail = Promise.withResolvers();
  const page = await openCamera(t, detail.promise);
  let url;
  try {
    await record(page);
    await requestDetail(page);
    url = await replay(page);
  } finally {
    detail.resolve(403);
  }
  await page.waitForFunction(() => document.querySelector("#satellite-review").hidden);
  assert.equal(await page.textContent("#site-title"), "Clover field");
  assert.deepEqual(await page.evaluate(async previous => {
    const dialog = document.querySelector(".ft-playback");
    const video = dialog.querySelector("video");
    return {
      replayHidden: document.querySelector("#ft-replay").hidden,
      open: dialog.open,
      paused: video.paused,
      source: video.hasAttribute("src"),
      save: dialog.querySelector("a").hasAttribute("href"),
      readable: await fetch(previous).then(() => true, () => false),
    };
  }, url), { replayHidden: true, open: false, paused: true, source: false, save: false, readable: false });
  assert.doesNotMatch(await page.textContent(".ft-camera-status"), /ready to play/);
});

test("retirement stops a paused recorder and rejects late video and image callbacks after a new capture", async t => {
  const page = await openCamera(t, 410);
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      HTMLCanvasElement.prototype.toBlob = encode;
      encode.call(this, blob => { window.finishImage = () => callback(blob); }, ...args);
    };
  });
  await page.click("#ft-snapshot");
  await page.click("#ft-record");
  await page.waitForFunction(() => window.finishImage && window.currentRecorder?.hasFrames);
  await page.click("#ft-record-pause");
  await page.evaluate(() => {
    const old = window.currentRecorder;
    old.addEventListener("stop", event => {
      event.stopImmediatePropagation();
      window.finishVideo = () => old.dispatchEvent(new Event("stop"));
    }, { capture: true, once: true });
  });
  await requestDetail(page);
  await page.waitForFunction(() => document.querySelector("#satellite-review").hidden);
  assert.equal(await page.evaluate(() => window.currentRecorder.state), "inactive");
  await page.waitForFunction(() => !!window.finishVideo);
  assert.equal(await page.evaluate(() => window.currentRecorder.stream.getTracks()[0].readyState), "ended");
  assert.equal(await page.textContent("#ft-record"), "Record video");
  await page.click("#ft-record");
  await page.waitForFunction(() => window.currentRecorder?.state === "recording");
  const lateUrls = await page.evaluate(() => {
    const create = URL.createObjectURL;
    const types = [];
    URL.createObjectURL = blob => { types.push(blob.type); return create(blob); };
    window.finishImage();
    window.finishVideo();
    URL.createObjectURL = create;
    return types;
  });
  assert.deepEqual(lateUrls, []);
  assert.ok(await page.locator("#ft-replay").evaluate(button => button.hidden));
  assert.equal(await page.textContent("#ft-record"), "Finish video");
  await page.waitForFunction(() => window.currentRecorder.hasFrames);
  await page.click("#ft-record");
  await replay(page);
});

for (const reason of ["expiry", "account switch"]) {
  test(reason + " removes closed 3D playback and its download before reload", async t => {
    const page = await openCamera(t, 401);
    await record(page);
    await replay(page);
    await page.click(".ft-playback button");
    await page.route(page.url(), route => route.fulfill({ contentType: "text/html", body: "<p>Reloaded</p>" }));
    await page.evaluate(() => {
      addEventListener("beforeunload", () => {
        const stale = document.querySelectorAll("#ft-replay:not([hidden]), .ft-playback video[src], .ft-playback a[href]");
        sessionStorage.setItem("stale-captures", String(stale.length));
      });
    });
    if (reason === "expiry") await requestDetail(page);
    else {
      await page.route("**/api/v1/me", route => route.fulfill({
        json: { access: "full", user: { id: "brook", name: "Brook", handle: "brook", units: "imperial" } },
      }));
      await page.evaluate(() => {
        // A cached page can return with its live provider task already disposed.
        dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      });
    }
    await page.getByText("Reloaded", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem("stale-captures")), "0");
  });
}

test("a pending or failed account check cannot expose the prior live photo or recording", async t => {
  const page = await openCamera(t, 503);
  await record(page);
  const video = await replay(page);
  const photo = await page.getAttribute('#map [data-layer="aerial"] image', "href");
  assert.match(photo, /^blob:/);
  const release = Promise.withResolvers();
  await page.route("**/api/v1/me", async route => {
    await release.promise;
    return route.fulfill({ status: 503, json: {} });
  });
  const checking = page.waitForRequest("**/api/v1/me");
  const failed = page.waitForResponse("**/api/v1/me");
  const inspect = () => page.evaluate(async ([photo, video, rgb]) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const read = url => fetch(url).then(() => true, () => false);
    const canvas = document.querySelector("#terrain-3d");
    const gl = canvas.getContext("webgl");
    const pixels = new Uint8Array(32 * 32 * 4);
    gl.readPixels(canvas.width / 2 - 16, canvas.height / 2 - 16, 32, 32, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let original = 0;
    for (let i = 0; i < pixels.length; i += 4)
      if (rgb.every((v, j) => Math.abs(v - pixels[i + j]) < 15)) original++;
    return {
      overview: !!document.querySelector('#map [data-layer="aerial"] image'),
      photograph: await read(photo),
      recording: await read(video),
      replay: !!document.querySelector("#ft-replay:not([hidden]), .ft-playback[open], .ft-playback video[src], .ft-playback a[href]"),
      credit: !document.querySelector("#map-credit").hidden,
      terrainPhoto: original > 512,
    };
  }, [photo, video, colors[100]]);
  assert.ok((await inspect()).terrainPhoto, "The original fills the camera before navigation");
  let pending;
  try {
    await page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await checking;
    pending = await inspect();
  } finally {
    release.resolve();
  }
  assert.equal((await failed).status(), 503);
  const unavailable = await inspect();
  const cleared = {
    overview: false, photograph: false, recording: false, replay: false, credit: false, terrainPhoto: false,
  };
  assert.deepEqual({ pending, unavailable }, { pending: cleared, unavailable: cleared });
  await page.click("#print-button");
  assert.equal(await page.locator('#sheet-map [data-layer="aerial"] image').count(), 0);
  assert.doesNotMatch(await page.textContent("#sheet-quality"), /National Agriculture Imagery Program/);
});

test("a completed 3D cutaway releases the camera only after returning to the original image", async t => {
  const {page} = await openImagery(t,browser);
  await page.click("#atlas-landscape-tab");
  await page.click('[data-do="mode:subsurface"]');
  await page.click("#view-terrain");
  const slice = '#terrain-3d[data-subsurface="surface"][data-aerial-status="ready"]';
  await page.locator(slice + "[data-preview-only]").waitFor();
  // Keep the slice active while changing the image in the study.
  await page.locator("#imagery-original").evaluate(button => button.click());
  await page.locator(slice + ":not([data-preview-only])").waitFor();
});
