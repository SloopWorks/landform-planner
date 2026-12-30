import assert from "node:assert/strict";
import test from "node:test";
import proj4 from "proj4";
import worker from "../worker/index.mjs";

const frame = {
  epsg: 32617,
  west: 557000,
  south: 4002000,
  east: 557512,
  north: 4002512,
  columns: 512,
  rows: 512,
};
const path = (id, box = frame, pins) =>
  "http://127.0.0.1/api/imagery/" +
  id +
  (pins ? "/image?" : "/catalog?") +
  new URLSearchParams({ v: "1", ...box, ...(pins ? { pins } : {}) });
const load = (url, init = {}, env = { LOCAL_TERRAIN: "1" }) => worker.fetch(new Request(url, init), env, {});
const pins = (items) => items.map(({ id, revision }) => id + "." + revision).join(",");
const footprint = ({ west: w, south: s, east: e, north: n } = frame) => [
  [
    [w, s],
    [w, n],
    [e, n],
    [e, s],
    [w, s],
  ],
];
const feature = (attributes, box = frame) => ({ attributes, geometry: { rings: footprint(box) } });
const catalog = (features, { epsg } = frame, extra = {}) =>
  Response.json({ features, spatialReference: { wkid: epsg }, ...extra });
const tiff = () => new Response(Uint8Array.of(73, 73, 42, 0), { headers: { "Content-Type": "image/tiff" } });
const naip = {
  Category: 1,
  OBJECTID: 100,
  download_url: "https://earthexplorer.usgs.gov/download/options/naip/100",
  resolution_value: 1,
  resolution_units: "METER",
  acquisition_date: Date.UTC(2025, 5, 12),
};
const tile = {
  objectid: 1,
  name: "OF6i0_37_000_10589804_20250228_0310R0",
  category: 1,
  date: Date.UTC(2025, 0, 1),
  lowps: 0.5,
};

const ncTile = (year, objectid = 1) =>
  feature({ ...tile, objectid, name: tile.name.replace("2025", String(year)), date: Date.UTC(year, 0, 1) });

test("every catalog and pin requires current access before rate or provider work", async (t) => {
  let charges = 0;
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 502 }));
  const env = {
    RASTER_RATE: {
      limit: async () => {
        charges++;
        return { success: false };
      },
    },
  };
  const revoked = {
    ...env,
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ github_id: "42" }) }) }) },
  };
  for (const id of ["usgs-naip", "nc-rgbn", "massgis-2025", "retired"]) {
    for (const pin of [undefined, "1." + "a".repeat(64)]) {
      const url = path(id, frame, pin);
      assert.equal((await load(url, {}, env)).status, 401);
      assert.equal(
        (await load(url, { headers: { cookie: "__Host-lf=" + "a".repeat(43) } }, revoked)).status,
        401,
      );
      assert.equal((await load(url, { headers: { origin: "https://other.invalid" } })).status, 403);
    }
  }
  assert.equal(charges, 0);
  assert.equal((await load(path("usgs-naip"), {}, { ...env, LOCAL_TERRAIN: "1" })).status, 429);
  assert.equal(charges, 1);
  assert.equal(upstream.mock.callCount(), 0);
});

test("disabled, removed, malformed and unsupported windows never reach an upstream", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 502 }));
  for (const id of ["massgis-2025", "retired"]) assert.equal((await load(path(id))).status, 410);
  const url = path("usgs-naip");
  assert.equal((await load(url, { method: "POST" })).status, 405);
  for (const invalid of [
    url + "&url=other",
    url + "&west=0",
    path("usgs-naip", frame, "3"),
    path("ct-2023"),
    path("usgs-naip", { ...frame, columns: 2048 }),
    path("nc-rgbn", { ...frame, east: 557010 }),
  ])
    assert.equal((await load(invalid)).status, 400);
  assert.equal(upstream.mock.callCount(), 0);
});

