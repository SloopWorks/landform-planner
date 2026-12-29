import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import test from "node:test";
import { checkGuide, guideJob } from "../landscape/capture-guide-contract.ts";
import { askCaptureGuide, captureGuide, guideSummary } from "../landscape/capture-guide.ts";
import { desktopOrigin, productionOrigin } from "../landscape/vision-contract.ts";
import { createDesk } from "../desktop/server.ts";
import { runGuide } from "../desktop/runner.ts";
import { consentPage } from "../desktop/consent.ts";

// Synthetic view metadata with deliberately private fields. Only the scalars
// in 'summary' may reach the companion after a user opens it.
const view = {
  count: 1300,
  span: 15,
  checks: 2,
  maximum: [0.0521, 0.0118],
  total: 16,
  views: 15,
  stations: [{ eye: [1, 2, 3] }, { eye: [2, 3, 4] }],
  dense: 0,
  demo: false,
  name: "private-study",
  bytes: "private-geometry",
  image: "private-photo",
};
const summary = {
  points: 1300,
  prepared: 16,
  registered: 15,
  stops: 2,
  detail: "sparse",
  checks: 2,
  horizontalMm: 52,
  verticalMm: 12,
};
const job = { version: 1, focus: "headset", summary };
const plan = { lessons: ["table", "stops", "headset"] };
const full = { offline: false, demo: false };

test("local guidance responds to missing views and camera availability without an account", async () => {
  assert.equal(guideSummary(), null);
  assert.deepEqual(guideSummary(view), summary);
  assert.equal(guideSummary({ ...view, dense: 2000 }).detail, "stereo");
  assert.deepEqual(
    captureGuide().map((s) => s.id),
    ["checks", "prepare", "prepare"],
  );
  assert.deepEqual(
    captureGuide(view).map((s) => s.id),
    ["checks", "coverage", "cameras"],
  );
  const single = { ...view, stations: [view.stations[0]], views: 16, dense: 400 };
  assert.deepEqual(
    captureGuide(single).map((s) => s.id),
    ["checks", "tabletop", "review"],
  );
  const signal = new AbortController().signal;
  for (const condition of [{ demo: true }, { offline: true }]) {
    await assert.rejects(askCaptureGuide(view, { ...full, ...condition }, signal), /local guide/);
  }
  await assert.rejects(askCaptureGuide({ ...view, demo: true }, full, signal), /local guide/);
  await assert.rejects(askCaptureGuide(view, full, AbortSignal.abort()), { name: "AbortError" });
});

test("guide contracts admit only bounded counts and available lesson identifiers", () => {
  assert.deepEqual(guideJob.parse({ ...job, summary: null }), { ...job, summary: null });
  assert.ok(guideJob.safeParse({ ...job, summary: { ...summary, prepared: 192, registered: 191 } }).success);
  for (const patch of [
    { image: "photo" },
    { focus: "hidden instructions" },
    { site: 7 },
    { summary: view },
    ...[
      { bytes: [] },
      { points: 240001 },
      { registered: 17 },
      { horizontalMm: 301 },
      { verticalMm: -1 },
      { detail: "inferred" },
      { checks: 1 },
      { stops: 16 },
      { stops: 0 },
      { latitude: 30 },
    ].map((change) => ({ summary: { ...summary, ...change } })),
  ])
    assert.equal(guideJob.safeParse({ ...job, ...patch }).success, false);
  assert.deepEqual(checkGuide(plan, summary), plan);
  assert.throws(() => checkGuide(plan, null));
  assert.throws(() => checkGuide(plan, { ...summary, stops: 1 }));
  for (const reply of [
    { ...plan, script: "anything" },
    { lessons: ["table", "stops", "shell"] },
    { lessons: ["table", "table", "stops"] },
    { lessons: ["table"] },
  ])
    assert.throws(() => checkGuide(reply, summary));
});

