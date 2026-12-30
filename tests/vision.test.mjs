import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import test from "node:test";
import { model, runReview } from "../desktop/runner.ts";
import { createDesk } from "../desktop/server.ts";
import {
  checkPrediction,
  desktopOrigin,
  fingerprint,
  maxRequestBytes,
  productionOrigin,
  verifiedReport,
  visionJob,
} from "../landscape/vision-contract.ts";

// Synthetic bytes, invented measurements and a stub account. These tests never
// invoke the CLI or make a network request outside the test's loopback server.
const photo = "data:image/jpeg;base64,/9j/2Q==";
const cell = {
  id: 1,
  heightFt: 12,
  ndvi: 0.42,
  map: 10,
  slope: 5,
  relativeFt: -3,
  wetness: 7,
  edge: false,
  landform: "Lower slope",
  soil: 0,
  rock: 0,
  feature: null,
};
const job = {
  version: 1,
  image: photo,
  columns: 2,
  rows: 2,
  cellFeet: 15,
  terrainFeet: 3,
  soils: [
    {
      group: "C",
      drainage: "Well drained",
      topTexture: "Loam",
      ksatUmS: 6,
      waterTableCm: null,
      restrictionCm: 97,
    },
  ],
  rocks: [{ lithology: "Sandstone", age: null }],
  cells: [cell, { ...cell, id: 4, soil: null, rock: null, heightFt: 0, ndvi: null, feature: "parking" }],
};
const prediction = {
  summary: "Trees border a light surface.",
  labels: [
    { id: 1, code: 10 },
    { id: 4, code: 50 },
  ],
  checks: [{ id: 4, topic: "Runoff", evidence: "Bright patch", verify: "Check the surface on site." }],
  limits: "Shadow and seasonal cover could obscure the edge.",
};
const makeReport = async () => ({
  version: 1,
  digest: await fingerprint(job),
  model,
  engine: "Codex",
  created: "2026-12-01T00:00:00.000Z",
  prediction,
});

test("vision jobs admit sparse evidence and reject extra, invalid or unreferenced input", () => {
  assert.deepEqual(visionJob.parse(job), job);
  for (const patch of [
    { address: "private site" },
    { version: 2 },
    { image: "https://example.invalid/a.jpg" },
    { image: "data:image/png;base64,/9j/2Q==" },
    { image: photo + "A".repeat(1950000) },
    { columns: 13 },
    { rows: 0 },
    { cellFeet: 0 },
    { terrainFeet: NaN },
    { cells: [] },
    { cells: [cell, cell] },
    { cells: [{ ...cell, id: 5 }] },
    { cells: [{ ...cell, id: 1.5 }] },
    { cells: [{ ...cell, soil: 1 }] },
    { cells: [{ ...cell, rock: 1 }] },
    { cells: [{ ...cell, heightFt: undefined }] },
    { cells: [{ ...cell, feature: "private note" }] },
    { cells: [{ ...cell, longitude: -80 }] },
    { soils: [{ ...job.soils[0], topTexture: "<script>" }] },
    { rocks: [{ ...job.rocks[0], name: "private" }] },
  ])
    assert.equal(visionJob.safeParse({ ...job, ...patch }).success, false);
});

test("predictions can abstain and must refer to offered centers with unique cover labels", () => {
  assert.deepEqual(checkPrediction(prediction, job), prediction);
  assert.deepEqual(checkPrediction({ ...prediction, labels: [] }, job).labels, []);
  for (const patch of [
    { labels: [{ id: 1, code: 20 }] },
    { labels: [{ id: 2, code: 30 }] },
    {
      labels: [
        { id: 1, code: 10 },
        { id: 1, code: 30 },
      ],
    },
    { checks: [{ ...prediction.checks[0], id: 3 }] },
    { checks: [{ ...prediction.checks[0], topic: "Design" }] },
    { checks: Array(9).fill(prediction.checks[0]) },
    { summary: "" },
    { limits: "x".repeat(481) },
    { checks: undefined },
    { surveyHeight: 90 },
  ])
    assert.throws(() => checkPrediction({ ...prediction, ...patch }, job));
});