test("NAIP reads intersections, validates a zoom pin and exports a locked projected TIFF", async (t) => {
  const rows = [
    feature(naip),
    feature({ ...naip, OBJECTID: 201, resolution_value: 0.3 }, { ...frame, east: 557256 }),
    feature({ ...naip, OBJECTID: 202, resolution_value: 0.3 }, { ...frame, west: 557256 }),
  ];
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    calls.push({ url: new URL(url), opts });
    return new URL(url).pathname.endsWith("/query") ? catalog(calls.length === 1 ? rows : [rows[1]]) : tiff();
  });
  const id = "usgs-naip";
  const response = await load(path(id), { headers: { cookie: "example", authorization: "private" } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  const data = await response.json();
  assert.equal(data.limited, false);
  assert.equal(data.delivery, id);
  assert.deepEqual(data.items.map((i) => i.id).sort(), [100, 201, 202]);
  assert.doesNotMatch(JSON.stringify(data), /https|download_url|OBJECTID/);
  const item = data.items.find((i) => i.id === 201);
  assert.match(item.revision, /^[a-f0-9]{64}$/);
  assert.equal(item.date, "2025-06-12");
  const zoom = { ...frame, east: 557256, columns: 256 };
  const pin = pins([item]);
  const image = await load(path(id, zoom, pin));
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("X-Imagery-Delivery"), id);
  assert.equal(image.headers.get("X-Imagery-Pins"), pin);
  assert.equal(image.headers.get("Content-Type"), "image/tiff");
  assert.deepEqual([...new Uint8Array(await image.arrayBuffer())], [73, 73, 42, 0]);
  assert.equal(calls.length, 3);
  for (const { url, opts } of calls) {
    assert.equal(url.host, "imagery.nationalmap.gov");
    assert.equal(opts.cache, "no-store");
    assert.equal(opts.redirect, "manual");
    assert.ok(opts.signal instanceof AbortSignal);
    assert.deepEqual([...new Headers(opts.headers)], []);
  }
  const [query, recheck, crop] = calls.map((c) => c.url.searchParams);
  assert.equal(query.get("spatialRel"), "esriSpatialRelIntersects");
  assert.equal(query.get("inSR"), "32617");
  assert.equal(query.get("outSR"), "32617");
  assert.equal(query.get("returnGeometry"), "true");
  assert.match(recheck.get("where"), /OBJECTID IN \(201\)/);
  for (const [k, v] of Object.entries({
    bbox: "557000,4002000,557256,4002512",
    imageSR: "32617",
    bboxSR: "32617",
    format: "tiff",
    f: "image",
    size: "256,512",
    adjustAspectRatio: "false",
    compression: "LZ77",
    pixelType: "U8",
    bandIds: "0,1,2",
    interpolation: "RSP_NearestNeighbor",
  }))
    assert.equal(crop.get(k), v, k);
  assert.deepEqual(JSON.parse(crop.get("mosaicRule")).lockRasterIds, [201]);
});

test("a changed record, footprint, id, delivery or native floor cannot reach the export", async (t) => {
  let rows = [feature(naip)];
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(new URL(url));
    return catalog(rows);
  });
  const id = "usgs-naip";
  const pin = pins((await (await load(path(id))).json()).items);
  for (rows of [
    [],
    [feature({ ...naip, OBJECTID: 101 })],
    [feature(naip), feature({ ...naip, OBJECTID: 101 })],
    [feature({ ...naip, acquisition_date: Date.UTC(2024, 5, 12) })],
    [feature({ ...naip, resolution_value: 0.6 })],
    [feature({ ...naip, download_url: naip.download_url + "1" })],
    [feature(naip, { ...frame, east: 557500 })],
  ])
    assert.equal((await load(path(id, frame, pin))).status, 409);
  rows = [feature(naip)];
  assert.equal((await load(path(id, { ...frame, columns: 1024 }, pin))).status, 409);
  rows = [feature({ ...tile, objectid: 100 })];
  assert.equal((await load(path("nc-2024", frame, pin))).status, 409);
  assert.ok(calls.every((u) => u.pathname.endsWith("/query")));
});

