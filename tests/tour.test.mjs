import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import test from "node:test";
import { tourVideo } from "../worker/tour.mjs";
import sizes from "../worker/tour-sizes.json" with { type: "json" };

test("video sizes match the deployed files and stay under the asset limit", async () => {
  for (const [path, size] of Object.entries(sizes)) {
    const source = new URL(".." + path, import.meta.url);
    assert.equal((await stat(source)).size, size);
    assert.ok(size <= 25 * 1024 * 1024);
  }
});

function send(headers = {}, method = "GET") {
  const request = new Request("https://example.org/tour/mobile.mp4", { method, headers });
  const assets = {
    fetch() {
      const body = method === "HEAD" ? null : new ReadableStream({
        start(controller) {
          for (const chunk of ["012", "3456", "789"]) controller.enqueue(new TextEncoder().encode(chunk));
          controller.close();
        }
      });
      return new Response(body, { headers: { "Content-Type": "video/mp4", ETag: '"v1"' } });
    }
  };
  return tourVideo(request, assets, 10);
}

test("video probes, seeks across chunks and suffix ranges return only the requested bytes", async t => {
  // Model the Workers length-checked pass-through stream in Node.
  const previous = globalThis.FixedLengthStream;
  t.after(() => {
    if (previous === undefined) delete globalThis.FixedLengthStream;
    else globalThis.FixedLengthStream = previous;
  });
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor(length) {
      let total = 0;
      super({
        transform(chunk, controller) { total += chunk.length; controller.enqueue(chunk); },
        flush() { assert.equal(total, length); }
      });
    }
  };
  for (const [range, expected] of [
    ["0-1", "01"], ["2-7", "234567"], ["6-", "6789"], ["-3", "789"], ["8-99", "89"], ["0-", "0123456789"]
  ]) {
    const result = await send({ Range: "bytes=" + range });
    assert.equal(result.status, 206);
    assert.equal(result.headers.get("Content-Length"), String(expected.length));
    assert.equal(result.headers.get("Content-Range"), `bytes ${expected[0]}-${expected.at(-1)}/10`);
    assert.equal(await result.text(), expected);
  }
});

test("out-of-file ranges, HEAD, stale If-Range and normal downloads", async () => {
  const rejected = await send({ Range: "bytes=10-" });
  assert.equal(rejected.status, 416);
  assert.equal(rejected.headers.get("Content-Range"), "bytes */10");
  const head = await send({}, "HEAD");
  assert.equal(head.headers.get("Accept-Ranges"), "bytes");
  assert.equal(head.headers.get("Content-Length"), "10");
  assert.equal(head.body, null);
  for (const headers of [{}, { Range: "bytes=2-4", "If-Range": '"v0"' }, { Range: "bytes=2-3,6-7" }]) {
    const result = await send(headers);
    assert.equal(result.status, 200);
    assert.equal(await result.text(), "0123456789");
  }
});
