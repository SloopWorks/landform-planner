import assert from "node:assert/strict";
import test from "node:test";
import { beginImagery } from "../landscape/imagery-session.ts";
import { defaultsAtlas } from "../landscape/atlas.ts";
import { atlasFor } from "../landscape/evidence.ts";
import { atlasLegend } from "../landscape/legend-study-atlas.ts";
import { imageryProbe } from "../landscape/imagery-inspect.ts";
import {
  atlasDates,
  atlasImagery,
  atlasImageryCredit,
  startAtlasImagery,
  syncAtlasImagery,
  imagePair,
  imageSupport,
  releaseAtlasImages,
} from "../landscape/atlas-imagery.ts";
import { areaStatus, imageDetails, imageryCaption } from "../landscape/atlas-imagery-view.ts";
import { previewArea, useArea, comparisonArea, areaBox, resetArea } from "../landscape/atlas-imagery-area.ts";

const west = [1, 1, 0, 0, 1, 1, 0, 0];
const east = west.map((v) => 1 - v);
const full = west.map(() => 1);
const image = (id, date, mask = full) => ({
  id,
  date,
  credit: "Publisher " + id,
  label: "Aerial " + id,
  product: "aerial",
  registration: "grid",
  native: 0.3,
  delivered: 1,
  rgba: Uint8ClampedArray.from(mask.flatMap((value) => [20, 80, 90, value * 255])),
});
function study(t) {
  const width = 400,
    height = 200;
  const dataset = { width, height, spacing: 1, live: true };
  const site = {
    name: "Pine",
    dataset,
    boundary: [
      [0, 0],
      [400, 0],
      [400, 200],
      [0, 200],
    ],
  };
  const frame = {
    epsg: 32617,
    west: 500000,
    south: 4002000,
    east: 500000 + width * 0.3048,
    north: 4002000 + height * 0.3048,
    columns: 4,
    rows: 2,
  };
  const controller = new AbortController();
  const context = {
    dataset,
    site,
    frame,
    signal: controller.signal,
    domestic: true,
    discovery: { requests: 32, remaining: 40 * 1024 * 1024 },
    zoom: { requests: 32, remaining: 64 * 1024 * 1024 },
  };
  const session = beginImagery(context, () => {});
  t.after(() => controller.abort());
  Object.assign(session.grid, { columns: 4, rows: 2 });
  session.items.push(image("one", "2020-01-01", west), image("two", "2025-02-01", east));
  const atlas = defaultsAtlas(false);
  atlas.lens = "field";
  atlas.id = "cdl";
  const view = { atlas, site, probe: [50, 50], maps: { mode: "atlas" } };
  return { session, view, atlas, site, context };
}

test("timeline groups tiles by day, distinguishes acquisitions, limits approximate editions to the program interval", () => {
  const days = { labels: ["2026-02-28", "2026-03-02"], index: Uint8Array.from(west.map((v) => (v ? 1 : 2))) };
  const items = [
    image("left", "2024-06-11", west),
    image("right", "2024-06-11", east),
    { ...image("strip", null), days },
    { ...image("ct", null), collection: "ct-2016", start: "2016-03-12", end: "2016-04-16" },
    { ...image("failed", "2022-04-03"), registration: "failed" },
    image("unknown", null),
    { ...image("cloud", "2021-04-03"), product: "satellite", classes: Uint8Array.from(full, () => 9) },
    { ...image("a", "2022-06-01"), product: "satellite", classes: Uint8Array.from(full, () => 5) },
    { ...image("b", "2022-06-01"), product: "satellite", classes: Uint8Array.from(full, () => 4) },
  ];
  const inside = Uint8Array.from(full);
  const entries = atlasDates(items, inside);
  assert.deepEqual(atlasDates([...items].reverse(), inside), entries);
  assert.deepEqual(
    entries.filter((x) => x.preference.collection).map((x) => x.preference.collection),
    ["ct-2016"],
  );
  assert.match(entries[0].label, /2016-03-12.*2016-04-16.*day unknown/);
  assert.deepEqual(
    entries.filter((x) => !x.preference.acquisition && x.preference.date).map((x) => x.preference.date),
    ["2022-06-01", "2024-06-11", "2026-02-28", "2026-03-02"],
  );
  assert.deepEqual(
    entries.filter((x) => x.preference.acquisition).map((x) => x.preference.acquisition),
    ["a", "b", "left", "right"],
  );
  assert.match(entries.find((x) => x.preference.acquisition === "b").label, /UTC.*b/);
  assert.equal(
    atlasDates(items, Uint8Array.from(west)).some((x) => x.preference.date === "2026-03-02"),
    false,
  );
});