test("untrusted ArcGIS responses are rejected without exposing provider content", async (t) => {
  let data;
  t.mock.method(globalThis, "fetch", async () => data);
  const one = feature(naip);
  for (data of [
    catalog([one], frame, { error: { code: 500, message: "private" } }),
    catalog([one], frame, { exceededTransferLimit: true }),
    catalog([one], { epsg: 4326 }),
    catalog([{ ...one, geometry: { ...one.geometry, spatialReference: { wkid: 4326 } } }]),
    catalog([one, one]),
    catalog([{ attributes: naip }]),
    catalog([feature({ ...naip, Category: 2 })]),
    catalog([feature({ ...naip, OBJECTID: "100" })]),
    catalog([feature({ ...naip, download_url: naip.download_url + ".private" })]),
    catalog([feature({ ...naip, resolution_value: true })]),
    catalog([feature(naip, { ...frame, west: 560000, east: 561000 })]),
    catalog(Array.from({ length: 51 }, (_, i) => feature({ ...naip, OBJECTID: i + 1 }))),
    Response.json({ features: [], padding: "x".repeat(512 * 1024) }),
    new Response("private", { headers: { "Content-type": "text/html" } }),
    Response.redirect("https://example.invalid/private"),
  ]) {
    const result = await load(path("usgs-naip"));
    assert.equal(result.status, 502);
    assert.doesNotMatch(await result.text(), /private|https|download_url/);
  }
});

test("bounded discovery is repeatable and reports omitted records", async (t) => {
  const rows = Array.from({ length: 13 }, (_, i) => feature({ ...naip, OBJECTID: i + 1 }));
  t.mock.method(globalThis, "fetch", async () => catalog(rows.reverse()));
  const result = await load(path("usgs-naip"));
  assert.equal(result.headers.get("X-Imagery-Limits"), null);
  const a = await result.json();
  const b = await (await load(path("usgs-naip"))).json();
  assert.equal(a.items.length, 12);
  assert.equal(a.limited, true);
  assert.deepEqual(a, b);
});

test("NC dates come from matching exposure layers, separately from the tile year", async (t) => {
  let year;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    calls.push(url);
    if (url.pathname.includes("ImageServer")) return catalog([ncTile(year)]);
    const date = year >= 2024 ? Date.UTC(year, 1, 14) : "2/14/" + year + " 12:00:00 PM";
    return catalog([feature({ [url.searchParams.get("outFields")]: date })]);
  });
  for (year of [2020, 2021, 2022, 2023, 2024, 2025]) {
    const id = year < 2024 ? "nc-2020" : "nc-2024";
    const result = await load(path(id));
    assert.equal(result.status, 200);
    const data = await result.json();
    assert.equal(result.headers.get("X-Imagery-Limits"), null);
    assert.equal(data.items[0].year, year);
    assert.equal(data.items[0].date, null);
    assert.deepEqual(data.exposures, [{ date: year + "-02-14", rings: footprint() }]);
    assert.equal(data.limited, false);
    const url = calls.at(-1);
    assert.equal(url.host, "services.nconemap.gov");
    assert.ok(url.pathname.endsWith("/MapServer/" + (year - 2009) + "/query"));
    assert.equal(
      url.searchParams.get("outFields"),
      ["exposureda", "exposuredate", "exposuredate", "dm", "imagedate", "imagedate"][year - 2020],
    );
  }
  assert.equal(calls.length, 12);
});

