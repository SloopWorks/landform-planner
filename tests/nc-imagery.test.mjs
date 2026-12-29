import test from "node:test";
import assert from "node:assert/strict";
import { writeArrayBuffer } from "geotiff";
import { fusionPhoto } from "../landscape/fusion-image.ts";
import { ncWindow } from "../landscape/nc-imagery.ts";

const signal = () => new AbortController().signal;
const tile = {
  attributes: {
    objectid: 696441,
    name: "OF6i0_37_000_10589804_20260228_0310R0",
    category: 1,
    date: Date.UTC(2026, 0, 1),
    lowps: 0.5,
  },
};
const site = () => ({
  center: { lat: 36.16799, lon: -80.36102 },
  boundary: [
    [12, 10],
    [28, 10],
    [28, 26],
    [12, 26],
  ],
  dataset: {
    live: true,
    width: 1024,
    height: 1024,
    spacing: 1,
    crs: "EPSG:32617",
    referenceFrame: [557000, 4002000, 557000 + 1024 * 0.3048, 4002000 + 1024 * 0.3048],
    aerial: "blob:https://planner.test/test",
    aerialType: "Satellite imagery",
    aerialNativeSpacing: 10,
    detailSource: { imagerySpacing: 1, overviewImagerySpacing: 5 },
  },
});
const frame = { left: 12, top: 10, width: 16, height: 16, columns: 32, rows: 32 };
function browser(t, handle) {
  globalThis.location = new URL("https://planner.test/");
  globalThis.LandformDetail = {
    request: async (_d, opts) => ({ bounds: opts.bounds, image: { width: 16, height: 16 } }),
  };
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({
        drawImage() {},
        getImageData() {
          return { data: new Uint8ClampedArray(16 * 16 * 4) };
        },
      }),
    }),
  };
  t.after(() => {
    delete globalThis.location;
    delete globalThis.LandformDetail;
    delete globalThis.document;
  });
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(opts.credentials, "omit");
    assert.equal(opts.cache, "no-store");
    assert.equal(opts.referrerPolicy, "no-referrer");
    assert.equal(opts.redirect, "error");
    return handle(new URL(url));
  });
}
function image(url, { shift = 0, anchor = 0, sr = 32617, gap = false, width = 32 } = {}) {
  const [x, , , y] = url.searchParams.get("bbox").split(",").map(Number);
  const data = Uint8Array.from({ length: width * 32 * 4 }, (_, i) => [40, 55, 120, 160][i % 4]);
  if (gap) data.fill(0, 0, 4);
  return new Response(
    writeArrayBuffer(data, {
      width,
      height: 32,
      BitsPerSample: [8, 8, 8, 8],
      SampleFormat: [1, 1, 1, 1],
      SamplesPerPixel: 4,
      PhotometricInterpretation: 2,
      ModelPixelScale: [0.1524, 0.1524, 0],
      ModelTiepoint: [anchor, 0, 0, x + shift, y, 0],
      GTModelTypeGeoKey: 1,
      GTRasterTypeGeoKey: 1,
      ProjectedCSTypeGeoKey: sr,
    }),
    { headers: { "content-type": "image/tiff" } },
  );
}

test("live NC imagery pins its acquisition date and raster identity on a UTM window", async (t) => {
  const seen = [];
  browser(t, (url) => {
    seen.push(url);
    return url.pathname.endsWith("/query") ? Response.json({ features: [tile] }) : image(url);
  });
  const result = await fusionPhoto(site(), undefined, signal());
  assert.equal(seen.length, 2);
  assert.match(result.source, /NC OneMap.*2026-02-28.*696441/);
  assert.deepEqual(result.frame, frame);
  assert.deepEqual([...result.rgba.slice(0, 4)], [40, 55, 120, 255]);
  assert.ok(Math.abs(result.bands[1][0] - 0.6) < 1e-5);
  const [catalog, exported] = seen.map((u) => u.searchParams);
  const box = JSON.parse(catalog.get("geometry"));
  assert.equal(box.xmin, 557000 + 12 * 0.3048);
  assert.equal(box.ymax, 4002000 + 1024 * 0.3048 - 10 * 0.3048);
  assert.equal(box.spatialReference.wkid, 32617);
  assert.deepEqual(JSON.parse(exported.get("mosaicRule")).lockRasterIds, [696441]);
  assert.equal(exported.get("imageSR"), "32617");
  assert.equal(exported.get("bandIds"), "0,1,2,3");
  assert.doesNotMatch(seen.join(" "), /36\.16799|80\.36102/);
});

test("focused live preparation restricts the catalog to a half-foot window and stays local outside NC", async (t) => {
  const seen = [];
  browser(t, (url) => {
    seen.push(url);
    return Response.json({ features: [tile] });
  });
  const local = site();
  for (const center of [{ lon: -80, lat: 37 }, { lon: -82, lat: 34 }, undefined]) {
    assert.equal(await ncWindow({ ...local, center }, frame, signal()), null);
  }
  assert.equal(seen.length, 0);
  local.boundary = [
    [0, 0],
    [1024, 0],
    [1024, 1024],
    [0, 1024],
  ];
  await assert.rejects(fusionPhoto(local, undefined, signal(), [-1, 0]), /probe/);
  assert.equal(seen.length, 0);
  local.dataset.crs = "EPSG:32618";
  local.center = { lon: -77.9, lat: 35.8 };
  local.dataset.referenceFrame = [239000, 3965000, 239000 + 1024 * 0.3048, 3965000 + 1024 * 0.3048];
  // Returning JSON for the second call exercises fallback after a bad TIFF.
  await fusionPhoto(local, undefined, signal(), [400, 500]);
  assert.equal(seen.length, 2);
  const query = seen[1].searchParams;
  assert.equal(query.get("bboxSR"), "32618");
  assert.equal(query.get("size"), "1024,1024");
  const [x, y, r, b] = query.get("bbox").split(",").map(Number);
  assert.equal(x, 239000 + 144 * 0.3048);
  assert.ok(Math.abs(r - x - 512 * 0.3048) < 1e-6 && Math.abs(b - y - 512 * 0.3048) < 1e-6);
});