test("visual swipes use the original study grid, with independent support, credits and masks", (t) => {
  const { session, view, atlas: a, site } = study(t);
  const before = JSON.stringify(a);
  const review = startAtlasImagery(a, site);
  assert.ok(review && atlasImagery(a));
  Object.assign(review, { pin: 0, index: 1, split: 50, quality: true, footprints: true });
  const [left, right] = imagePair(a);
  assert.deepEqual([...left.choice.source], [0, 0, 255, 255, 0, 0, 255, 255]);
  assert.deepEqual([...right.choice.source], [255, 255, 1, 1, 255, 255, 1, 1]);
  assert.match(imageryProbe(session.items, right.choice, 0), /No eligible/);
  assert.deepEqual(imageSupport(a), { total: 8, valid: [4, 4], common: 0 });
  assert.match(atlasImageryCredit(a), /Publisher one.*Publisher two/);
  const keys = JSON.stringify(atlasLegend(view, true, false));
  assert.match(keys, /Left.*2020-01-01.*Publisher one.*Right.*2025-02-01.*Publisher two/);
  assert.match(keys, /footprint/i);
  assert.doesNotMatch(keys, /stripes|dots/);
  assert.match(keys, /Comparison divider/);
  review.split = 0;
  assert.equal(atlasImageryCredit(a), "Publisher two");
  assert.match(JSON.stringify(atlasLegend(view, true, false)), /diagonal stripes/);
  assert.equal(
    atlasLegend(view, true, false).some((x) => /Left/.test(x.title)),
    false,
  );
  review.split = 100;
  assert.equal(atlasImageryCredit(a), "Publisher one");
  review.opacity = 0;
  assert.equal(atlasImagery(a), true);
  assert.equal(atlasImageryCredit(a), "");
  assert.doesNotMatch(JSON.stringify(atlasLegend(view, true, false)), /Publisher|footprint|divider/i);
  review.opacity = 100;
  assert.doesNotMatch(JSON.stringify(atlasLegend(view, false, false)), /Publisher|footprint|divider/i);
  assert.equal(JSON.stringify(a), before);
  for (const copy of [atlasFor(a, "export"), atlasFor(a, "offline"), structuredClone(a)]) {
    assert.equal(atlasImagery(copy), false);
    assert.deepEqual(imagePair(copy), []);
  }
  session.items.unshift(image("earlier", "2017-01-06"));
  syncAtlasImagery(a, site);
  assert.deepEqual(
    imagePair(a).map((x) => x.date.preference.date),
    ["2020-01-01", "2025-02-01"],
  );
  assert.deepEqual(imageSupport(a), { total: 8, valid: [4, 4], common: 0 });
  session.dispose();
  assert.equal(atlasImagery(a), false);
  assert.equal(atlasImageryCredit(a), "");
  assert.deepEqual(imagePair(a), []);
});

test("preview clips to the outline, rejects no support, and fixes an area independent of probe and swipe", (t) => {
  const { view, atlas: a, site } = study(t);
  const review = startAtlasImagery(a, site);
  Object.assign(review, { pin: 0, index: 1 });
  previewArea(view, 200);
  assert.equal(comparisonArea(view).area, 150 * 150);
  assert.equal(areaBox(a), undefined);
  assert.equal(useArea(view), true);
  const fixed = [-50, -50, 150, 150];
  assert.match(JSON.stringify(atlasLegend(view, true, false)), /Comparison area/);
  assert.doesNotMatch(JSON.stringify(atlasLegend(view, false, false)), /Comparison area/);
  assert.deepEqual(areaBox(a), fixed);
  assert.deepEqual(imageSupport(a), { total: 1, valid: [1, 0], common: 0 });
  view.probe = [350, 150];
  review.split = 93;
  assert.deepEqual(areaBox(a), fixed);
  assert.deepEqual(imageSupport(a), { total: 1, valid: [1, 0], common: 0 });
  view.probe = [391, 190];
  previewArea(view, 5);
  assert.equal(useArea(view), false);
  assert.match(areaStatus(view), /No sample centers/);
  view.probe = [350, 150];
  view.u = { factor: () => 0.3048, symbol: () => "m" };
  assert.match(areaStatus(view), /Preview · 2.3 m²/);
  assert.deepEqual(areaBox(a), fixed);
  view.probe = [500, 250];
  previewArea(view, 50);
  assert.equal(useArea(view), false);
  assert.equal(areaBox(atlasFor(a, "export")), undefined);
  resetArea(a);
  assert.equal(areaBox(a), undefined);
  assert.deepEqual(imageSupport(a), { total: 8, valid: [4, 4], common: 0 });
  view.probe = [280, 100];
  previewArea(view, 200);
  assert.equal(useArea(view), true);
  assert.deepEqual(imageSupport(a), { total: 4, valid: [0, 4], common: 0 });
});