test("NC display limits separate omitted tiles, unanswered years and complete empty layers", async (t) => {
  const rows = Array.from({ length: 13 }, (_, i) => ncTile(2020 + (i % 4), i + 1));
  let outage = true;
  t.mock.method(globalThis, "fetch", async (input) => {
    const { pathname } = new URL(input);
    if (pathname.includes("ImageServer")) return catalog(rows);
    if (pathname.endsWith("/14/query")) return catalog([feature({ dm: "2/14/2023" })]);
    if (outage && !pathname.endsWith("/12/query")) return new Response(null, { status: 502 });
    return catalog([]);
  });
  for (const expected of ["tiles,2020,2022", "tiles"]) {
    const response = await load(path("nc-2020"));
    assert.equal(response.headers.get("X-Imagery-Limits"), expected);
    const data = await response.json();
    assert.deepEqual(data, {
      version: 1,
      delivery: "nc-2020",
      frame,
      items: data.items,
      exposures: [{ date: "2023-02-14", rings: footprint() }],
      limited: true,
    });
    assert.equal(data.items.length, 12);
    outage = false;
  }
});

test("NC display limits stay off analysis catalogs and pinned images", async (t) => {
  const rows = Array.from({ length: 13 }, (_, i) => ncTile(2025, i + 1));
  t.mock.method(globalThis, "fetch", async (input) => {
    const { pathname, searchParams } = new URL(input);
    if (pathname.endsWith("/exportImage")) return tiff();
    if (pathname.includes("MapServer")) return catalog([]);
    return catalog(searchParams.get("where").includes(" IN ") ? [rows[0]] : rows);
  });
  const analysis = await load(path("nc-rgbn"));
  assert.equal((await analysis.json()).limited, true);
  assert.equal(analysis.headers.get("X-Imagery-Limits"), null);
  const { items } = await (await load(path("nc-2024"))).json();
  const image = await load(path("nc-2024", frame, pins([items[0]])));
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("X-Imagery-Limits"), null);
});

test("failed NC seamlines withhold the day, but refusals and cooldowns stop discovery", async (t) => {
  let seam;
  t.mock.method(globalThis, "fetch", async (url) =>
    new URL(url).pathname.includes("MapServer") ? seam : catalog([feature(tile)]),
  );
  for (seam of [
    new Response(null, { status: 502 }),
    catalog([feature({ imagedate: null })]),
    catalog([feature({ imagedate: Date.UTC(2024, 1, 4) })]),
    catalog([], frame, { exceededTransferLimit: true }),
    Response.json({ padding: "x".repeat(512 * 1024) }),
  ]) {
    const response = await load(path("nc-2024"));
    assert.equal(response.headers.get("X-Imagery-Limits"), "2025");
    const data = await response.json();
    assert.equal(data.limited, true);
    assert.equal(data.items.length, 1);
    assert.deepEqual(data.exposures, []);
  }
  for (seam of [
    new Response("private", { status: 401 }),
    catalog([], frame, { error: { code: 403 } }),
    new Response("private", { status: 502, headers: { "Retry-After": "10" } }),
  ]) {
    const result = await load(path("nc-2024"));
    assert.equal(result.status, seam.status === 502 ? 503 : 403);
    assert.equal(result.headers.get("X-Imagery-Limits"), null);
    assert.equal(result.headers.get("Retry-After"), seam.headers.get("Retry-After"));
    assert.doesNotMatch(await result.text(), /private/);
  }
});

test("a refusal inside a failed NC seam response stops before another year receives the bounds", async (t) => {
  const calls = [];
  let code;
  t.mock.method(globalThis, "fetch", async (input) => {
    const { pathname } = new URL(input);
    calls.push(pathname);
    if (pathname.includes("ImageServer")) return catalog([ncTile(2024), ncTile(2025, 2)]);
    return Response.json({ error: { code, message: "private" } }, { status: 400, headers: { "X-Private": "private" } });
  });
  for (code of [401, 403, 498, 499, 410, 429]) {
    calls.length = 0;
    const result = await load(path("nc-2024"));
    assert.equal(result.status, [410, 429].includes(code) ? code : 403);
    assert.equal(result.headers.get("Cache-Control"), "private, no-store");
    assert.equal(result.headers.get("X-Private"), null);
    assert.equal(result.headers.get("X-Imagery-Limits"), null);
    assert.doesNotMatch(await result.text(), /private/);
    assert.equal(calls.length, 2);
    assert.match(calls[1], /MapServer\/(15|16)\/query$/);
  }
});

