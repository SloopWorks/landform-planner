import assert from "node:assert/strict";
import test from "node:test";
import worker from "../worker/index.mjs";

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

test("Earth Search and Sentinel preserve access boundaries and stop on provider refusal or cooldown", async (t) => {
  let status;
  const upstream = t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response("private", {
        status,
        headers: { "Retry-After": "18", "X-Private": "private" },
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
