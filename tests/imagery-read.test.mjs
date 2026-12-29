import assert from "node:assert/strict";
import test from "node:test";
import { readCatalog, readPinnedImage } from "../landscape/imagery-read.ts";
import { imagePins } from "../shared/providers/imagery-contract.ts";

const frame = {
  epsg: 32617,
  west: 557000,
  south: 4002000,
  east: 557512,
  north: 4002512,
  columns: 512,
  rows: 512,
};
const pin = {
  id: 201,
  revision: "1".repeat(64),
  native: 0.3,
  date: "2023-06-12",
  year: 2023,
  rings: [
    [
      [557000, 4002000],
      [557000, 4002512],
      [557256, 4002512],
      [557256, 4002000],
      [557000, 4002000],
    ],
  ],
};
const delivery = "usgs-naip";
const catalog = {
  version: 1,
  delivery,
  frame,
  items: [pin],
  exposures: [],
  limited: false,
};
const signal = new AbortController().signal;
const params = () => ({ remaining: 1024 * 1024, requests: 8 });
const photo = (other = {}) =>
  new Response(Uint8Array.from([73, 73, 42, 0]), {
    headers: {
      "Content-Type": "image/tiff",
      "X-Imagery-Delivery": delivery,
      "X-Imagery-Pins": imagePins([pin]),
      ...other,
    },
  });

test("catalog and read share two starts, count streamed bytes and preserve exact pins", async (t) => {
  const budget = params();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(init.referrerPolicy, "no-referrer");
    calls.push(url);
    return url.includes("catalog") ? Response.json(catalog) : photo();
  });
  assert.deepEqual(await readCatalog(delivery, frame, signal, budget), catalog);
  const data = await readPinnedImage(delivery, frame, [pin], signal, budget);
  assert.equal(data.byteLength, 4);
  assert.equal(budget.requests, 6);
  assert.equal(
    budget.remaining,
    1024 * 1024 - JSON.stringify(catalog).length - 4,
  );
  assert.ok(calls.every((path) => path.startsWith("/api/imagery/usgs-naip/")));
  assert.equal(
    new URL(calls[1], "https://test.invalid").searchParams.get("pins"),
    imagePins([pin]),
  );
});

test("a denied read stops the next read before transport", async (t) => {
  for (const status of [401, 403, 410, 429]) {
    const budget = params();
    const fetch = t.mock.method(
      globalThis,
      "fetch",
      async () => new Response(null, { status }),
    );
    await assert.rejects(readCatalog(delivery, frame, signal, budget), {
      status,
    });
    await assert.rejects(
      readPinnedImage(delivery, frame, [pin], signal, budget),
      { status },
    );
    assert.equal(fetch.mock.callCount(), 1);
    fetch.mock.restore();
  }
});

test("a pin or delivery mismatch, unapproved destination and late completion are unusable", async (t) => {
  let response;
  const fetch = t.mock.method(globalThis, "fetch", async () => response);
  for (const value of [
    { "Content-Type": "image/jpeg" },
    { "X-Imagery-Pins": "unrelated" },
    { "X-Imagery-Delivery": "fpac-naip" },
  ]) {
    response = photo(value);
    await assert.rejects(
      readPinnedImage(delivery, frame, [pin], signal, params()),
    );
  }
  const previous = fetch.mock.callCount();
  await assert.rejects(readCatalog("massgis-2025", frame, signal, params()));
  await assert.rejects(readCatalog("ct-2023", frame, signal, params()));
  assert.equal(fetch.mock.callCount(), previous);
  const controller = new AbortController();
  const { promise, resolve } = Promise.withResolvers();
  response = promise;
  const pending = readCatalog(delivery, frame, controller.signal, params());
  controller.abort();
  resolve(Response.json(catalog));
  await assert.rejects(pending, { name: "AbortError" });
});

test("the optional NAIP record list must match the exact validated item sequence", async t => {
  const revision = "a".repeat(64);
  const next = { ...pin, id: 202 };
  const valid = "201." + revision + ",202." + revision;
  let records;
  t.mock.method(globalThis, "fetch", () => Response.json({ ...catalog, items:[pin,next] }, {
    headers: { "X-Imagery-Records":records },
  }));
  for (records of ["", "201." + revision, valid.slice(0, -1), valid + "0", valid.replace("201", "0201"),
      valid.replace("202", "201"), valid.split(",").reverse().join(","), valid.toUpperCase()]) {
    await assert.rejects(readCatalog(delivery, frame, signal, params()), /Unexpected aerial record/);
  }
  records = valid;
  const result = await readCatalog(delivery, frame, signal, params());
  assert.deepEqual([...result.records], [[201, revision], [202, revision]]);
  assert.deepEqual(result.items, [pin,next]);
});
