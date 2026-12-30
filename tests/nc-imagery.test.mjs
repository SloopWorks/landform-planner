import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { fusionPhoto } from "../landscape/fusion-image.ts";
import { imagerySources } from "../landscape/imagery-regions.ts";
import { ncAnalysisWindow, readNcAnalysis } from "../landscape/nc-imagery.ts";
import { epochTags, ncProvider } from "./fixtures/nc-imagery.mjs";

// Exercise expiry between authenticated reads under a simulated NC approval.
// The real hosted release is checked independently in imagery-retirement.
const registry = new URL("../shared/sources/imagery.ts", import.meta.url).href;
const approval = `
  export * from "${registry}";
  export const hostedAerial = id => id === "nc-rgbn";
`;
const hook = registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    if (context.parentURL?.endsWith("/worker/providers/imagery.ts") && result.url === registry)
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(approval) };
    return result;
  },
});
const { default: worker } = await import("../worker/index.mjs").finally(() => hook.deregister());

const signal = () => new AbortController().signal;
const rect = (x, y, w, h) => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
function study() {
  const frame = {
    epsg: 32617,
    west: 557000,
    south: 4002000,
    east: 557000 + 1024 * 0.3048,
    north: 4002000 + 1024 * 0.3048,
    columns: 1024,
    rows: 1024,
  };
  const dataset = {
    live: true,
    width: 1024,
    height: 1024,
    spacing: 1,
    crs: "EPSG:32617",
    referenceFrame: [frame.west, frame.south, frame.east, frame.north],
    aerial: "blob:https://planner.test/test",
    aerialType: "Satellite imagery",
    aerialNativeSpacing: 10,
    detailSource: { imagerySpacing: 1, overviewImagerySpacing: 5 },
  };
  const site = {
    center: { lat: 36.16799, lon: -80.36102 },
    boundary: rect(12, 10, 16, 16),
    dataset,
  };
  return { site, dataset, frame, discovery: { requests: 32, remaining: 40 * 1024 * 1024 }, signal: signal() };
}

test("no NC disclosure during display, AI preparation, eligibility checks or after access loss", async (t) => {
  const context = study();
  const network = t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected lookup"));
  const { site } = context;
  globalThis.location = new URL("https://planner.test");
  globalThis.LandformDetail = {
    request: async (_d, opts) => ({ bounds: opts.bounds, image: { width: 16, height: 16 } }),
  };
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({
        drawImage() {},
        getImageData: () => ({ data: new Uint8ClampedArray(16 * 16 * 4) }),
      }),
    }),
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.location;
    delete globalThis.LandformDetail;
  });
  assert.equal(imagerySources(site).analysis.id, "nc-rgbn");
  assert.equal(ncAnalysisWindow(context), undefined);
  globalThis.location = new URL("http://127.0.0.1:8789");
  assert.deepEqual(ncAnalysisWindow(context), {
    left: 12,
    top: 10,
    width: 16,
    height: 16,
    columns: 31,
    rows: 31,
  });
  globalThis.location = new URL("https://planner.test");
  const photo = await fusionPhoto(site, undefined, signal());
  assert.match(photo.source, /Sentinel-2 · detail/);
  assert.equal(photo.bands, undefined);
  assert.equal(ncAnalysisWindow({ ...context, denied: 403 }), undefined);
  assert.equal(network.mock.callCount(), 0);
});

// Exercise the same Worker entry point as the browser. A synthetic session
// can expire between the two starts. No request leaves this process.
function transport(t, options = {}) {
  const { calls, provider } = ncProvider(options);
  const reads = [],
    checks = [],
    charges = [];
  const env = {
    DB: {
      prepare: () => ({
        bind: (_digest, kind) => ({
          first: async () => {
            checks.push(kind);
            return options.expireAt === checks.length ? null : { github_id: "42" };
          },
        }),
      }),
    },
    LANDFORM_INVITES: JSON.stringify([{ subject: "42", emails: [] }]),
    RASTER_RATE: {
      limit: async () => {
        charges.push(1);
        return { success: true };
      },
    },
  };
  t.mock.method(globalThis, "fetch", async (path, init) => {
    if (typeof path !== "string" || !path.startsWith("/")) {
      assert.equal(init.redirect, "manual");
      assert.deepEqual([...new Headers(init.headers)], []);
      return provider(path, init);
    }
    assert.match(path, /^\/api\/imagery\/nc-rgbn\/(catalog|image)\?/);
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    assert.equal(init.referrerPolicy, "no-referrer");
    reads.push(path);
    const req = new Request("https://planner.test" + path, {
      ...init,
      headers: { cookie: "__Host-lf=" + "a".repeat(43) },
    });
    const response = await worker.fetch(req, env, {});
    if (response.ok) assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    return options.intercept?.(response, reads.length) ?? response;
  });
  return { calls, reads, checks, charges };
}

