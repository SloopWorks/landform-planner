import assert from "node:assert/strict";
import test from "node:test";
import { writeArrayBuffer } from "geotiff";
import { PbfWriter } from "pbf";
import { loadCover, coverReader } from "../landscape/cover.ts";
import { readCoverRaster } from "../landscape/cover-raster.ts";
import { clipRoad, readVectors } from "../landscape/cover-vectors.ts";
import { handleCover } from "../worker/cover.ts";

const origin = "https://planner.example";
const worldPath = "/api/cover/worldcover/N36W081";
const canopyPath = "/api/cover/canopy/0320031013";
const signal = new AbortController().signal;
const request = (path, range = "bytes=0-65535") => new Request(origin + path, { headers: { Range: range } });

function partial(data, range) {
  const bytes = new Uint8Array(data);
  const [, lo, hi] = /^bytes=(\d+)-(\d+)$/.exec(range);
  const end = Math.min(bytes.length - 1, +hi);
  const body = bytes.slice(+lo, end + 1);
  return new Response(body, {
    status: 206,
    headers: {
      "Content-Range": "bytes " + lo + "-" + end + "/" + bytes.length,
      "Content-Length": body.length,
    },
  });
}

test("Worker resolves only catalog tiles and verifies exact partial responses", async () => {
  for (const [path, expected] of [
    [
      worldPath,
      "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N36W081_Map.tif",
    ],
    [
      canopyPath,
      "https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3/chm/0320031013.tif",
    ],
  ]) {
    const response = await handleCover(request(path), async (url, opt) => {
      assert.equal(url, expected);
      assert.equal(opt.redirect, "manual");
      assert.equal(opt.cache, "no-store");
      return partial([1, 2, 3], opt.headers.Range);
    });
    assert.equal(response.status, 206);
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3]);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal((await handleCover(request(path), async () => new Response("full"))).status, 502);
    assert.equal(
      (await handleCover(request(path, "bytes=1-100"), async () => partial([1, 2, 3], "bytes=0-2"))).status,
      502,
    );
  }
  let calls = 0;
  const refuse = async () => {
    calls++;
    return new Response(null, { status: 404 });
  };
  assert.equal((await handleCover(new Request(origin + canopyPath, { method: "POST" }), refuse)).status, 405);
  for (const path of [
    worldPath + "?url=x",
    worldPath + "Z",
    canopyPath + "/foo",
    canopyPath.replace("0320", "0420"),
    "/api/cover/worldcover/N37W081",
    "/api/cover/worldcover/S00W180",
    "/api/cover/worldcover/N90E180",
    "/api/cover/worldcover/N12W000",
  ]) {
    assert.equal((await handleCover(request(path), refuse)).status, 404);
  }
  for (const range of ["bytes=0-99999999", "bytes=-2", "bytes=1-2,3-4", "bytes=3-1"])
    assert.equal((await handleCover(request(worldPath, range), refuse)).status, 416);
  assert.equal(calls, 0);
});

function wgs84(values, west, north, step) {
  return writeArrayBuffer(Uint8Array.from(values), {
    width: 4,
    height: 4,
    BitsPerSample: [8],
    SampleFormat: [1],
    SamplesPerPixel: 1,
    PhotometricInterpretation: 1,
    ModelPixelScale: [step, step, 0],
    ModelTiepoint: [0, 0, 0, west, north, 0],
    GTRasterTypeGeoKey: 1,
    GTModelTypeGeoKey: 2,
    GeographicTypeGeoKey: 4326,
  });
}

function square(side, toGeo) {
  return {
    left: 0,
    top: 0,
    width: side,
    height: side,
    toGeo,
    boundary: [
      [0, 0],
      [side, 0],
      [side, side],
      [0, side],
    ],
  };
}

test("WorldCover samples registered class codes, preserving gaps without interpolating class IDs", async (t) => {
  const bytes = wgs84(Array(4).fill([10, 95, 40, 51]).flat(), -81, 39, 0.1);
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, opt) => {
    requests.push(String(url));
    return partial(bytes, opt.headers.Range);
  });
  const frame = square(130, (x, y) => [-81 + (x / 130) * 0.4, 39 - (y / 130) * 0.4]);
  const { grid, coverage } = await readCoverRaster("worldcover", frame, signal);
  assert.deepEqual([...grid.values], Array(4).fill([10, 95, 40, 0]).flat());
  assert.deepEqual(requests, [worldPath]);
  assert.equal(coverage, 0.75);
});