test("NC four-band analysis requires complete adjacent footprints in one tile-date group", async (t) => {
  let rows;
  const exports = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/query")) return catalog(rows);
    exports.push(url);
    return tiff();
  });
  for (const [day, gap] of [
    [27, 0],
    [28, 1],
    [28, 0],
  ]) {
    const second = { ...tile, objectid: 2, name: "OF6i0_37_000_10589805_202502" + day + "_0310R0" };
    rows = [feature(tile, { ...frame, east: 557256 }), feature(second, { ...frame, west: 557256 + gap })];
    const data = await (await load(path("nc-rgbn"))).json();
    const result = await load(path("nc-rgbn", frame, pins(data.items.toReversed())));
    assert.equal(result.status, gap || day !== 28 ? 409 : 200);
  }
  assert.equal(exports.length, 1);
  assert.match(exports[0].pathname, /Orthoimagery_20242027_analysis\/ImageServer\/exportImage$/);
  const q = exports[0].searchParams;
  assert.equal(q.get("bandIds"), "0,1,2,3");
  assert.deepEqual(JSON.parse(q.get("mosaicRule")).lockRasterIds, [2, 1]);
  assert.equal(JSON.parse(q.get("renderingRule")).rasterFunction, "None");
});

test("terminal statuses, wrong MIME and oversized TIFFs stop the read", async (t) => {
  let reply, failOn;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    calls.push(url);
    return url.pathname.endsWith(failOn) ? reply : catalog([feature(tile)]);
  });
  const id = "nc-rgbn";
  const pin = pins((await (await load(path(id))).json()).items);
  for (failOn of ["query", "exportImage"]) {
    for (const status of [401, 403, 410, 429, 503]) {
      calls.length = 0;
      reply = new Response("private", { status, headers: { "X-Private": "private", "Retry-After": "4" } });
      const result = await load(path(id, frame, pin));
      assert.equal(result.status, status === 401 ? 403 : status);
      if (status === 429 || status === 503) assert.equal(result.headers.get("Retry-After"), "4");
      assert.equal(calls.length, failOn === "query" ? 1 : 2);
      assert.equal(result.headers.get("X-Private"), null);
      assert.doesNotMatch(await result.text(), /private/);
    }
  }
  for (reply of [
    new Response("private", { headers: { "content-type": "application/octet-stream" } }),
    new Response(new Uint8Array(5 * 1024 * 1024 + 1), { headers: { "content-type": "image/tiff" } }),
    new Response("private", { headers: { "content-type": "image/tiff", "content-length": "6000000" } }),
    new Response("private", { headers: { "content-type": "image/tiff" } }),
  ])
    assert.equal((await load(path(id, frame, pin))).status, 502);
});

function around(point) {
  const epsg = 32601 + Math.floor((point[0] + 180) / 6);
  const [x, y] = proj4("EPSG:4326", "EPSG:" + epsg, point).map(Math.round);
  return { ...frame, epsg, west: x, south: y, east: x + 512, north: y + 512 };
}

const state = { OBJECTID: 7, Name: "Private name", Category: 1, LowPS: 0.25 };
const indiana = {
  ...state,
  Image_Year: 2024,
  Collection: "Synthetic county",
  Pixel_Size: "3-inch",
  LowPS: 0.0762,
};