test("invited analysis rechecks two pins, preserves year precision, clips the outline and derives only local greenness", async (t) => {
  const { calls, reads, checks, charges } = transport(t);
  const c = study();
  c.site.boundary = [
    [12, 10],
    [28, 10],
    [28, 26],
    [20, 26],
    [20, 18],
    [12, 18],
  ];
  const before = structuredClone(c.site);
  const result = await readNcAnalysis(c, signal());
  assert.deepEqual(checks, ["web", "web"]);
  assert.equal(charges.length, 2);
  assert.equal(c.discovery.requests, 30);
  assert.ok(c.discovery.remaining < 40 * 1024 * 1024 - 31 * 31 * 4);
  assert.equal(reads.length, 2);
  assert.equal(calls.length, 3);
  assert.match(reads[1], /pins=301\.[a-f0-9]{64}%2C302\.[a-f0-9]{64}/);
  const [query, recheck, crop] = calls.map((u) => u.searchParams);
  const box = JSON.parse(query.get("geometry"));
  assert.equal(box.xmin, c.frame.west + 12 * 0.3048);
  assert.equal(box.ymax, c.frame.north - 10 * 0.3048);
  assert.equal(box.spatialReference.wkid, 32617);
  assert.equal(recheck.get("geometry"), query.get("geometry"));
  assert.match(recheck.get("where"), /objectid IN \(301,302\)/);
  assert.deepEqual(JSON.parse(crop.get("mosaicRule")).lockRasterIds, [301, 302]);
  assert.equal(crop.get("imageSR"), "32617");
  assert.equal(crop.get("bandIds"), "0,1,2,3");
  assert.equal(crop.get("interpolation"), "RSP_NearestNeighbor");
  assert.equal(crop.get("pixelType"), "U8");
  assert.doesNotMatch([...calls, ...reads].join(" "), /36\.16799|80\.36102/);
  assert.equal(result.year, 2025);
  assert.equal(result.epoch, null);
  assert.match(result.source, /NC OneMap.*2025.*flight day unknown.*301, 302/);
  assert.doesNotMatch(result.source, /02-28|20250228|epoch/i);
  assert.match(result.credit, /CGIA.*911/);
  assert.equal(result.covered, result.total);
  assert.ok(result.total < 31 * 31);
  assert.match(result.sample(13, 11), /Relative greenness 0\.60.*uncalibrated/);
  assert.match(result.sample(13, 11), /red 40.*NIR 160/);
  assert.match(result.sample(27, 11), /-0\.50/);
  assert.match(result.sample(13, 25), /Outside/);
  const paint = result.paint();
  assert.equal(paint.length, 31 * 31 * 4);
  assert.equal(result.bytes, paint.length);
  assert.deepEqual([...paint.slice(0, 4)], [24, 83, 53, 255]);
  assert.equal(paint[30 * 31 * 4 + 3], 0);
  assert.deepEqual(c.site, before);
  assert.doesNotMatch(JSON.stringify(result), /rgbn|https|pixels|2025-02-28|referenceFrame/);
  c.denied = 410;
  assert.match(result.sample(13, 11), /unavailable/);
  assert.ok(result.paint().every((v) => !v));
});

test("temporary NC analysis keeps the coordinate epoch separate from the tile year and flight day", async (t) => {
  const c = study();
  const before = structuredClone(c.site);
  transport(t, { tags: epochTags(c.frame.epsg, 2018.25) });
  const result = await readNcAnalysis(c, signal());
  assert.equal(result.epoch, 2018.25);
  assert.equal(result.year, 2025);
  assert.match(result.source, /coordinate epoch 2018\.25/);
  assert.match(result.source, /NC OneMap · 2025 · flight day unknown/);
  assert.deepEqual(c.site, before);
});