test("new account, access loss or a replaced outline cannot inherit a preview or comparison", (t) => {
  const { view, atlas: a, site, context } = study(t);
  assert.ok(startAtlasImagery(a, site));
  previewArea(view, 150);
  assert.equal(useArea(view), true);
  context.denied = 410;
  syncAtlasImagery(a, site);
  assert.equal(areaBox(a), undefined);
  assert.equal(atlasImagery(a), false);
  assert.equal(atlasImageryCredit(a), "");
  assert.equal(startAtlasImagery(a, site), undefined);
  delete context.denied;
  assert.ok(startAtlasImagery(a, site));
  syncAtlasImagery(a, { ...site, boundary: site.boundary.slice() });
  assert.equal(atlasImagery(a), false);
  assert.equal(startAtlasImagery({ ...a, offline: true }, site), undefined);
});

test("one acquisition in Info selects the unique day. A replacement discards the old canvas", (t) => {
  const { session, site, atlas: a } = study(t);
  session.preference = { priority: "detail", acquisition: "two" };
  const review = startAtlasImagery(a, site);
  assert.equal(review.dates[review.index].label, "2025-02-01");
  const old = imagePair(a)[0];
  const canvas = { width: 4, height: 2 };
  old.canvas = canvas;
  review.index = 0;
  const [replacement] = imagePair(a);
  assert.deepEqual(canvas, { width: 0, height: 0 });
  assert.equal(old.canvas, undefined);
  replacement.canvas = { width: 4, height: 2 };
  releaseAtlasImages(a);
  assert.equal(replacement.canvas, undefined);
  assert.deepEqual(review.panes, []);
  assert.equal(imagePair(a).length, 1);
});

test("same-day overview fallback and only its visible side own the dots key and credit", (t) => {
  const { session, site, view, atlas: a } = study(t);
  session.items.push({ ...image("coarse", "2020-01-01"), overview: true, native: 2, delivered: 2 });
  const review = startAtlasImagery(a, site);
  review.quality = true;
  assert.deepEqual([...imagePair(a)[0].choice.fallback], east);
  const key = () => JSON.stringify(atlasLegend(view, true, false));
  assert.match(key(), /fallback · dots/i);
  assert.doesNotMatch(key(), /stripes/);
  review.pin = review.index;
  review.index = review.dates.length - 1;
  assert.doesNotMatch(key(), /dots|stripes|coarse/);
  review.split = 75;
  assert.match(key(), /Left.*dots.*coarse.*Right/);
  assert.doesNotMatch(key(), /stripes/);
});

test("the readout escapes publisher labels, IDs and credits and only links to static public references", (t) => {
  const { session, site, atlas: a, view } = study(t);
  session.items.push({ ...image("x:<tag>", "2020-01-01"), label: "<em>image</em>", credit: "<b>name</b>" });
  session.preference = { priority: "detail", acquisition: "x:<tag>" };
  const review = startAtlasImagery(a, site);
  const caption = imageryCaption(review);
  const details = imageDetails(view, review);
  assert.match(caption, /&lt;tag&gt;/);
  assert.match(details, /&lt;em&gt;image.*&lt;b&gt;name/);
  assert.doesNotMatch(caption + details, /<tag>|<em>image|<b>name|<img|<iframe/);
  const urls = [...details.matchAll(/href="([^"]+)"/g)].map((m) => new URL(m[1]));
  assert.equal(urls.length, 2);
  assert.ok(urls.every((u) => u.origin === "https://www.usgs.gov" && !u.search && !u.hash));
  assert.equal(details.match(/rel="noreferrer"/g).length, 2);
});

test("a concave study clips one temporary square into separate pieces", (t) => {
  const { site, view } = study(t);
  site.boundary = [
    [0, 0],
    [400, 0],
    [400, 200],
    [300, 200],
    [300, 75],
    [100, 75],
    [100, 200],
    [0, 200],
  ];
  view.probe = [200, 240];
  previewArea(view, 300);
  const selection = comparisonArea(view);
  assert.equal(selection.rings.length, 2);
  assert.equal(selection.area, 2 * 50 * 110);
});
