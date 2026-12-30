import assert from "node:assert/strict";
import test from "node:test";
import worker from "../worker/index.mjs";
import { sameClaim, sentinelClaim } from "../shared/providers/sentinel-claim.ts";
import { readSentinelRecheck } from "../shared/providers/sentinel-recheck.ts";

const base = "http://127.0.0.1/api/";
const catalog = "remote/earth?bbox=150,-33,150.1,-32.9";
const dates = "&start=2024-02-29&end=2025-03-04"; // 370 days inclusive
const media = "global/sentinel/56/H/KH/2024/6/S2A_56HKH_20240627_0_L2A/SCL.tif";
const range = { Range: "bytes=0-3" };
const scene = {
  id: "S2A_56HKH_20240627_0_L2A",
  collection: "sentinel-2-l2a",
  properties: { datetime: "2024-06-27T00:06:14.703Z" },
};
const load = (path, headers, env = { LOCAL_TERRAIN: "1" }, signal) =>
  worker.fetch(new Request(base + path, { headers, signal }), env, {});

test("Earth Search uses a fixed collection and one reviewed UTC period or the original recent window", async (t) => {
  let target;
  t.mock.method(globalThis, "fetch", async (address) => {
    target = new URL(address);
    return Response.json({ features: [scene] });
  });
  for (const period of [dates, "&start=2024-06-27&end=2024-06-27", ""]) {
    const response = await load(catalog + period);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).features, [scene]);
    assert.equal(target.origin, "https://earth-search.aws.element84.com");
    assert.equal(target.pathname, "/v1/search");
    assert.equal(target.searchParams.get("collections"), "sentinel-2-l2a");
    assert.equal(target.searchParams.get("limit"), "12");
    const datetime = target.searchParams.get("datetime");
    if (!period) assert.match(datetime, /Z\/\.\.$/);
    else {
      const q = new URLSearchParams(period);
      assert.equal(datetime, q.get("start") + "T00:00:00Z/" + q.get("end") + "T23:59:59.999Z");
    }
  }
});

test("Earth Search preserves safe match counts on complete and short pages", async (t) => {
  let page;
  t.mock.method(globalThis, "fetch", async () => Response.json(page));
  for (const route of [catalog, catalog + dates]) {
    for (const numberMatched of [0, 1, 47, Number.MAX_SAFE_INTEGER]) {
      page = { features: numberMatched ? [scene] : [], numberMatched };
      const response = await load(route);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      assert.deepEqual(await response.json(), page);
    }
  }
});

test("Earth Search reports a next page without forwarding or following a pagination link", async (t) => {
  const next = { rel: "next", href: "https://example.invalid/search?token=private", body: { token: "private" } };
  let page;
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json(page));
  for (const numberMatched of [undefined, 47]) {
    page = { features: [scene], numberMatched, links: [null, next], context: { token: "private" } };
    const expected = { features: [scene], limited: true };
    if (numberMatched !== undefined) expected.numberMatched = numberMatched;
    assert.deepEqual(await (await load(catalog + dates)).json(), expected);
  }
  for (const route of ["remote/swiss?bbox=7.124,46.123,7.125,46.124", "remote/canada?lon=-110&lat=56.8"]) {
    assert.deepEqual(await (await load(route)).json(), { features: [scene] });
  }
  assert.equal(upstream.mock.callCount(), 4);
});

test("missing or malformed pagination hints leave valid Earth Search features usable", async (t) => {
  let hints;
  t.mock.method(globalThis, "fetch", async () => Response.json({ features: [scene], ...hints }));
  for (hints of [
    {},
    ...[-1, 0, 1.5, "47", null, {}, Number.MAX_SAFE_INTEGER + 1].map((numberMatched) => ({ numberMatched })),
    { links: { rel: "next" }, limited: true },
    { links: [null, { rel: "self", href: "?page=1" }, { rel: "next" }, { rel: "next", href: " " }] },
  ]) {
    assert.deepEqual(await (await load(catalog)).json(), { features: [scene] });
  }
});

test("unpaired, impossible, reversed, future or overlong windows and invalid scenes stay local", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({ features: [] }));
  for (const suffix of [
    "&start=2024-02-29",
    "&end=2025-03-04",
    dates + "&end=2025-03-04",
    dates + "&limit=32",
    dates.replace("2025-03-04", "2025-03-05"),
    dates.replace("2024-02-29", "2025-02-29"),
    dates.replace("2024-02-29", "2025-2-27"),
    dates.replace("2024-02-29", "2025-03-05"),
    "&start=2015-06-22&end=2015-06-23",
    "&start=2099-01-01&end=2099-01-02",
    "&start=2024-01-01T00:00:00Z&end=2024-03-15",
  ]) {
    assert.equal((await load(catalog + suffix)).status, 400, suffix);
  }
  assert.equal((await load("remote/swiss?bbox=7.124,46.123,7.125,46.124" + dates)).status, 400);
  for (const path of [
    media.replace("20240627", "20240631"),
    media.replaceAll("2024", "2099"),
    media.replaceAll("2024", "2014"),
    media + "?extra=1",
  ])
    assert.equal((await load(path, range)).status, 404);
  assert.equal(upstream.mock.callCount(), 0);
});