test("an expired session, provider refusal, retirement and throttling stop before an alternate read", async (t) => {
  for (const at of [1, 2, 3]) {
    for (const status of [401, 403, 410, 429, 503]) {
      const c = study(),
        denied = [],
        limits = [];
      c.onDenied = (code) => denied.push(code);
      c.onLimit = (error) => limits.push(error);
      const { calls, reads } = transport(t, {
        reply(_url, n) {
          if (n === at) return new Response("untrusted text", { status, headers: { "Retry-After": "5" } });
        },
      });
      const expected = status === 401 ? 403 : status;
      await assert.rejects(readNcAnalysis(c, signal()), { status: expected });
      assert.deepEqual(denied, [403, 410].includes(expected) ? [expected] : []);
      assert.equal(limits.length, denied.length ? 0 : 1);
      assert.equal(calls.length, at);
      assert.equal(reads.length, at === 1 ? 1 : 2);
      if (denied.length) {
        assert.equal(c.denied, expected);
        assert.equal(await readNcAnalysis(c, signal()), null);
      } else await assert.rejects(readNcAnalysis(c, signal()), { status: expected });
      assert.equal(calls.length, at);
      globalThis.fetch.mock.restore();
    }
  }
  for (const expireAt of [1, 2]) {
    const c = study(),
      denied = [];
    c.onDenied = (status) => denied.push(status);
    const { calls, checks, charges } = transport(t, { expireAt });
    await assert.rejects(readNcAnalysis(c, signal()), { status: 401 });
    assert.deepEqual(denied, [401]);
    assert.equal(checks.length, expireAt);
    assert.equal(charges.length, expireAt - 1);
    assert.equal(calls.length, expireAt - 1);
    globalThis.fetch.mock.restore();
  }
});

test("local eligibility checks the actual projected frame, context ownership, reference and window limits", async (t) => {
  const network = t.mock.method(globalThis, "fetch", async () => assert.fail("ineligible disclosure"));
  for (const change of [
    ({ site }) => {
      site.center = { lon: -71.05, lat: 42.37 };
    },
    ({ site }) => {
      site.center = undefined;
    },
    ({ site }) => {
      site.privateProject = true;
    },
    ({ site }) => {
      site.dataset = { ...site.dataset };
    },
    ({ dataset }) => {
      dataset.live = false;
    },
    ({ dataset }) => {
      dataset.localImport = true;
    },
    ({ dataset }) => {
      dataset.crs = "EPSG:32619";
    },
    ({ dataset }) => {
      dataset.referenceFrame[0] += 0.1;
    },
    ({ dataset }) => {
      dataset.width += 1;
    },
    ({ dataset, frame }) => {
      frame.west = 400000;
      frame.east = 400000 + 1024 * 0.3048;
      frame.south = 4800000;
      frame.north = 4800000 + 1024 * 0.3048;
      dataset.referenceFrame = [frame.west, frame.south, frame.east, frame.north];
    },
    ({ site }) => {
      site.boundary = rect(0, 0, 3, 4);
    },
    ({ site }) => {
      site.boundary = rect(-0.5, 0, 10, 10);
    },
    ({ dataset, frame, site }) => {
      dataset.width = 12001;
      dataset.referenceFrame[2] = frame.east = frame.west + 12001 * 0.3048;
      site.boundary = rect(0, 0, 12001, 1024);
    },
  ]) {
    const c = study();
    change(c);
    assert.equal(ncAnalysisWindow(c), undefined, change.toString());
    assert.equal(await readNcAnalysis(c, signal()), null);
  }
  const c = study();
  assert.equal(ncAnalysisWindow(c, [-1, 0]), undefined);
  globalThis.location = new URL("file:///saved.html");
  t.after(() => {
    delete globalThis.location;
  });
  assert.equal(await readNcAnalysis(c, signal()), null);
  assert.equal(network.mock.callCount(), 0);
});