test("import binds the exact validated JPEG and evidence and rechecks the report", async () => {
  const report = await makeReport();
  assert.match(report.digest, /^[a-f0-9]{64}$/);
  const reordered = Object.fromEntries(Object.entries(job).reverse());
  assert.deepEqual(await verifiedReport(report, reordered), report);
  for (const patch of [
    { image: "data:image/jpeg;base64,/9j/AA==" },
    { cellFeet: 25 },
    { cells: [{ ...cell, heightFt: 9 }, job.cells[1]] },
    { soils: [{ ...job.soils[0], ksatUmS: 9 }] },
  ]) {
    await assert.rejects(verifiedReport(report, { ...job, ...patch }), /does not match/);
  }
  for (const patch of [
    { digest: "0".repeat(64) },
    { created: "yesterday" },
    { engine: "other" },
    { model: "<model>" },
    { prediction: { ...prediction, labels: [{ id: 2, code: 30 }] } },
  ]) {
    await assert.rejects(verifiedReport({ ...report, ...patch }, job));
  }
});

// Bind an OS-selected port to avoid interfering with a reviewer already running
// on the configured port. Exercise the actual HTTP handler and Host contract.
async function desk(t, run) {
  const server = createDesk(undefined, run);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const call = (method, path, headers = {}, body = "") =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.address().port,
          method,
          path,
          agent: false,
          headers: { Host: new URL(desktopOrigin).host, ...headers },
        },
        (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => (text += chunk));
          response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, text }));
          response.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  const page = await call("GET", "/");
  assert.equal(page.status, 200);
  const token = page.text.match(/<script nonce="([^"]+)"/)?.[1];
  assert.ok(token);
  const review = (headers = {}, body = JSON.stringify(job)) =>
    call(
      "POST",
      "/review",
      {
        Origin: desktopOrigin,
        "X-Review": token,
        "Content-Type": "application/json",
        ...headers,
      },
      body,
    );
  return { call, page, token, review };
}

test("review requires the local Host, same origin and single-use page nonce, with no CORS access", async (t) => {
  const report = await makeReport();
  const run = t.mock.fn(async (input, signal, key) => {
    assert.deepEqual(input, job);
    assert.equal(signal.aborted, false);
    assert.equal(key, undefined);
    return report;
  });
  const { call, page, token, review } = await desk(t, run);
  assert.equal(page.headers["cache-control"], "no-store");
  assert.equal(page.headers["x-frame-options"], "DENY");
  assert.ok(page.headers["content-security-policy"].includes("'nonce-" + token + "'"));
  assert.match(page.headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.match(page.text, /id="submit" hidden/);
  assert.equal((await call("GET", "/", { Host: "example.invalid" })).status, 403);
  const preflight = await call("OPTIONS", "/review", { Origin: productionOrigin });
  assert.equal(preflight.headers["access-control-allow-origin"], undefined);
  assert.equal((await call("POST", "/review", { Origin: desktopOrigin })).status, 403);
  for (const headers of [
    { Host: "example.invalid" },
    { Origin: productionOrigin },
    { Origin: "null" },
    { "X-Review": "unknown" },
  ]) {
    const refused = await review(headers);
    assert.equal(refused.status, 403);
    assert.equal(refused.headers["access-control-allow-origin"], undefined);
  }
  assert.equal((await review({ "Content-Type": "text/plain" })).status, 415);
  assert.equal((await review({ "Content-Length": String(maxRequestBytes + 1) }, "")).status, 413);
  assert.equal((await review({}, "{")).status, 400);
  assert.equal((await review({}, JSON.stringify({ ...job, coords: [80, 20] }))).status, 400);
  assert.equal(run.mock.callCount(), 0);
  const result = await review();
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(result.text), report);
  assert.equal((await review()).status, 403);
  assert.equal(run.mock.callCount(), 1);
});

