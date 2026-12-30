import assert from "node:assert/strict";
import test from "node:test";
import { loadGlobalImagery } from "../global-terrain.mjs";
import { beginImagery } from "../landscape/imagery-session.ts";
import { modelImage } from "../landscape/imagery-regions.ts";
import { guardProjectImage, projectImage } from "../landscape/project-imagery.ts";
import { copySurvey } from "../landscape/model.ts";
import { feature, frame, install, studyImages, tiff } from "./fixtures/sentinel-scenes.mjs";

const period = { start: "2024-06-01", end: "2024-06-01" };

async function retained(t, change) {
  let repeat = false;
  const record = feature(1);
  const logs = install(t, [record], (_, mask) => {
    if (mask) return tiff(true, i => {
      if (i === 15) return 6; // A nonuniform mask will not fit.
      if (i === 0 && repeat && change === "cloud") return 9;
      return 4;
    });
    if (repeat && (change === "cloud" || change === "outage")) return new Response(null, {status:503});
    return tiff(false, i => repeat && change === "fill" && Math.floor(i / 3) === 9 ? 0 : 120);
  });
  const image = await loadGlobalImagery({ frame, pixels:4, planeBytes:80, ...period });
  const { inspection } = image;
  assert.equal(inspection.observations[0].support, null);
  assert.equal(inspection.planeBytes + inspection.supportBytes, 80);
  assert.equal(image.coverage, 1);
  const context = studyImages(frame, inspection).context;
  const d = context.dataset;
  Object.assign(d, { aerial:image.url, aerialType:"Satellite imagery", aerialCredit:image.credit });
  const session = beginImagery(context, () => {});
  t.after(() => session.dispose());
  await session.ready();
  const guard = guardProjectImage(d);
  assert.equal(modelImage(d), image.url);
  const overview = { grid:session.grid, observations:inspection.observations };
  const read = (allowRecovery, target = frame) => loadGlobalImagery({
    frame:target, pixels:8, scenes:image.scenes, nativeZoom:true, textureOnly:true,
    overview, onConflict:context.onSceneConflict, allowRecovery,
  });
  repeat = true;
  return { d, guard, read, session, logs, record };
}

for (const route of ["display", "project", "search"]) for (const change of ["cloud", "fill"]) {
  test("a dropped native mask cannot hide a changed " + change + " center on " + route, async t => {
    const { d, guard, read, session, logs } = await retained(t, change);
    if (route === "search") await session.search("sentinel-2", period);
    else await assert.rejects(read(route === "display"), {name:"AbortError"});
    assert.equal(d.aerialClipped, true);
    assert.throws(guard, /imagery changed/);
    assert.equal(modelImage(d), undefined);
    assert.equal(copySurvey(d).aerial, undefined);
    assert.deepEqual(await projectImage(d), { image:undefined, refined:false });
    if (change === "cloud") {
      if (route !== "search") assert.equal(logs.requests.length, 4, "Stop before the unavailable TCI");
      assert.equal(session.choice.clear, 0);
    }
  });
}

for (const change of ["cloud", "fill", "same", "outage"]) {
  test("a dropped native mask preserves unrelated samples on " + change, async t => {
    const { d, guard, read, logs } = await retained(t, change);
    const crop = change === "same" || change === "outage" ? frame : { ...frame, west:40 };
    const result = await read(true, crop);
    assert.equal(logs.requests.length, 5);
    assert.equal(!!d.aerialClipped, false);
    guard();
    assert.equal(modelImage(d), d.aerial);
    assert.equal(result.coverage, change === "outage" || change === "cloud" ? 0 : 1);
  });
}

for (const change of ["mask", "color"]) {
  test("a fresh " + change + " contradiction between output samples withdraws an unretained mask", async t => {
    const area = { ...frame, east:120, north:120, columns:2, rows:2 };
    let next = false;
    // (30,90) maps to SCL cell 7 and TCI cell 39. The new grid skips both.
    install(t, [feature(1)], (_, mask) => tiff(mask, mask
      ? i => i === 35 ? 6 : next && change === "mask" && i === 7 ? 9 : 4
      : i => next && change === "color" && Math.floor(i / 3) === 39 ? 0 : 120, 12));
    const initial = await loadGlobalImagery({ frame:area, pixels:2, planeBytes:20 });
    const { observations } = initial.inspection;
    assert.equal(observations[0].support, null);
    const onConflict = t.mock.fn();
    next = true;
    await assert.rejects(loadGlobalImagery({
      frame:area, pixels:4, scenes:initial.scenes, nativeZoom:true, textureOnly:true,
      overview:{grid:area, observations}, onConflict,
    }), {name:"AbortError"});
    assert.equal(onConflict.mock.callCount(), 1);
  });
}

test("a successful repeat can restore a missing native mask without withdrawing an unchanged original", async t => {
  const { d, guard, session } = await retained(t, "same");
  const before = session.library.remainingBytes;
  const observation = session.items[0];
  assert.equal(observation.support, null);
  session.select({ priority:"recent", acquisition:observation.id });
  await session.search("sentinel-2", period);
  assert.equal(!!d.aerialClipped, false);
  guard();
  assert.equal(session.preference.acquisition, observation.id);
  assert.equal(session.choice.clear, 16);
  const supported = session.items[0];
  assert.equal(supported.rgba, observation.rgba);
  assert.equal(supported.support.classes.length, 16);
  assert.equal(before - session.library.remainingBytes, 16);
});

test("a repeated search that cannot verify the new color retains an unchanged original", async t => {
  const { d, guard, session } = await retained(t, "outage");
  const before = session.library.remainingBytes;
  await session.search("sentinel-2", period);
  assert.equal(!!d.aerialClipped, false);
  guard();
  assert.equal(session.choice.clear, 16);
  assert.equal(session.items[0].support, null);
  assert.equal(session.library.remainingBytes, before);
});

for (const route of ["display", "project", "standalone"]) for (const pixels of [7, 6]) for (const wasClear of [true, false]) {
  test("a decoded color gap on the " + route + " crop edge checks the old " + (wasClear ? "clear" : "cloudy") +
      " center with " + pixels + " new columns", async t => {
    let repeat = false;
    install(t, [feature(1)], (_, mask) => tiff(mask, mask
      ? i => !wasClear && i === 0 ? 9 : 4
      : i => repeat && i < 3 ? 0 : 120));
    const initial = await loadGlobalImagery({frame});
    const onConflict = t.mock.fn();
    repeat = true;
    // The first sampled center falls in native column 1, but the decoded
    // window spans column 0 too. Its old clear pixel was at (5,75).
    const read = loadGlobalImagery({
      frame:{...frame, west:5, east:75, north:75, south:5}, pixels,
      nativeZoom:true, textureOnly:true, scenes:initial.scenes,
      overview:{grid:frame, observations:initial.inspection.observations},
      onConflict:route === "standalone" ? undefined : onConflict, allowRecovery:route !== "project",
    });
    const abort = wasClear && route !== "standalone";
    if (abort) await assert.rejects(read, {name:"AbortError"});
    else assert.ok((await read).coverage > 0);
    assert.equal(onConflict.mock.callCount(), abort ? 1 : 0);
    assert.equal(!!initial.inspection.observations[0].support.changed, wasClear && route === "standalone");
  });
}