test("focused UTM 18N crop stays inside the reviewed area without resampling past the native floor", async (t) => {
  const c = study();
  c.site.boundary = rect(0, 0, 1024, 1024);
  c.frame = {
    epsg: 32618,
    west: 239000,
    south: 3965000,
    east: 239000 + 1024 * 0.3048,
    north: 3965000 + 1024 * 0.3048,
    columns: 1024,
    rows: 1024,
  };
  c.dataset.referenceFrame = [c.frame.west, c.frame.south, c.frame.east, c.frame.north];
  c.dataset.crs = "EPSG:32618";
  c.site.center = { lon: -77.9, lat: 35.8 };
  const { calls } = transport(t);
  const result = await readNcAnalysis(c, signal(), [400, 500]);
  assert.deepEqual(result.frame, ncAnalysisWindow(c, [400, 500]));
  assert.equal(result.frame.columns, 1024);
  assert.equal(result.frame.rows, 1024);
  assert.equal(result.bytes, 4 * 1024 * 1024);
  const p = calls.at(-1).searchParams;
  const [x, y, r, b] = p.get("bbox").split(",").map(Number);
  assert.equal(p.get("bboxSR"), "32618");
  assert.equal(p.get("size"), "1024,1024");
  assert.ok(Math.abs((r - x) / 1024 - 600 / 3937) < 1e-8);
  assert.ok(Math.abs((b - y) / 1024 - 600 / 3937) < 1e-8);
  assert.ok(Math.abs((x + r) / 2 - c.frame.west - 400 * 0.3048) < 1e-8);
  assert.equal(result.sample(30, 500), "Outside the analysis area.");
});

test("disagreeing footprints, mixed editions, over-limit catalogs and reissued tiles cannot be analyzed", async (t) => {
  for (const options of [
    { gap: 0.01 },
    { day: 27 },
    {
      catalog(d) {
        d.features = [];
      },
    },
    {
      catalog(d) {
        d.features.push(d.features[0]);
      },
    },
    {
      catalog(d) {
        d.spatialReference.wkid = 32618;
      },
    },
    {
      catalog(d) {
        d.features[0].attributes.lowps = 1;
      },
    },
    {
      catalog(d) {
        d.features[1].attributes.name = "unknown";
      },
    },
    {
      catalog(d) {
        d.features[1].attributes.date = Date.UTC(2024, 0, 1);
      },
    },
    {
      catalog(d) {
        d.exceededTransferLimit = true;
      },
    },
    {
      catalog(d) {
        d.features = Array.from({ length: 13 }, (_, i) => {
          const f = structuredClone(d.features[i % 2]);
          f.attributes.objectid = 1 + i;
          return f;
        });
      },
    },
    {
      catalog(d, n) {
        if (n === 2) d.features[1].attributes.name += "b";
      },
    },
  ]) {
    const { calls } = transport(t, options);
    const result = await readNcAnalysis(study(), signal()).catch((error) => {
      assert.ok([409, 502].includes(error.status));
      return null;
    });
    assert.equal(result, null);
    assert.ok(calls.every((url) => url.pathname.endsWith("/query")));
    globalThis.fetch.mock.restore();
  }
});

test("zero, fill and red or NIR ceilings never acquire a greenness value from a neighbor", async (t) => {
  const c = study();
  transport(t, {
    tags: { GDAL_NODATA: "27" },
    pixels(data) {
      data[0] = 0;
      data[5] = 0;
      data[10] = 0;
      data[15] = 0;
      data[16] = 255;
      data[23] = 255;
      data[24] = 27;
      data[29] = data[30] = 255;
    },
  });
  const result = await readNcAnalysis(c, signal());
  assert.equal(result.covered, result.total - 7);
  const paint = result.paint();
  assert.ok(paint.slice(0, 28).every((n) => n === 0));
  const x = (i) => 12 + ((i + 0.5) * 16) / result.frame.columns;
  for (let i = 0; i < 7; i++) assert.match(result.sample(x(i), 10.01), /No valid/);
  assert.match(result.sample(x(7), 10.01), /0\.60/);
  assert.equal(paint[31], 255);
});