test("the reviewed catalog cannot return an extra scene, another collection or a different time", async (t) => {
  let features;
  t.mock.method(globalThis, "fetch", async () => Response.json({ features }));
  for (features of [
    Array(13).fill(scene),
    [{ ...scene, collection: "other" }],
    [{ ...scene, collection: null }],
    [{ ...scene, properties: { datetime: "2025-03-05T00:00:00Z" } }],
    [{ ...scene, properties: { datetime: "2025-02-29T00:00:00Z" } }],
    [{ ...scene, properties: { datetime: "2024-04-10" } }],
    [{}],
  ]) {
    assert.equal((await load(catalog + dates)).status, 502);
  }
});

const juneFirst = catalog + "&start=2024-06-01&end=2024-06-01";
const conflicts = "X-Sentinel-Conflicts";
const recheck = "X-Sentinel-Recheck";
function corrected(id = "S2A_56HKH_20240601_0_L2A") {
  const path = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/56/H/KH/2024/6/" + id;
  return {
    id, collection: "sentinel-2-l2a",
    properties: { datetime: "2024-06-02T00:06:14.703Z" },
    assets: { visual: { href: path + "/TCI.tif" }, scl: { href: path + "/SCL.tif" } },
  };
}

test("a reviewed Earth Search reports verified scene date conflicts only to the active hosted profile", async (t) => {
  const origin = "https://planner.invalid";
  const request = (profile = "fixture") => new Request(origin + "/api/" + juneFirst, {
    headers: { Origin: origin, Cookie: "__Host-lf=" + "a".repeat(43), "X-Landform-Profile": profile },
  });
  const env = {
    LANDFORM_INVITES: JSON.stringify([{ subject: "42", emails: [] }]),
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: "fixture", github_id: "42" }) }) }) },
    RASTER_RATE: { limit: t.mock.fn(async () => ({ success: true })) },
  };
  const a = corrected(), b = corrected("S2B_56HKH_20240601_0_L2A");
  const rows = [null, b, { ...a, id: "private" }, a, b, { ...a, properties: {} }, coherent()];
  let features;
  const upstream = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ features, links: [{ rel: "next", href: "?token=private" }] },
      { headers: { [conflicts]: scene.id, [recheck]: "private", "X-Private": "private" } }));
  for (features of [[a], rows, rows.toReversed()]) {
    const response = await worker.fetch(request(), env);
    assert.equal(response.status, 502);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(response.headers.get(conflicts), features.length === 1 ? a.id : a.id + "," + b.id);
    const claims = readSentinelRecheck(response.headers.get(recheck));
    assert.deepEqual(claims.map(c => c.id), features.length === 1 ? [] : [coherent().id]);
    assert.equal(response.headers.get("X-Private"), null);
    assert.equal(response.body, null);
  }
  for (const denied of [
    await worker.fetch(request("other"), env),
    await worker.fetch(request(), { ...env, LANDFORM_INVITES: "[]" }),
  ]) {
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get(conflicts), null);
    assert.equal(denied.headers.get(recheck), null);
  }
  assert.equal(env.RASTER_RATE.limit.mock.callCount(), 3);
  assert.equal(upstream.mock.callCount(), 3);
});

function coherent(zone = "5", month = "6", copy = 0) {
  const id = "S2A_05HKH_20240601_" + copy + "_L2A";
  const path = "s3://sentinel-cogs/sentinel-s2-l2a-cogs/" + zone + "/H/KH/2024/" + month + "/" + id;
  return {
    id, collection: "sentinel-2-l2a", geometry: { coordinates: [150.1, -32.9] },
    properties: { datetime: "2024-06-01T02:06:14.703000001+02:00", "proj:epsg": 32705,
      "proj:bbox": [0, 0, 80, 80], "eo:cloud_cover": 83, token: "private" },
    assets: {
      visual: { href: path + "/TCI.tif", nodata: 0, "proj:shape": [8, 8],
        "proj:transform": [10, 0, 0, 0, -10, 80, 0, 0, 1] },
      scl: { href: path + "/SCL.tif", nodata: 6, "proj:shape": [4, 4], "proj:transform": [20, 0, 0, 0, -20, 80] },
    },
  };
}