test("HiHydroSoil keeps four group codes and leaves nodata unknown", async (t) => {
  const bytes = wgs84([1, 2, 3, 4, 255, 0, ...Array(10).fill(2)], 10, 10, 0.1);
  t.mock.method(globalThis, "fetch", async (url, opt) => partial(bytes, opt.headers.Range));
  const frame = square(3200, (x, y) => [10 + (x / 3200) * 0.4, 10 - (y / 3200) * 0.4]);
  const { grid } = await readCoverRaster("soil", frame, signal);
  assert.deepEqual([...grid.values].slice(0, 6), [1, 2, 3, 4, 0, 0]);
});

test("CHMv2 distinguishes masked cells from valid zero and converts meters to feet", async (t) => {
  // Synthetic 4 × 4 GDAL GeoTIFF in EPSG:3857. Each row contains 0, 33, 10, 150 m
  // and an internal one-bit mask excludes the second column. Origin (1000, -1000).
  const bytes = Buffer.from(
    "SUkqAAgAAAAPAAABAwABAAAABAAAAAEBAwABAAAABAAAAAIBAwABAAAACAAAAAMBAwABAAAAAQAAAAYBAwABAAAAAQAAABEBBAABAAAAawEAABUBAwABAAAAAQAAABYBAwABAAAABAAAABcBBAABAAAAEAAAABwBAwABAAAAAQAAAFMBAwABAAAAAQAAAA6DDAADAAAAwgAAAIKEDAAGAAAA2gAAAK+HAwAgAAAACgEAALGHAgAhAAAASgEAAHwBAAAAAAAAAADwPwAAAAAAAPA/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAECPQAAAAAAAQI/AAAAAAAAAAAABAAEAAAAHAAAEAAABAAEAAQQAAAEAAQACBLGHGQAAAAEIsYcHABkABggAAAEAjiMADAAAAQARDwQMAAABACkjV0dTIDg0IC8gUHNldWRvLU1lcmNhdG9yfFdHUyA4NHwAACEKlgAhCpYAIQqWACEKlgANAP4ABAABAAAABAAAAAABAwABAAAABAAAAAEBAwABAAAABAAAAAIBAwABAAAAAQAAAAMBAwABAAAACAAAAAYBAwABAAAABAAAABEBBAABAAAAHgIAABUBAwABAAAAAQAAABYBAwABAAAABAAAABcBBAABAAAADAAAABwBAwABAAAAAQAAAD0BAwABAAAAAQAAAFMBAwABAAAAAQAAAAAAAAB4nNuwYcMGAAbkAsE=",
    "base64",
  );
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, opt) => {
    requests.push(String(url));
    return partial(bytes, opt.headers.Range);
  });
  const frame = square(13, (x, y) => [
    (((1000 + (x * 4) / 13) / 6378137) * 180) / Math.PI,
    (-Math.atan(Math.sinh((1000 + (y * 4) / 13) / 6378137)) * 180) / Math.PI,
  ]);
  const { grid, coverage } = await readCoverRaster("canopy", frame, signal);
  assert.deepEqual(requests, ["/api/cover/canopy/3000000000"]);
  assert.equal(coverage, 0.5);
  for (let row = 0; row < 4; row++) {
    const [zero, gap, tree, invalid] = grid.values.slice(row * 4, row * 4 + 4);
    assert.equal(zero, 0);
    assert(Number.isNaN(gap));
    assert(Math.abs(tree - 10 / 0.3048) < 0.001);
    assert(Number.isNaN(invalid));
  }
});

test("Partial raster coverage survives missing neighboring tiles and unrelated failures", async (t) => {
  const bytes = wgs84(Array(16).fill(30), -81, 39, 0.1);
  t.mock.method(globalThis, "fetch", async (url, opt) =>
    url === worldPath ? partial(bytes, opt.headers.Range) : new Response(null, { status: 404 }),
  );
  const frame = square(130, (x, y) => [-81.2 + (x / 130) * 0.4, 39 - (y / 130) * 0.4]);
  const result = await loadCover(frame, signal);
  assert.deepEqual([...result.classes.values], Array(4).fill([0, 0, 30, 30]).flat());
  assert.equal(result.canopy, undefined);
  assert.deepEqual(result.roads, []);
  assert(result.notes.some((n) => n.includes("gaps")));
  const c = new AbortController();
  c.abort();
  await assert.rejects(loadCover(frame, c.signal), { name: "AbortError" });
});

