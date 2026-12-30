import assert from "node:assert/strict";
import test from "node:test";
import { loadGlobalImagery } from "../global-terrain.mjs";
import { retainedBytes } from "../landscape/imagery-window.ts";
import { canRefine } from "../landscape/project-imagery.ts";
import { feature, frame, install, tiff } from "./fixtures/sentinel-scenes.mjs";

// A real two-level TIFF. Its 1,200² true-colour base has one missing
// native cell. The 600² overview covers the whole square, as does SCL.
function pyramid(gap = true) {
  const base = Buffer.from(tiff(false, i => gap && i < 3 ? 0 : 96, 1200));
  const small = Buffer.from(tiff(false, 120, 600, {
    ModelPixelScale: [20, 20, 0], ModelTiepoint: [0, 0, 0, 0, 12000, 0],
  }));
  const dir = b => b.readUInt32BE(4);
  const end = b => dir(b) + 2 + 12 * b.readUInt16BE(dir(b));
  base.writeUInt32BE(base.length + dir(small), end(base));
  // The fixture writer emits big-endian classic TIFF. Mark Software's
  // entry as NewSubfileType=1, then relocate the strip and tag payloads.
  for (let p = dir(small) + 2; p < end(small); p += 12) {
    const tag = small.readUInt16BE(p), type = small.readUInt16BE(p + 2);
    const count = small.readUInt32BE(p + 4);
    const size = { 2:1, 3:2, 4:4, 12:8 }[type];
    assert.ok(size);
    if (tag === 305) {
      small.writeUInt16BE(254, p);
      small.writeUInt16BE(4, p + 2);
      small.writeUInt32BE(1, p + 4);
      small.writeUInt32BE(1, p + 8);
    } else if (tag === 273 || count * size > 4) {
      small.writeUInt32BE(base.length + small.readUInt32BE(p + 8), p + 8);
    }
  }
  return Uint8Array.from(Buffer.concat([base, small])).buffer;
}

const rgb = pyramid(), scl = tiff(true, 4, 1200);
const survey = { ...frame, east:12000, north:12000, columns:400, rows:400 };
const corner = { ...survey, east:100, south:11900, columns:10, rows:10 };

for (const first of ["overview", "native"]) {
  test("a native TCI gap stays local through zoom, coarser reads and outage, first " + first, async t => {
    let outage = false;
    const logs = install(t, [feature(1)], (_, mask) =>
      mask ? scl : outage ? new Response(null, { status:503 }) : rgb);
    const area = first === "overview" ? survey : corner;
    const image = await loadGlobalImagery({ frame:area });
    const { columns, rows, observations } = image.inspection;
    assert.equal(image.sampleSpacing, first === "overview" ? 20 : 10);
    assert.equal(image.coverage, first === "overview" ? 1 : .99);
    const onConflict = t.mock.fn();
    const options = {
      nativeZoom:true, textureOnly:true, scenes:image.scenes, onConflict,
      overview:{ grid:{ ...area, columns, rows }, observations },
    };
    const memory = retainedBytes(observations);
    const fine = () => loadGlobalImagery({ ...options, frame:corner, pixels:10 });
    const coarse = () => loadGlobalImagery({ ...options, frame:survey, pixels:1024 });
    const native = await fine();
    assert.equal(native.sampleSpacing, 10);
    assert.equal(native.coverage, .99);
    assert.deepEqual([...logs.displays.at(-1).slice(0, 8)], [0,0,0,0,96,96,96,255]);
    const full = await coarse();
    assert.equal(full.sampleSpacing, 20);
    assert.match(full.sample(0,0), /No clear sample/);
    assert.deepEqual([...logs.displays.at(-1).slice(0, 8)], [0,0,0,0,120,120,120,255]);
    if (first === "overview") {
      const withdraw = t.mock.fn();
      const held = { scene:image.scenes[0], support:observations[0].support, withdraw };
      const repeat = await loadGlobalImagery({
        frame:survey, planeBytes:5 * columns * rows, recheck:() => held,
      });
      assert.equal(withdraw.mock.callCount(), 0);
      assert.equal(repeat.inspection.observations[0].support, held.support,
        "reusing an unchanged overview keeps the learned native gap within budget");
    }
    outage = true;
    const fallback = await fine();
    assert.equal(fallback.coverage, .99);
    assert.match(fallback.sample(0,0), /No clear sample/);
    assert.match(fallback.sample(.15,.05), /Overview fallback/);
    assert.equal(onConflict.mock.callCount(), 0);
    assert.equal(retainedBytes(observations), memory);
    assert.equal(memory, 5 * columns * rows + image.inspection.supportBytes);
    if (first === "overview") {
      assert.equal(image.inspection.supportBytes, 1200 * 1200 / 4);
      const d = { live:true, width:12000 / .3048, height:12000 / .3048,
        aerial:image.url, aerialType:"Satellite imagery", imageryCoverage:1,
        imageryContributions:[{ date:"2024-06-01", percent:100 }],
        detailSource:{ imagerySpacing:10 / .3048, overviewImagerySpacing:20 / .3048 } };
      Object.defineProperty(d, "satelliteOverview", { value:image.inspection });
      assert.equal(canRefine(d), false, "a larger JPEG on the same decoded level gains no detail");
    }
  });
}