test("a rejected catalog preserves only checked claims for comparison, including distinct path spellings", async t => {
  let features;
  const upstream = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ features }, { headers: { [recheck]: "private", [conflicts]: scene.id } }));
  for (const [zone, month] of [["05", "06"], ["5", "6"], ["05", "6"], ["5", "06"]]) {
    const item = coherent(zone, month);
    const outside = corrected("S2B_56HKH_20240602_0_L2A");
    outside.properties["proj:epsg"] = 32756;
    features = [null, item, outside, item, corrected(), { ...item, collection: "other" }];
    const result = await load(juneFirst);
    assert.equal(result.status, 502);
    assert.equal(result.body, null);
    assert.equal(result.headers.get("Cache-Control"), "private, no-store");
    assert.equal(result.headers.get(conflicts), corrected().id);
    const header = result.headers.get(recheck);
    assert.ok(header && header.length <= 8192);
    assert.deepEqual(JSON.parse(header), [1, [item.id, "2024-06-01T00:06:14.703000001Z", zone, month, 0, 6,
      [0, 0, 80, 80], [8, 8], [10, 0, 0, 0, -10, 80, 0, 0, 1],
      [0, 0, 80, 80], [4, 4], [20, 0, 0, 0, -20, 80]]]);
    const [claim] = readSentinelRecheck(header);
    assert.ok(sameClaim(claim, sentinelClaim(item, true)));
    assert.equal(claim.cloud, 101);
  }
  features = [coherent()];
  assert.equal((await load(juneFirst)).headers.get(recheck), null);
  assert.equal(upstream.mock.callCount(), 5);
});

test("the automatic catalog cutoff still applies when a sibling fails the collection check", async t => {
  const item = coherent();
  const start = Date.parse(item.properties.datetime) + 370 * 86400000;
  const now = t.mock.method(Date, "now", () => start);
  t.mock.method(globalThis, "fetch", async () => Response.json({ features: [item, { collection: "other" }] }));
  const inPeriod = await load(catalog);
  assert.equal(inPeriod.status, 502);
  assert.ok(sameClaim(readSentinelRecheck(inPeriod.headers.get(recheck))[0], sentinelClaim(item, false)));
  now.mock.mockImplementation(() => start + 1000);
  const outside = await load(catalog);
  assert.equal(outside.status, 502);
  assert.equal(outside.headers.get(recheck), null);
});

test("malformed projection vectors and conflicting duplicates cannot supply comparison claims", async t => {
  let features;
  t.mock.method(globalThis, "fetch", async () => Response.json({ features }));
  const item = coherent();
  const badRows = [];
  for (const [field, value] of [
    ["proj:bbox", [1, 2, 3]], ["proj:shape", [1.5, 2]], ["proj:shape", null],
    ["proj:transform", [10, 0, {}, 0, -10, 80]], ["proj:transform", [10, 0, 0, 0, -10, 80, 0]],
  ]) {
    const bad = coherent();
    bad.assets.visual[field] = value;
    badRows.push([null, bad], [item, bad, null]);
  }
  for (features of [...badRows, [null, coherent("05"), item], [item, coherent("5", "06"), null]]) {
    const result = await load(juneFirst);
    assert.equal(result.status, 502);
    assert.equal(result.headers.get(conflicts), item.id);
    assert.equal(result.headers.get(recheck), null);
  }
});

test("the comparison reader rejects the whole header for invalid, duplicate or excessive rows", () => {
  const rows = Array.from({ length: 13 }, (_, i) => [
    coherent("5", "6", i).id, "2024-06-01T00:06:14.703000001Z", "5", "06",
    null, null, null, null, null, null, null, null,
  ]);
  const header = JSON.stringify([1, ...rows.slice(0, 12)]);
  assert.equal(readSentinelRecheck(header).length, 12);
  for (const value of [null, "", "{", "{}", "null", " ".repeat(8192) + header, JSON.stringify([1, ...rows]),
    JSON.stringify([2, rows[0]]), JSON.stringify([1, rows[0], rows[0]]), JSON.stringify([1, [...rows[0], "extra"]]),
    header.replace("null,null,null", "null,null,[0,0,1e999,80]")]) {
    assert.deepEqual(readSentinelRecheck(value), []);
  }
  for (const [index, value] of [
    [0, "private"], [1, "2024-06-02T00:06:14.703000001Z"], [1, "2024-06-01T00:06:14Z"],
    [2, 5], [2, "55"], [3, "6/"], [3, "07"], [4, 256], [5, -1], [6, [0, 0, 3]],
    [7, [1, 0]], [8, [10, 0, null, 0, -10, 80]], [9, "private"], [10, [4, "4"]], [11, {}],
  ]) {
    assert.deepEqual(readSentinelRecheck(JSON.stringify([1, rows[0], rows[1].with(index, value)])), []);
  }
});