test("focused packaged RGBN applies the same missing-band and red or NIR ceiling screen", async () => {
  const dataset = {
    width: 1024,
    height: 512,
    aerial: "assets/transou-aerial.jpg",
    crs: "EPSG:6543",
    extent: [1000, 2000, 2024, 2512],
  };
  const site = { dataset, boundary: rect(0, 0, 1024, 512) };
  const rgbn = new Uint8Array(32 * 16 * 4).fill(20);
  const photo = { left: 0, top: 0, width: 1024, height: 512, columns: 32, rows: 16, rgbn };
  const start = 16 * 4;
  for (let band = 0; band < 4; band++) rgbn[start + 4 * band + band] = 0;
  rgbn[start + 16] = rgbn[start + 23] = 255;
  rgbn.set([40, 255, 255, 160], start + 24);
  const before = rgbn.slice();
  const { frame, rgba, bands } = await fusionPhoto(site, photo, signal(), [768, 256], true);
  assert.equal(frame.left, 512);
  assert.equal(frame.columns, 16);
  for (let i = 0; i < 6; i++) {
    assert.equal(rgba[4 * i + 3], 0);
    assert.ok(Number.isNaN(bands[1][i]));
  }
  assert.equal(rgba[27], 255);
  assert.equal(bands[1][6].toFixed(2), "0.60");
  assert.deepEqual(rgbn, before);
});

test("reject shifted, malformed, mislabeled or oversized RGBN data", async (t) => {
  for (const options of [
    { shift: 0.5 },
    { tags: { width: 30 } },
    { tags: { ModelTiepoint: [1, 0, 0, 557000, 4002000, 0] } },
    { tags: { ProjectedCSTypeGeoKey: 32618 } },
    { tags: { GTRasterTypeGeoKey: 2 } },
    { tags: { ExtraSamples: [2] } },
    { tags: { BitsPerSample: [8, 8, 8, 16] } },
    { tags: { SampleFormat: [1, 1, 1, 2] } },
    {
      intercept(response, n) {
        if (n === 2) response.headers.set("X-Imagery-Pins", "301");
      },
    },
    {
      reply(_url, n) {
        if (n === 3)
          return new Response(new Uint8Array(8), {
            headers: { "Content-Type": "image/tiff", "Content-Length": 5 * 1024 * 1024 + 1 },
          });
      },
    },
  ]) {
    const { calls, reads } = transport(t, options);
    await assert.rejects(readNcAnalysis(study(), signal()));
    assert.equal(calls.length, 3);
    assert.equal(reads.length, 2);
    globalThis.fetch.mock.restore();
  }
});

test("cancellation, new study and timeout discard late values and never start a fallback", async (t) => {
  const timeout = AbortSignal.timeout;
  for (const when of [1, 2]) {
    for (const kind of ["study", "selection", "deadline", "replacement", "access", "moved"]) {
      const c = study();
      const lifetime = new AbortController(),
        selection = new AbortController(),
        expiry = new AbortController();
      c.signal = lifetime.signal;
      t.mock.method(AbortSignal, "timeout", (ms) => (ms === 15000 ? expiry.signal : timeout(ms)));
      const { calls, reads } = transport(t, {
        intercept(_response, n) {
          if (n !== when) return;
          if (kind === "selection") selection.abort();
          if (kind === "study") lifetime.abort();
          if (kind === "deadline") expiry.abort(new DOMException("Expired", "TimeoutError"));
          if (kind === "replacement") c.site.dataset = { ...c.dataset };
          if (kind === "access") c.denied = 403;
          if (kind === "moved") c.dataset.referenceFrame[0] += 1;
        },
      });
      await assert.rejects(readNcAnalysis(c, selection.signal), {
        name: kind === "deadline" ? "TimeoutError" : "AbortError",
      });
      assert.equal(calls.length, when === 1 ? 1 : 3);
      assert.equal(reads.length, when);
      globalThis.fetch.mock.restore();
      AbortSignal.timeout.mock.restore();
    }
  }
});

test("NC reads respect the shared study counters and a failed limit cannot be renewed", async (t) => {
  for (const budget of [
    { requests: 0, remaining: 1024 * 1024 },
    { requests: 1, remaining: 1024 * 1024 },
    { requests: 4, remaining: 0 },
    { requests: 4, remaining: 10 },
    { requests: 4, remaining: 2000 },
  ]) {
    const c = study();
    c.discovery = { ...budget };
    const { reads } = transport(t);
    const limits = [];
    c.onLimit = (error) => limits.push(error.code);
    await assert.rejects(readNcAnalysis(c, signal()), { code: "raster-limit" });
    assert.equal(
      reads.length,
      !budget.requests || !budget.remaining ? 0 : budget.requests === 1 || budget.remaining === 10 ? 1 : 2,
    );
    assert.deepEqual(limits, ["raster-limit"]);
    const attempts = reads.length;
    await assert.rejects(readNcAnalysis(c, signal()), { code: "raster-limit" });
    assert.equal(reads.length, attempts);
    assert.deepEqual(limits, ["raster-limit"]);
    globalThis.fetch.mock.restore();
  }
});