test("a reduced colour plane without room for its native veto retains only its own samples", async t => {
  let outage = false;
  install(t, [feature(1)], (_, mask) => mask ? scl : outage ? new Response(null, { status:503 }) : rgb);
  const planeBytes = 5 * 768 * 768;
  const image = await loadGlobalImagery({ frame:survey, planeBytes:planeBytes + 1200 * 1200 / 4 - 1 });
  const { observations, columns, rows } = image.inspection;
  assert.equal(observations[0].support, null);
  assert.deepEqual(observations[0].colorStep, [20,20]);
  assert.equal(retainedBytes(observations), planeBytes);
  assert.equal(image.coverage, 1);
  const options = {
    frame:corner, nativeZoom:true, pixels:10, textureOnly:true, scenes:image.scenes,
    overview:{ grid:{ ...survey, columns, rows }, observations },
    onConflict:() => assert.fail("a missing native sample does not contradict an overview"),
  };
  assert.equal((await loadGlobalImagery(options)).coverage, .99);
  outage = true;
  assert.equal((await loadGlobalImagery(options)).coverage, 0);
});

for (const restore of [true, false]) {
  test("a native gap " + (restore ? "restored" : "introduced") + " after a verified zoom retires the scene", async t => {
    const complete = pyramid(false);
    let data = restore ? rgb : complete;
    const logs = install(t, [feature(1)], (_, mask) => mask ? scl : data ?? new Response(null, { status:503 }));
    const image = await loadGlobalImagery({ frame:survey });
    const { columns, rows, observations } = image.inspection;
    const memory = retainedBytes(observations);
    const onConflict = t.mock.fn(() => { observations.length = 0; });
    const fine = () => loadGlobalImagery({
      frame:corner, pixels:10, nativeZoom:true, textureOnly:true, scenes:image.scenes, onConflict,
      overview:{ grid:{ ...survey, columns, rows }, observations },
    });
    const before = restore ? .99 : 1;
    assert.equal((await fine()).coverage, before);
    assert.equal((await fine()).coverage, before);
    assert.equal(retainedBytes(observations), memory);
    const paints = logs.displays.length;
    data = restore ? complete : rgb;
    await assert.rejects(fine(), { name:"AbortError" });
    assert.equal(onConflict.mock.callCount(), 1);
    assert.equal(onConflict.mock.calls[0].arguments[0], feature(1).id);
    data = undefined;
    await assert.rejects(fine());
    assert.equal(logs.displays.length, paints, "an outage cannot restore disputed pixels");
  });
}