test("a rejected page reports only conflicts with a valid UTC instant and reviewed asset pair", async (t) => {
  const a = corrected(), { visual, scl } = a.assets;
  let features;
  t.mock.method(globalThis, "fetch", async () => Response.json({ features }, { headers: { [conflicts]: a.id } }));
  for (features of [
    [corrected("S2A_56HKH_20240602_0_L2A")], // Consistent ID and date outside the request.
    [corrected("S2A_56HKH_20240631_0_L2A")],
    [{ ...a, id: scene.id }],
    [{ ...a, collection: "other" }],
    [{ ...a, assets: { visual } }],
    [{ ...a, assets: { visual, scl: corrected(scene.id).assets.scl } }],
    [{ ...a, assets: { visual, scl: { href: scl.href + "?token=private" } } }],
    [{ ...a, assets: { visual: { href: visual.href.replace("sentinel-cogs.", "other.") }, scl } }],
    ...["2024-06-31T00:00:00Z", "2024-06-02", "2024-06-02T00:00:00", "2099-06-02T00:00:00Z"]
      .map(datetime => [{ ...a, properties: { datetime } }]),
    Array(13).fill(a),
  ]) {
    const response = await load(juneFirst);
    assert.equal(response.status, 502);
    assert.equal(response.headers.get(conflicts), null);
    assert.equal(response.body, null);
  }
  features = Array.from({ length: 12 }, (_, i) => corrected("S2A_56HKH_20240601_" + i + "_L2A"));
  const full = await load(juneFirst);
  assert.equal(full.status, 502);
  assert.equal(full.headers.get(conflicts), features.map(row => row.id).sort().join(","));
  features = [a];
  for (const route of [catalog, catalog + dates]) {
    const response = await load(route);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get(conflicts), null);
    assert.deepEqual(await response.json(), { features });
  }
});

test("Earth Search and Sentinel preserve access boundaries and stop on provider refusal or cooldown", async (t) => {
  let status;
  const upstream = t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response("private", {
        status,
        headers: { "Retry-After": "18", "X-Private": "private", [conflicts]: scene.id, [recheck]: "private" },
      }),
  );
  for (const [route, headers] of [
    [catalog, {}],
    [catalog + dates, {}],
    [media, range],
  ]) {
    const initial = upstream.mock.callCount();
    assert.equal((await load(route, headers, {})).status, 401);
    assert.equal(upstream.mock.callCount(), initial);
    let count = initial;
    for (status of [401, 403, 410, 429, 503, 502]) {
      const result = await load(route, headers);
      assert.equal(result.status, status === 401 ? 403 : status);
      assert.equal(upstream.mock.callCount(), ++count);
      assert.equal(result.headers.get("Cache-Control"), "private, no-store");
      if (status >= 429) assert.equal(result.headers.get("Retry-After"), "18");
      assert.equal(result.headers.get("X-Private"), null);
      assert.equal(result.headers.get(conflicts), null);
      assert.equal(result.headers.get(recheck), null);
      assert.doesNotMatch(await result.text(), /private/);
    }
  }
});

test("Sentinel range length and prior cancellation are checked before returning an image", async (t) => {
  let reply;
  const upstream = t.mock.method(globalThis, "fetch", async () => reply);
  const controller = new AbortController();
  controller.abort();
  assert.notEqual((await load(media, range, undefined, controller.signal)).status, 206);
  assert.equal(upstream.mock.callCount(), 0);
  reply = new Response(new Uint8Array(5), {
    status: 206,
    headers: { "Content-Range": "bytes 0-3/8", "Content-Length": "5" },
  });
  assert.equal((await load(media, range)).status, 502);
  for (const [value, n] of [
    ["bytes 0-3/8", 3],
    ["bytes 0-3/8", 5],
    ["bytes 0-3/8", 4],
  ]) {
    reply = new Response(new Uint8Array(n), { status: 206, headers: { "Content-Range": value } });
    const response = await load(media, range);
    if (n === 4) assert.equal((await response.arrayBuffer()).byteLength, 4);
    else await assert.rejects(response.arrayBuffer());
  }
});

test("a late Sentinel response cannot survive cancellation", async (t) => {
  const controller = new AbortController();
  let cancelled = false;
  t.mock.method(globalThis, "fetch", async () => {
    controller.abort();
    return new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
      {
        status: 206,
        headers: { "Content-Range": "bytes 0-3/4" },
      },
    );
  });
  const result = await load(media, range, undefined, controller.signal);
  assert.notEqual(result.status, 206);
  assert.equal(cancelled, true);
});