test("Road clipping keeps concave gaps, joins interior segments and respects holes", () => {
  const poly = [
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [7, 10],
      [7, 4],
      [5, 4],
      [5, 10],
      [0, 10],
    ],
    [
      [1, 5],
      [3, 5],
      [3, 8],
      [1, 8],
    ],
  ];
  const roads = clipRoad(
    [
      [-1, 6],
      [4, 6],
      [11, 6],
    ],
    poly,
  );
  assert.deepEqual(roads, [
    [
      [0, 6],
      [1, 6],
    ],
    [
      [3, 6],
      [4, 6],
      [5, 6],
    ],
    [
      [7, 6],
      [10, 6],
    ],
  ]);
});

function vectorFixture() {
  const pbf = new PbfWriter();
  for (const [name, key, value] of [
    ["building", "render_height", 6],
    ["transportation", "class", "minor"],
    ["landuse", "class", "parking"],
    ["water", "class", "lake"],
  ]) {
    const road = name === "transportation";
    pbf.writeMessage(
      3,
      (_, layer) => {
        layer.writeVarintField(15, 2);
        layer.writeStringField(1, name);
        layer.writeVarintField(5, 4096);
        layer.writeStringField(3, key);
        layer.writeMessage(
          4,
          (_, v) => (typeof value === "number" ? v.writeVarintField(4, value) : v.writeStringField(1, value)),
          null,
        );
        layer.writeMessage(
          2,
          (_, feature) => {
            feature.writePackedVarint(2, [0, 0]);
            feature.writeVarintField(3, road ? 2 : 3);
            feature.writePackedVarint(
              4,
              road ? [9, 0, 400, 10, 600, 0] : [9, 100, 100, 26, 400, 0, 0, 400, 399, 0, 15],
            );
          },
          null,
        );
      },
      null,
    );
  }
  return pbf.finish();
}
const tileFrame = {
  ...square(200, (x, y) => [
    ((x + 100) / 4096 / 16384) * 360,
    (-Math.atan(Math.sinh(((y + 100) / 4096 / 16384) * 2 * Math.PI)) * 180) / Math.PI,
  ]),
  toLocal: (x, y) => [
    (x / 360) * 16384 * 4096 - 100,
    (-Math.asinh(Math.tan((y * Math.PI) / 180)) / (2 * Math.PI)) * 16384 * 4096 - 100,
  ],
};
test("OpenFreeMap clip uses projected study boundary and labels illustrative heights", async (t) => {
  const version = "https://tiles.openfreemap.org/planet/20260901_020000_pt";
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(String(url));
    return url.endsWith("planet")
      ? Response.json({ tiles: [version + "/{z}/{x}/{y}.pbf"] })
      : new Response(vectorFixture());
  });
  const out = await readVectors(tileFrame, signal);
  assert.deepEqual(calls, [
    "/api/remote/planet",
    "/api/remote/planet?version=20260901_020000_pt&x=8192&y=8192",
  ]);
  assert.equal(out.buildings.length, 1);
  assert.equal(out.buildings[0].estimated, true);
  assert.equal(out.buildings[0].heightFt, 6 / 0.3048);
  assert.equal(out.parking.length, 1);
  assert.equal(out.water.length, 1);
  assert.equal(out.roads.length, 1);
  assert.deepEqual(
    out.roads[0].points.map((p) => p.map(Math.round)),
    [
      [0, 100],
      [200, 100],
    ],
  );
  for (const [x, y] of out.buildings[0].rings[0]) {
    assert(x >= 0 && y >= 0 && x <= 150.01 && y <= 150.01);
  }
});

test("TileJSON cannot cause requests to a third party or oversize a map job", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url);
    return Response.json({ tiles: ["https://other.example/planet/{z}/{x}/{y}.pbf"] });
  });
  await assert.rejects(readVectors(tileFrame, signal), /Unsupported map catalog/);
  await assert.rejects(
    readVectors({ ...tileFrame, toGeo: (x, y) => [x / 100, -y / 100] }, signal),
    /smaller/,
  );
  assert.equal(calls.length, 1);
});