test("Indiana checks primary LowPS against the declared size at discovery and before export", async (t) => {
  const box = around([-86, 40]);
  const discovery = path("in-current", box);
  let row;
  let exports = 0;
  t.mock.method(globalThis, "fetch", async (input) => {
    if (new URL(input).pathname.endsWith("/query")) return catalog([feature(row, box)], box);
    exports++;
    return tiff();
  });
  const surveyFoot = 1200 / 3937;
  for (const [Pixel_Size, native, nominal] of [
    ["3-inch", 0.0762, surveyFoot / 4],
    ["6 inch", 0.1524, surveyFoot / 2],
  ]) {
    row = { ...indiana, Pixel_Size, LowPS: nominal };
    const original = await (await load(discovery)).json();
    row.LowPS = native / Math.cos((40 * Math.PI) / 180);
    const { items } = await (await load(discovery)).json();
    assert.equal(items[0].native, native);
    assert.equal((await load(path("in-current", box, pins(original.items)))).status, 409);
    const image = path("in-current", box, pins(items));
    assert.equal((await load(image)).status, 200);
    for (const conflict of [1, native / 2, native * 2, native * 1.12, native * 1.4]) {
      row.LowPS = conflict;
      const response = await load(discovery);
      assert.equal(response.status, 200, Pixel_Size + " at LowPS " + conflict);
      assert.equal(response.headers.get("X-Imagery-Conflicts"), "7");
      const data = await response.json();
      assert.deepEqual(data.items, []);
      assert.equal(data.limited, false);
      const stale = await load(image);
      assert.equal(stale.status, 409);
      assert.equal(stale.headers.get("X-Imagery-Conflicts"), null);
    }
  }
  assert.equal(exports, 2);
});