test("guide requests use text only and reject arbitrary or stale replies", async (t) => {
  let answer = plan;
  const api = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    const body = JSON.parse(options.body);
    assert.equal(body.store, false);
    assert.equal(body.text.format.name, "capture_guide");
    assert.equal(body.text.format.strict, true);
    assert.equal(body.text.format.schema.additionalProperties, false);
    assert.equal(body.input[0].content.length, 1);
    assert.equal(body.input[0].content[0].type, "input_text");
    assert.ok(body.input[0].content[0].text.endsWith(JSON.stringify(job)));
    assert.doesNotMatch(options.body, /input_image|private-|stations|coordinates/);
    return Response.json({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(answer) }] }],
    });
  });
  const controller = new AbortController();
  const ask = (data) => runGuide(data, controller.signal, "stub");
  await assert.rejects(ask({ ...job, source: "private" }));
  assert.equal(api.mock.callCount(), 0);
  assert.deepEqual(await ask(job), plan);
  answer = { ...plan, unsafe: true };
  await assert.rejects(ask(job), /unavailable lesson/);
  answer = plan;
  const pending = ask(job);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("loopback consent is bound to one operation and cannot submit raw capture data", async (t) => {
  const guide = t.mock.fn(async () => plan);
  const server = createDesk(undefined, () => assert.fail("wrong route"), guide);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const send = (path, nonce, payload = job, origin = desktopOrigin) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.address().port,
          method: nonce ? "POST" : "GET",
          path,
          headers: {
            host: new URL(desktopOrigin).host,
            origin,
            "X-Review": nonce || "",
            "content-type": "application/json",
          },
        },
        (res) => {
          let data = "";
          res.on("data", (chunk) => (data += chunk));
          res.on("end", () => resolve({ status: res.statusCode, data }));
        },
      );
      req.on("error", reject);
      req.end(nonce ? JSON.stringify(payload) : "");
    });
  const pageNonce = async (path) => (await send(path)).data.match(/<script nonce="([^"]+)"/)[1];
  const token = await pageNonce("/guide");
  assert.equal((await send("/guide", await pageNonce("/"))).status, 403);
  assert.equal((await send("/review", token)).status, 403);
  assert.equal((await send("/guide", token, job, productionOrigin)).status, 403);
  assert.equal((await send("/guide", token, { ...job, summary: view })).status, 400);
  assert.equal((await send("/guide", token, { ...job, bytes: "a".repeat(1024) })).status, 413);
  assert.equal(guide.mock.callCount(), 0);
  assert.equal((await send("/guide", token)).status, 200);
  assert.equal((await send("/guide", token)).status, 403);
  assert.equal(guide.mock.callCount(), 1);
  assert.deepEqual(guide.mock.calls[0].arguments[0], job);
});

test(
  "popup previews the exact aggregates, awaits approval, and returns only local copy",
  {
    skip: process.env.LANDFORM_OFFLINE_BROWSER !== "1" && "Use LANDFORM_OFFLINE_BROWSER=1 with Chromium",
  },
  async (t) => {
    const { chromium } = await import("playwright");
    const { build } = await import("esbuild");
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 340, height: 640 } });
    const bundle = await build({
      entryPoints: ["landscape/capture-guide.ts"],
      platform: "browser",
      format: "iife",
      globalName: "Guide",
      bundle: true,
      minify: true,
      write: false,
    });
    const posts = [],
      errors = [];
    context.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
    await context.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin === productionOrigin && url.pathname === "/")
        return route.fulfill({ contentType: "text/html", body: "<button id='ask'>Ask</button>" });
      if (url.origin !== desktopOrigin || url.pathname !== "/guide") return route.abort();
      if (req.method() === "GET")
        return route.fulfill({ contentType: "text/html", body: consentPage("mock", false, true) });
      posts.push(req.postDataJSON());
      return route.fulfill({ json: plan });
    });
    const page = await context.newPage();
    await page.goto(productionOrigin);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(
      ({ view, full }) => {
        document.querySelector("#ask").onclick = () => {
          window.controller = new AbortController();
          window.result = Guide.askCaptureGuide(view, full, controller.signal).catch((e) => e.message);
        };
      },
      { view, full },
    );
    const open = async () => {
      const [popup] = await Promise.all([page.waitForEvent("popup"), page.click("#ask")]);
      await popup.waitForSelector("#submit:visible");
      return popup;
    };
    const canceled = await open();
    await page.evaluate(() => controller.abort());
    assert.match(await page.evaluate(() => result), /canceled/);
    const popup = await open();
    assert.equal(await popup.locator("img").count(), 0);
    assert.equal(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await popup.selectOption("#focus", "headset");
    assert.deepEqual(JSON.parse(await popup.locator("#data").textContent()), job);
    assert.deepEqual(posts, []);
    await popup.click("#submit");
    const steps = await page.evaluate(() => result);
    assert.deepEqual(posts, [job]);
    assert.deepEqual(
      steps.map((s) => s.id),
      ["tabletop", "cameras", "tabletop"],
    );
    assert.deepEqual(errors, []);
  },
);