test("publish usable cover before an optional stall, then retry only failed components", async (t) => {
  const bytes = wgs84(Array(16).fill(30), -81, 39, 0.1);
  const frame = square(130, (x, y) => [-80.998 + (x / 130) * 0.002, 38.998 - (y / 130) * 0.002]);
  frame.toLocal = (lon, lat) => [(lon + 80.998) * 65000, (38.998 - lat) * 65000];
  const delayed = Promise.withResolvers();
  let classCount = 0,
    planetCount = 0;
  t.mock.method(globalThis, "fetch", async (path, options) => {
    if (path === worldPath) {
      classCount++;
      return partial(bytes, options.headers.Range);
    }
    if (path === "/api/remote/planet") {
      planetCount++;
      return delayed.promise;
    }
    // A temporary canopy outage is retryable. A catalog-confirmed missing
    // tile is covered separately below.
    return new Response(null, { status: 503 });
  });
  const read = coverReader(frame);
  const jobs = read(signal);
  assert.equal(jobs.length, 3);
  const first = await jobs[0];
  assert.ok(first.classes);
  assert.equal(first.classes.values[0], 30);
  delayed.resolve(new Response(null, { status: 404 }));
  await Promise.all(jobs);
  const retry = read(signal);
  assert.equal(retry.length, 2);
  const results = await Promise.all(retry);
  assert.equal(classCount, 1);
  assert.equal(planetCount, 2);
  assert.equal(results[1].classes, first.classes);
  assert.equal(results[1].sources.filter((s) => s.label === "ESA WorldCover").length, 1);
});

async function finish(read, active = signal) {
  const snapshots = [];
  await Promise.all(read(active).map((job) => job.then((cover) => snapshots.push(cover))));
  return snapshots.at(-1);
}

test("manual retry fills a failed tile without repeating successful or masked samples", async (t) => {
  const frame = square(130, (x, y) => [-81.2 + x / 325, 39 - y / 325]);
  const west = wgs84(Array(4).fill([0, 0, 30, 30]).flat(), -81.4, 39, 0.1);
  const east = wgs84(Array(4).fill([10, 0, 0, 0]).flat(), -81, 39, 0.1);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path, opt) => {
    if (!path.startsWith("/api/cover/worldcover/")) return new Response(null, { status: 404 });
    calls.push(path);
    if (path === worldPath && calls.length === 2) return new Response(null, { status: 503 });
    return partial(path === worldPath ? east : west, opt.headers.Range);
  });
  const read = coverReader(frame);
  const before = await finish(read);
  assert.deepEqual([...before.classes.values], Array(4).fill([30, 30, 0, 0]).flat());
  assert.match(before.notes.join(" "), /WorldCover.*retry/i);
  const after = await finish(read);
  assert.deepEqual([...after.classes.values], Array(4).fill([30, 30, 10, 0]).flat());
  assert.deepEqual([...before.classes.values], Array(4).fill([30, 30, 0, 0]).flat());
  assert.match(after.notes.join(" "), /WorldCover has gaps/);
  await finish(read);
  assert.deepEqual(calls, ["/api/cover/worldcover/N36W084", worldPath, worldPath]);
});

test("a 404 coastal gap is not a failed read and a soil throttle reaches the caller", async (t) => {
  const frame = square(130, (x, y) => [-81.2 + x / 325, 39 - y / 325]);
  const west = wgs84(Array(16).fill(30), -81.4, 39, 0.1);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (path, opt) => {
    if (path === "/api/remote/hihydro")
      return new Response(null, { status: 429, headers: { "Retry-After": "90" } });
    if (path.startsWith("/api/cover/worldcover/")) {
      calls++;
      if (path !== worldPath) return partial(west, opt.headers.Range);
    }
    return new Response(null, { status: 404 });
  });
  const read = coverReader(frame);
  await finish(read);
  await finish(read);
  assert.equal(calls, 2);
  await assert.rejects(
    readCoverRaster("soil", frame, signal),
    (e) => e.reason === "throttled" && e.retryAt > Date.now(),
  );
});

const mapStrip = {
  ...tileFrame,
  width: 8450,
  boundary: [
    [0, 0],
    [8450, 0],
    [8450, 200],
    [0, 200],
  ],
};
const planet = () =>
  Response.json({ tiles: ["https://tiles.openfreemap.org/planet/20260901_020000_pt/{z}/{x}/{y}.pbf"] });