test("Indiana drops conflicts before ranking and reports only their IDs even at the tile cap", async (t) => {
  const box = around([-86, 40]);
  const url = path("in-current", box);
  const good = Array.from({ length: 13 }, (_, i) => feature({ ...indiana, OBJECTID: 100 + i }, box));
  const conflicts = [20, 3].map((OBJECTID) => feature({ ...indiana, OBJECTID, LowPS: 1 }, box));
  let rows = good.slice(0, 1);
  t.mock.method(globalThis, "fetch", async () => catalog(rows, box));
  const original = await load(url);
  assert.equal(original.headers.get("X-Imagery-Conflicts"), null);
  const neighbor = (await original.json()).items[0];
  for (const count of [1, 12, 13]) {
    rows = [...conflicts, ...good.slice(0, count)];
    const response = await load(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Imagery-Conflicts"), "3,20");
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    const data = await response.json();
    assert.deepEqual(data.items[0], neighbor);
    assert.deepEqual(
      data.items.map((item) => item.id),
      good.slice(0, Math.min(count, 12)).map((f) => f.attributes.OBJECTID),
    );
    assert.equal(data.limited, count > 12);
    assert.doesNotMatch(JSON.stringify(data), /Private name|Synthetic county|LowPS|conflict/i);
  }
  rows = Array.from({ length: 50 }, (_, i) => feature({ ...indiana, OBJECTID: 50 - i, LowPS: 1 }, box));
  const full = await load(url);
  assert.equal(full.headers.get("X-Imagery-Conflicts"), Array.from({ length: 50 }, (_, i) => i + 1).join(","));
  assert.deepEqual((await full.json()).items, []);
  rows.at(-1).attributes.Image_Year = 2025;
  const malformed = await load(url);
  assert.equal(malformed.status, 502);
  assert.equal(malformed.headers.get("X-Imagery-Conflicts"), null);
});

test("Indiana rejects malformed and duplicate primaries even when spacing conflicts", async (t) => {
  const box = around([-86, 40]);
  const conflict = { ...indiana, LowPS: 1 };
  const neighbor = feature({ ...indiana, OBJECTID: 8 }, box);
  let rows;
  t.mock.method(globalThis, "fetch", async () => catalog(rows, box));
  for (const invalid of [
    feature({ ...conflict, OBJECTID: 8 }, box),
    feature({ ...conflict, OBJECTID: 0 }, box),
    feature({ ...conflict, Category: 2 }, box),
    feature({ ...conflict, Image_Year: 2025 }, box),
    feature({ ...conflict, LowPS: 0 }, box),
    feature({ ...conflict, LowPS: null }, box),
    feature({ ...conflict, LowPS: "1" }, box),
    feature(conflict, { ...box, west: box.east + 1, east: box.east + 512 }),
    { attributes: conflict, geometry: { rings: [] } },
  ]) {
    rows = [neighbor, invalid];
    const response = await load(path("in-current", box));
    assert.equal(response.status, 502);
    assert.equal(response.headers.get("X-Imagery-Conflicts"), null);
    assert.equal(await response.text(), "");
  }
});

test("the remaining fixed profiles lock primary products and expose only supported time precision", async (t) => {
  let row, box;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    calls.push(url);
    return url.pathname.endsWith("/query") ? catalog([feature(row, box)], box) : tiff();
  });
  const ct = around([-72.65, 41.75]),
    midwest = around([-86, 40]);
  const foot = 1200 / 3937;
  for (const [id, attributes, area, host, native, year, date = null] of [
    ["ct-2023", state, ct, "cteco.uconn.edu", foot / 4, 2023],
    ["ct-2016", { ...state, LowPS: 0.0762001524 }, ct, "cteco.uconn.edu", foot / 4, 2016],
    [
      "dc-2025",
      { ...state, LowPS: 0.08 },
      around([-77.03, 38.9]),
      "imagery.dcgis.dc.gov",
      0.08,
      2025,
      "2025-03-27",
    ],
    ["ky-2022", state, around([-84.5, 38]), "kyraster.ky.gov", foot / 4, null],
    ["or-2024", { ...state, LowPS: 1 }, around([-121, 44]), "imagery.oregonexplorer.info", 0.3048, 2024],
    ["in-current", indiana, midwest, "di-ingov.img.arcgis.com", 0.0762, 2024],
    [
      "in-current",
      { ...indiana, Pixel_Size: "6 inch", LowPS: 0.1524 },
      midwest,
      "di-ingov.img.arcgis.com",
      0.1524,
      2024,
    ],
    [
      "fpac-naip",
      {
        OBJECTID: 7,
        Category: 1,
        Name: "m_3608054_sw_17_030_20250627",
        QQNAME: "3608054SW030",
        QQDATE: Date.UTC(2025, 5, 27),
      },
      frame,
      "apps.geo.fpac.usda.gov",
      0.3,
      2025,
      "2025-06-27",
    ],
  ]) {
    row = attributes;
    box = area;
    calls.length = 0;
    const r = await load(path(id, box));
    assert.equal(r.status, 200, id);
    const result = await r.json();
    assert.doesNotMatch(JSON.stringify(result), /Private name|Synthetic county|QQNAME/);
    const item = result.items[0];
    assert.deepEqual([item.id, item.native, item.year, item.date], [7, native, year, date]);
    const image = await load(path(id, box, pins(result.items)));
    assert.equal(image.status, 200);
    assert.equal(calls.length, 3);
    assert.ok(calls.every((u) => u.host === host && u.protocol === "https:"));
    assert.deepEqual(JSON.parse(calls.at(-1).searchParams.get("mosaicRule")).lockRasterIds, [7]);
  }
  for (const delta of [
    { Image_Year: 2025 },
    { Image_Year: 2026, Pixel_Size: "6 inch", LowPS: 0.1524 },
    { Pixel_Size: "3" },
    { Pixel_Size: "5-inch" },
    { Collection: "" },
    { Name: "Overview" },
  ]) {
    row = { ...indiana, ...delta };
    box = midwest;
    assert.equal((await load(path("in-current", box))).status, 502);
  }
});