test("other regions keep registered original imagery only", async (t) => {
  const { site, dataset } = study();
  site.center = { lon: -71.06, lat: 42.36 };
  dataset.crs = "EPSG:32619";
  dataset.aerialType = "Aerial imagery";
  assert.equal(imagerySources(site).analysis, undefined);
  assert.equal(imagerySources(site).display.id, "usda-naip");
  const network = t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected request"));
  globalThis.location = new URL("https://planner.test");
  t.after(() => {
    delete globalThis.location;
  });
  for (const id of ["massgis-ortho-2025", "retired", "nc-onemap-ortho", "nc-rgbn", "nc-2024"]) {
    dataset.aerialType = id;
    await assert.rejects(fusionPhoto(site, undefined, signal()), /registered/);
  }
  dataset.aerialType = "Satellite imagery";
  assert.equal(imagerySources(site).display.id, "sentinel-2-l2a");
  dataset.live = false;
  assert.equal(imagerySources(site).display, undefined);
  assert.equal(network.mock.callCount(), 0);
});

for (const change of ["fill", "coverage", "conflict", "new year then outage", "temporary outage"]) {
  test("second four-band analysis handles " + change + " without a misleading old number", async t => {
    const {beginImagery}=await import("../landscape/imagery-session.ts");
    const context=study();
    const originals={ImageData:globalThis.ImageData,document:globalThis.document};
    t.after(()=>Object.assign(globalThis,originals));
    globalThis.ImageData=class{constructor(data){this.data=data;}};
    globalThis.document={createElement:()=>({toDataURL:()=>"data:image/png,local",
      getContext:()=>({drawImage(){},putImageData(){}})})};
    let later=false;
    transport(t,{
      pixels(data){if(later && change==="fill") data.fill(0);},
      reply(url){if (later && change.endsWith("outage") && url.pathname.endsWith("exportImage")) return new Response(null,{status:503});},
      catalog(value,n) {
        if (!later) return;
        if (change==="coverage") value.features.pop();
        if (change==="new year then outage" || (change==="conflict" && n===5)) {
          for (const row of value.features) {
            row.attributes.date=Date.UTC(2026,0,1);
            row.attributes.name=row.attributes.name.replace("_202502","_202602");
          }
        }
      },
    });
    const session=beginImagery(context,()=>{});
    t.after(()=>session.dispose());
    await session.ready();
    await session.search("nc-rgbn");
    assert.match(session.probe(15,15),/greenness 0\.60/);
    const old=session.analysis;
    assert.ok(old.bytes>0);
    later=true;
    await session.search("nc-rgbn");
    if (change==="temporary outage") {
      assert.equal(session.analysis,old);
      assert.match(old.sample(15,15),/greenness 0\.60/);
      assert.match(session.notice,/previous/i);
    } else {
      assert.equal(session.analysis,undefined);
      assert.equal(session.library.analysisBytes,0);
      assert.equal(old.sample(15,15),"Analysis unavailable.");
      assert.ok(!old.paint().some(Boolean));
      assert.equal(session.view.url,null);
      assert.doesNotMatch(session.probe(15,15),/greenness|0\.60/);
    }
  });
}

test("completed NC analysis stays available without superseding a later local choice", async t => {
  const { beginImagery } = await import("../landscape/imagery-session.ts");
  const context = study();
  const pending = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { reads } = transport(t, {
    async intercept(response, n) {
      if (n === 2) {
        pending.resolve();
        await release.promise;
      }
      return response;
    },
  });
  const session = beginImagery(context, () => {});
  t.after(() => session.dispose());
  await session.ready();
  const work = session.search("nc-rgbn");
  await pending.promise;
  const preference = { priority: "recent", season: ["2025-04", "2025-06"] };
  session.select(preference);
  release.resolve();
  await work;
  assert.deepEqual(session.preference, preference);
  assert.equal(session.analysisVisible, undefined);
  assert.match(session.analysis.sample(15, 15), /greenness 0\.60/);
  session.select({ priority: "analysis" });
  assert.equal(session.analysisVisible, session.analysis);
  assert.equal(reads.length, 2);
});
