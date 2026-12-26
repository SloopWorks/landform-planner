import test from "node:test";
import assert from "node:assert/strict";
import { flagSheet, downloadFlags } from "../landscape/ar-flags.ts";

const study = {
  site: { name: "West pasture", dataset: { width: 1500, height: 700 } },
  transform: { toGeo: (x, y) => [-80 + x / 100000, 36 - y / 100000] },
  u: { format: (n, unit, p) => Number(n.toFixed(p)) + " " + unit },
};
const a = [200, 150, 612],
  b = [300, 150, 580];

test("paired ground flags are static, private, print on separate sheets and use horizontal distance", () => {
  const html = flagSheet(study, a, b);
  assert.equal(html.match(/<main>/g).length, 2);
  assert.equal(html.match(/role="img"/g).length, 2);
  assert.match(html, /break-before:page/);
  assert.match(html, /Flag A[^<]*Observer/);
  assert.match(html, /Flag B[^<]*Sight point/);
  assert.match(html, /diagonal stripes/);
  assert.match(html, /checkerboard/);
  assert.match(html, /center the base of B/);
  assert.match(html, /No automatic recognition/);
  assert.match(html, /100 ft horizontal[^<]*90° from grid north/);
  assert.match(html, /latitude 35\.998500°[^<]*longitude -79\.998000°/);
  assert.match(html, /longitude -79\.997000°/);
  assert.match(html, /200 ft east[^<]*150 ft south/);
  assert.ok(Buffer.byteLength(html) < 9000);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /<(?:script|img|iframe|form|link)|https?:|src=|href=/i);
});

test("field labels and units stay inert, metric offsets and reverse heading are explicit", () => {
  const v = {
    ...study,
    site: { ...study.site, name: "A > B</title><script>oops()</script>" },
    u: { format: (n) => (n * 0.3048).toFixed(1) + " m" },
  };
  const html = flagSheet(v, b, a);
  assert.match(html, /A &gt; B&lt;\/title&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /30\.5 m horizontal[^<]*270° from grid north/);
  assert.match(html, /91\.4 m east/);
});

test("local-only and simulated terrain never invent WGS84 coordinates, unusable points are declined", () => {
  for (const transform of [
    null,
    { toGeo: () => [NaN, 4] },
    { toGeo: () => [181, 99] },
    {
      toGeo: () => {
        throw Error("location failure");
      },
    },
  ]) {
    const html = flagSheet({ ...study, transform }, a, b);
    assert.match(html, /Local grid only/);
    assert.doesNotMatch(html, /WGS84|NaN|location failure/);
  }
  const sample = flagSheet({ ...study, site: { name: "Sample" } }, a, b);
  assert.match(sample, /Simulated terrain/);
  assert.doesNotMatch(sample, /WGS84/);
  assert.match(flagSheet(study, a, a), /Move flags farther apart/);
  assert.throws(() => flagSheet(study, a, [1, 2, NaN]), /mapped terrain/);
});

test("the printable download uses a short-lived local URL and a fixed name", async (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "document");
  const clicked = [];
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement(tag) {
        assert.equal(tag, "a");
        return {
          click() {
            clicked.push([this.href, this.download]);
          },
        };
      },
    },
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "document", old);
    else delete globalThis.document;
  });
  let blob, released;
  t.mock.method(URL, "createObjectURL", (value) => {
    blob = value;
    return "blob:flags";
  });
  t.mock.method(URL, "revokeObjectURL", (url) => {
    released = url;
  });
  t.mock.method(globalThis, "setTimeout", (fn, delay) => {
    assert.ok(delay > 0 && delay <= 30000);
    fn();
  });
  downloadFlags(study, a, b);
  assert.equal(blob.type, "text/html;charset=utf-8");
  assert.equal(await blob.text(), flagSheet(study, a, b));
  assert.deepEqual(clicked, [["blob:flags", "landform-field-flags.html"]]);
  assert.equal(released, "blob:flags");
});