test("vector retry reuses the catalog edition, preserves order and pauses on a throttle", async (t) => {
  const calls = [];
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (path) => {
    if (!path.startsWith("/api/remote/planet")) return new Response(null, { status: 404 });
    const x = new URL(path, origin).searchParams.get("x");
    calls.push(x);
    if (!x) return planet();
    if (x === "8193" && calls.length === 3)
      return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
    return new Response(vectorFixture());
  });
  const read = coverReader(mapStrip);
  const before = await finish(read);
  assert.equal(before.roads.length, 1);
  assert.deepEqual(calls, [null, "8192", "8193"]);
  const delays = [];
  await Promise.all(read(signal, (until) => delays.push(until)));
  assert.deepEqual(delays, [now + 60000]);
  assert.deepEqual(calls, [null, "8192", "8193"]);
  now += 61000;
  const after = await finish(read);
  assert.deepEqual(calls, [null, "8192", "8193", "8193", "8194"]);
  assert.equal(after.roads.length, 3);
  assert.equal(before.roads.length, 1);
  assert.equal(after.roads[0], before.roads[0]);
  assert.equal(after.sources.filter((s) => s.label === "OpenFreeMap").length, 1);
  assert.equal(after.retry, undefined);
});

test("interrupted vector retry cannot publish a late tile or duplicate earlier successes", async (t) => {
  const gate = Promise.withResolvers(),
    started = Promise.withResolvers();
  const calls = [];
  let attempt = 0;
  t.mock.method(globalThis, "fetch", async (path) => {
    if (!path.startsWith("/api/remote/planet")) return new Response(null, { status: 404 });
    const x = new URL(path, origin).searchParams.get("x");
    calls.push(x);
    if (!x) return planet();
    if (x === "8193") {
      attempt++;
      if (attempt === 1) return new Response(null, { status: 503 });
      if (attempt === 2) {
        started.resolve();
        await gate.promise;
      }
    }
    return new Response(vectorFixture());
  });
  const read = coverReader(mapStrip);
  const first = await finish(read);
  assert.equal(first.roads.length, 2);
  assert.match(first.notes.join(" "), /retry/i);
  const controller = new AbortController();
  const pending = finish(read, controller.signal);
  await started.promise;
  controller.abort();
  gate.resolve();
  await assert.rejects(pending, { name: "AbortError" });
  const after = await finish(read);
  assert.equal(after.roads.length, 3);
  assert.equal(first.roads[0], after.roads[0]);
  assert.equal(first.roads[1], after.roads[2]);
  assert.deepEqual(calls, [null, "8192", "8193", "8194", "8193", "8193"]);
});

test("a deadline followed by a raster throttle preserves adjacent values until recovery", async (t) => {
  const frame = square(130, (x, y) => [-81.2 + x / 325, 39 - y / 325]);
  const west = wgs84(Array(16).fill(30), -81.4, 39, 0.1);
  const east = wgs84(Array(16).fill(10), -81, 39, 0.1);
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  let now = Date.now(),
    first = true;
  t.mock.method(Date, "now", () => now);
  t.mock.method(AbortSignal, "timeout", (ms) => {
    if (ms !== 28000 || !first) return timeout(ms);
    first = false;
    return deadline.signal;
  });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path, opt) => {
    if (!path.startsWith("/api/cover/worldcover/")) return new Response(null, { status: 404 });
    calls.push(path);
    if (path !== worldPath) return partial(west, opt.headers.Range);
    if (calls.length === 2) {
      deadline.abort(new DOMException("Deadline reached", "TimeoutError"));
      opt.signal.throwIfAborted();
    }
    if (calls.length === 3) return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
    return partial(east, opt.headers.Range);
  });
  const read = coverReader(frame);
  const before = await finish(read);
  assert.deepEqual([...before.classes.values], Array(4).fill([30, 30, 0, 0]).flat());
  const limited = await finish(read);
  assert.match(limited.notes.join(" "), /Retry after/);
  await finish(read);
  assert.equal(calls.length, 3);
  now += 61000;
  const after = await finish(read);
  assert.deepEqual([...after.classes.values], Array(4).fill([30, 30, 10, 10]).flat());
  assert.deepEqual(calls, ["/api/cover/worldcover/N36W084", worldPath, worldPath, worldPath]);
});