test("unknown dates, over-limit catalogs, unregistered or partial TIFFs retain the existing imagery", async (t) => {
  let catalog = { features: [tile] },
    opts = {},
    exports = 0;
  browser(t, (url) => {
    if (url.pathname.endsWith("/query")) return Response.json(catalog);
    exports++;
    return image(url, opts);
  });
  const fallback = async () =>
    assert.match((await fusionPhoto(site(), undefined, signal())).source, /Sentinel-2 · detail/);
  for (catalog of [
    { features: [] },
    { features: [tile], exceededTransferLimit: true },
    { features: [tile, tile] },
    { features: [tile, { attributes: { ...tile.attributes, objectid: 696442 } }] },
    { features: [{ attributes: { ...tile.attributes, date: Date.UTC(2025, 0, 1) } }] },
    { features: [{ attributes: { ...tile.attributes, name: "unknown" } }] },
    { features: [tile], padding: "x".repeat(33000) },
  ])
    await fallback();
  assert.equal(exports, 0);
  catalog = { features: [tile] };
  const invalid = [{ gap: true }, { anchor: 1 }, { shift: 1 }, { sr: 32618 }, { width: 31 }];
  for (opts of invalid) await fallback();
  assert.equal(exports, invalid.length);
});

test("cancelling an NC catalog read stops both the export and fallback", async (t) => {
  const c = new AbortController();
  let calls = 0;
  browser(t, () => {
    calls++;
    c.abort();
    return Response.json({ features: [tile] });
  });
  await assert.rejects(fusionPhoto(site(), undefined, c.signal), { name: "AbortError" });
  assert.equal(calls, 1);
});

test("regional imagery only uses an enabled regional analysis route or already loaded display provider", async (t) => {
  const { imagerySources } = await import("../landscape/imagery-regions.ts");
  const local = site();
  assert.equal(imagerySources(local).analysis?.id, "nc-onemap-ortho");
  const other = site();
  other.center = { lon: -71.06, lat: 42.36 };
  other.dataset.crs = "EPSG:32619";
  other.dataset.aerialType = "Aerial imagery";
  browser(t, () => assert.fail("unexpected request to an imagery provider"));
  assert.equal(imagerySources(other).analysis, undefined);
  assert.equal(imagerySources(other).display.id, "usda-naip");
  const image = await fusionPhoto(other, undefined, signal());
  assert.match(image.source, /USDA NAIP · detail/);
  assert.equal(image.bands, undefined);
  other.center = { lon: -73, lat: 42.4 };
  other.dataset.crs = "EPSG:32618";
  for (const id of ["massgis-ortho-2025", "retired", "nc-onemap-ortho"]) {
    other.dataset.aerialType = id;
    await assert.rejects(fusionPhoto(other, undefined, signal()), /registered/);
  }
  other.dataset.aerialType = "Satellite imagery";
  assert.equal(imagerySources(other).display.id, "sentinel-2-l2a");
  assert.equal((await fusionPhoto(other, undefined, signal())).bands, undefined);
  other.dataset.live = false;
  assert.equal(imagerySources(other).display, undefined);
});

test("adjacent NC raster footprints must cover the crop in the requested frame before a four-band export", async (t) => {
  let shift = 0,
    sr = 32617,
    exports = 0,
    day = 28;
  browser(t, (url) => {
    if (!url.pathname.endsWith("/query")) {
      exports++;
      return image(url);
    }
    assert.equal(url.searchParams.get("outSR"), "32617");
    assert.equal(url.searchParams.get("returnGeometry"), "true");
    const { xmin, ymin, xmax, ymax } = JSON.parse(url.searchParams.get("geometry"));
    const middle = (xmin + xmax) / 2;
    const footprint = (left, right) => ({
      rings: [
        [
          [left, ymin],
          [left, ymax],
          [right, ymax],
          [right, ymin],
          [left, ymin],
        ],
      ],
    });
    return Response.json({
      spatialReference: { wkid: sr },
      features: [
        { ...tile, geometry: footprint(xmin, middle) },
        {
          attributes: {
            ...tile.attributes,
            objectid: 696442,
            name: `OF6i0_37_000_10589805_202602${day}_0310R0`,
          },
          geometry: footprint(middle + shift, xmax),
        },
      ],
    });
  });
  assert.match((await fusionPhoto(site(), undefined, signal())).source, /696441, 696442/);
  day = 27;
  assert.match((await fusionPhoto(site(), undefined, signal())).source, /Sentinel-2/);
  day = 28;
  shift = 0.15;
  assert.match((await fusionPhoto(site(), undefined, signal())).source, /Sentinel-2/);
  shift = 0;
  sr = 32618;
  assert.match((await fusionPhoto(site(), undefined, signal())).source, /Sentinel-2/);
  assert.equal(exports, 1);
});