test(
  "reviewer refuses overlapping work and permits retry after a sanitized upstream error",
  { timeout: 5000 },
  async (t) => {
    const started = Promise.withResolvers(),
      release = Promise.withResolvers();
    const run = t.mock.fn(async () => {
      started.resolve();
      await release.promise;
      throw Error("private implementation details");
    });
    const { review } = await desk(t, run);
    const first = review();
    await started.promise;
    try {
      assert.equal((await review()).status, 409);
    } finally {
      release.resolve();
    }
    const failed = await first;
    assert.equal(failed.status, 502);
    assert.doesNotMatch(failed.text, /private implementation/);
    assert.equal((await review()).status, 502);
    assert.equal(run.mock.callCount(), 2);
  },
);

test("expired approval cannot start a review", async (t) => {
  const run = t.mock.fn();
  const { review } = await desk(t, run);
  const later = Date.now() + 16 * 60_000;
  t.mock.method(Date, "now", () => later);
  assert.equal((await review()).status, 403);
  assert.equal(run.mock.callCount(), 0);
});

const complete = (answer) =>
  Response.json({
    status: "completed",
    output: [
      { type: "reasoning" },
      { type: "message", content: [{ type: "output_text", text: JSON.stringify(answer) }] },
    ],
  });
test("Responses request uses the image once, requests strict output and returns a matching report", async (t) => {
  const key = "synthetic-test-token";
  const signal = new AbortController().signal;
  const send = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(options.method, "POST");
    assert.equal(options.signal, signal);
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer " + key);
    assert.ok(!options.body.includes(key));
    const body = JSON.parse(options.body);
    assert.equal(body.model, model);
    assert.equal(body.store, false);
    assert.equal(body.text.format.type, "json_schema");
    assert.equal(body.text.format.strict, true);
    assert.equal(body.text.format.schema.additionalProperties, false);
    const [text, image] = body.input[0].content;
    assert.equal(image.image_url, photo);
    assert.equal(image.detail, "high");
    assert.ok(!text.text.includes(photo));
    assert.match(text.text, /Sandstone/);
    return complete(prediction);
  });
  await assert.rejects(runReview({ ...job, address: "hidden" }, signal, key), /Invalid landscape/);
  assert.equal(send.mock.callCount(), 0);
  const result = await runReview(job, signal, key);
  assert.equal(send.mock.callCount(), 1);
  assert.equal(result.engine, "Responses API");
  assert.deepEqual(result.prediction, prediction);
  assert.deepEqual(await verifiedReport(result, job), result);
});

test("Responses failures, refusals, malformed output and stale replies never yield a report", async (t) => {
  const key = "synthetic-test-token";
  let response;
  t.mock.method(globalThis, "fetch", async () => response);
  const ctrl = new AbortController();
  response = new Response("provider payload", { status: 429 });
  await assert.rejects(
    runReview(job, ctrl.signal, key),
    (error) => /HTTP 429/.test(error.message) && !error.message.includes("provider payload"),
  );
  for (response of [
    Response.json({ status: "incomplete" }),
    Response.json({
      status: "completed",
      output: [{ type: "message", content: [{ type: "refusal" }] }],
    }),
    Response.json({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: "{" }] }],
    }),
    complete({ ...prediction, labels: [{ id: 2, code: 10 }] }),
    complete({ ...prediction, checks: undefined }),
  ])
    await assert.rejects(runReview(job, ctrl.signal, key));
  response = complete(prediction);
  const pending = runReview(job, ctrl.signal, key);
  ctrl.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("radar review identifies the requested catalog day without assigning an observation date", async () => {
  const { reviewFacts, factText } = await import("../landscape/vision-atlas.ts");
  const { instructions } = await import("../desktop/runner.ts");
  const { study } = await import("../scripts/atlas-crops-frame.mjs");
  const { sampleCrops } = await import("../landscape/atlas-crops.ts");
  const facts = reviewFacts(sampleCrops(study));
  const radar = facts.find((fact) => fact.source === "NASA OPERA S1");
  assert.deepEqual(radar, { source: "NASA OPERA S1", date: "2026-12-06", samples: 320, openWaterPct: 0 });
  assert.match(factText(radar), /Requested catalog day 2026-12-06 · Observation day unverified · 0% open water, 320 mapped samples/);
  const optical = facts.find((fact) => fact.source === "NASA HLS S30");
  assert.match(factText(optical), /NASA HLS S30 · \d{4}-\d\d-\d\d · Median NDVI/);
  const approved = visionJob.parse({ ...job, atlas: [radar] });
  const prompt = instructions(approved);
  assert.match(prompt, /NASA OPERA S1 date is the requested catalog day\. The observation day is unverified/);
  assert.match(prompt, /cite it only as a requested day/i);
  assert.deepEqual(JSON.parse(prompt.split("\n").at(-2)).atlas, [radar]);
  assert.doesNotMatch(instructions(job), /OPERA/);
});