test("cancelled pin checks stop before export even with a late catalog response", async (t) => {
  const controller = new AbortController();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++calls === 2) controller.abort();
    return catalog([feature(naip)]);
  });
  const pin = pins((await (await load(path("usgs-naip"))).json()).items);
  const result = await load(path("usgs-naip", frame, pin), { signal: controller.signal });
  assert.equal(calls, 2);
  assert.equal(result.ok, false);
});

test("cancelling the NC catalog during a flight lookup stops all remaining reads", async (t) => {
  const controller = new AbortController();
  const upstream = t.mock.method(globalThis, "fetch", async (input) => {
    if (new URL(input).pathname.includes("ImageServer")) return catalog([ncTile(2025), ncTile(2024, 2)]);
    controller.abort();
    return catalog([]);
  });
  const result = await load(path("nc-2024"), { signal: controller.signal });
  assert.equal(result.status, 504);
  assert.equal(result.headers.get("X-Imagery-Limits"), null);
  assert.equal(upstream.mock.callCount(), 2);
});

test("cancelling during a failed NC seam body read stops the stream and the next lookup", async (t) => {
  const controller = new AbortController();
  const cancel = t.mock.fn();
  const upstream = t.mock.method(globalThis, "fetch", async (input) => {
    if (new URL(input).pathname.includes("ImageServer")) return catalog([ncTile(2025), ncTile(2024, 2)]);
    const body = new ReadableStream({ pull: () => controller.abort(), cancel }, { highWaterMark: 0 });
    return new Response(body, { status: 400 });
  });
  const result = await load(path("nc-2024"), { signal: controller.signal });
  assert.equal(result.status, 504);
  assert.equal(cancel.mock.callCount(), 1);
  assert.equal(upstream.mock.callCount(), 2);
});

test("an optional NC exposure deadline keeps the primary catalog", async (t) => {
  const expiry = new AbortController();
  const original = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms) => (ms === 12000 ? original(ms) : expiry.signal));
  const upstream = t.mock.method(globalThis, "fetch", async (input) => {
    if (new URL(input).pathname.includes("MapServer")) {
      expiry.abort();
      return catalog([feature({ imagedate: Date.UTC(2025, 1, 14) })]);
    }
    return catalog([ncTile(2025), ncTile(2024, 2)]);
  });
  const result = await load(path("nc-2024"));
  assert.equal(result.status, 200);
  assert.equal(upstream.mock.callCount(), 2);
  assert.equal(result.headers.get("X-Imagery-Limits"), "2024,2025");
  const data = await result.json();
  assert.equal(data.limited, true);
  assert.equal(data.items[0].date, null);
  assert.deepEqual(data.exposures, []);
});

test("NC cannot combine the wrong edition, invalid tile day or inconsistent source year", async (t) => {
  let attrs;
  const provider = t.mock.method(globalThis, "fetch", async () => catalog([feature(attrs)]));
  for (attrs of [
    tile,
    { ...tile, name: tile.name.replace("20250228", "20250229") },
    { ...tile, date: Date.UTC(2024, 0, 1) },
    { ...tile, lowps: 1 },
    { ...tile, name: "Overview" },
  ]) {
    const result = await load(path(attrs === tile ? "nc-2020" : "nc-2024"));
    assert.equal(result.status, 502);
  }
  assert.equal(provider.mock.callCount(), 5);
});

test("a late ArcGIS JSON refusal keeps its meaning through the legacy image route", async (t) => {
  let failOn;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    calls.push(url);
    return url.pathname.endsWith(failOn)
      ? Response.json({ error: { code: 499, message: "private" } })
      : catalog([feature(naip)]);
  });
  for (failOn of ["query", "exportImage"]) {
    calls.length = 0;
    const result = await load(
      "http://127.0.0.1/api/us/imagery?" + new URLSearchParams({ ...frame, lat: 36, lon: -80 }),
    );
    assert.equal(result.status, 403);
    assert.doesNotMatch(await result.text(), /private/);
    assert.equal(calls.length, failOn === "query" ? 1 : 2);
  }
});