test("atlas opt-in admits only dated public study aggregates and binds them to the approved job", async () => {
  const { reviewFacts, factText } = await import("../landscape/vision-atlas.ts");
  const { VisionSession } = await import("../landscape/vision.ts");
  const { instructions } = await import("../desktop/runner.ts");
  const { study } = await import("../scripts/atlas-crops-frame.mjs");
  const { sampleCrops } = await import("../landscape/atlas-crops.ts");
  const { sampleVectors } = await import("../landscape/atlas-vectors.ts");
  const layers = [...sampleCrops(study), ...sampleVectors(study)];
  const cd = layers.find((l) => l.id === "cdl");
  cd.note = "private-note";
  cd.summary = "untrusted-text";
  const original = structuredClone(layers);
  const facts = reviewFacts(layers);
  assert.deepEqual(layers, original);
  assert.equal(facts.length, 10);
  assert.ok(facts.some((f) => f.source === "USFWS NWI" && f.mappedPonds === 2));
  assert.ok(facts.some((f) => f.source === "USGS 3DHP" && f.channelLines === 2 && f.connectors === 2));
  assert.ok(facts.some((f) => f.source === "JRC GSW" && f.peakOccurrencePct === 0));
  assert.ok(facts.every((f) => factText(f).includes(f.source)));
  assert.deepEqual(
    reviewFacts([
      { ...cd, scope: "regional" },
      { ...cd, evidence: "proposed" },
      { ...cd, empty: true },
      { ...cd, id: "gbif" },
    ]),
    [],
  );
  const session = new VisionSession();
  session.prepared = { fusion: { checkImage() {} }, job, optionalFacts: facts };
  const toggle = () => session.handle("atlas", null, null, null, null, () => {});
  assert.equal(session.prepared.job.atlas, undefined);
  await toggle();
  const updated = visionJob.parse(session.prepared.job);
  assert.equal(updated.image, job.image);
  assert.deepEqual(updated.cells, job.cells);
  assert.deepEqual(updated.atlas, facts);
  const prompt = instructions(updated);
  assert.match(prompt, /whole-study aggregates/);
  assert.match(prompt, /USFWS NWI/);
  assert.doesNotMatch(prompt, /private-note|untrusted-text|sourceId|paths|\-80\.36|3716230145/);
  assert.doesNotMatch(instructions(job), /whole-study aggregates/);
  assert.notEqual(await fingerprint(updated), await fingerprint(job));
  await assert.rejects(verifiedReport(await makeReport(), updated), /does not match/);
  await toggle();
  assert.deepEqual(session.prepared.job, job);
  await verifiedReport(await makeReport(), session.prepared.job);
});

test("the desktop companion rejects freeform metadata, impossible atlas values and excessive summaries before the model", async (t) => {
  const run = t.mock.fn();
  const { review } = await desk(t, run);
  const row = { source: "NASA HLS S30", date: "2025-09-12", medianNDVI: 0.5, validSamples: 12 };
  for (const atlas of [
    [],
    [{ ...row, station: "user observation" }],
    [{ ...row, longitude: -79 }],
    [{ ...row, medianNDVI: 2 }],
    [{ ...row, date: "2025-02-30" }],
    [{ ...row, source: "private file" }],
    [{ ...row, validSamples: 0 }],
    Array(13).fill(row),
  ])
    assert.equal((await review({}, JSON.stringify({ ...job, atlas }))).status, 400);
  assert.equal(run.mock.callCount(), 0);
});
