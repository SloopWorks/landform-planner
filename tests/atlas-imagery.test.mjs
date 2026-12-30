import assert from "node:assert/strict";
import test from "node:test";
import { beginImagery } from "../landscape/imagery-session.ts";
import { defaultsAtlas } from "../landscape/atlas.ts";
import { atlasFor } from "../landscape/evidence.ts";
import { atlasLegend } from "../landscape/legend-study-atlas.ts";
import { composePixels, imageryProbe } from "../landscape/imagery-inspect.ts";
import {
  atlasDates,
  atlasImagery,
  atlasImageryCredit,
  startAtlasImagery,
  syncAtlasImagery,
  imageAt,
  imagePair,
  imagePasses,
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

test("one collection can contain several year-only editions and separate catalog dates", (t) => {
  const { session, site, atlas } = study(t);
  const annual = (id, year, mask) => ({
    ...image(id, null, mask), collection: "regional", label: "Regional · 2024–27",
    start: year + "-01-01", end: year + "-12-31",
  });
  const items = [
    annual("earlier west", 2025, west),
    annual("earlier east", 2025, east),
    annual("later west", 2026, west),
    { ...image("tile", null, east), collection: "regional", recordDate: "2026-01-01" },
  ];
  const mask = Uint8Array.from(full);
  assert.equal(atlasDates(items.slice(0, 3), mask).length, 2, "the two years remain distinct");
  session.items.splice(0, session.items.length, ...items);
  session.preference = { priority: "detail", acquisition: "later west" };
  const review = startAtlasImagery(atlas, site);
  assert.equal(review?.dates.length, 3);
  assert.deepEqual(atlasDates([...items].reverse(), mask), review.dates);
  assert.match(review.dates[review.index].label, /2026-01-01 to 2026-12-31 · day unknown/);
  assert.match(review.dates[0].label, /2025-01-01 to 2025-12-31 · day unknown/);
  review.pin = 0;
  assert.match(imageryCaption(review), /2025 · day unknown.*2026 · day unknown/);
  const [left, right] = imagePair(atlas);
  assert.deepEqual(left.choice.selected, [4, 4, 0, 0]);
  assert.deepEqual(right.choice.selected, [0, 0, 4, 0]);
  assert.deepEqual(imageSupport(atlas), { total: 8, valid: [8, 4], common: 4 });
  assert.match(imageAt(review, right, [350, 50]), /No eligible/);
  review.index = review.dates.findIndex((d) => d.label.startsWith("Tile date 2026-01-01"));
  assert.ok(review.index > 0);
  assert.match(imageryCaption(review), /Tile date 2026-01-01/);
  assert.deepEqual(imagePair(atlas)[1].choice.selected, [0, 0, 0, 4]);
  session.items.pop();
  syncAtlasImagery(atlas, site);
  assert.equal(atlasImagery(atlas), false, "a withdrawn tile date cannot transfer to its year");
});

test("a partially mapped flight separates unassigned centers from known days and invalid codes", (t) => {
  const { session, site, atlas } = study(t);
  const date = "2025-04-04";
  const tile = {
    ...image("mixed", null, [1, 1, 1, 0, 1, 1, 1, 0]),
    collection: "nc-2024", start: "2025-01-01", end: "2025-12-31",
    days: { labels: [date], index: Uint8Array.of(1, 1, 0, 0, 1, 1, 2, 0) },
  };
  session.items.splice(0, session.items.length, tile);
  session.preference = { priority: "detail", date };
  const review = startAtlasImagery(atlas, site);
  assert.equal(review.dates.length, 2);
  assert.equal(review.index, 1);
  assert.match(review.dates[0].label, /2025-01-01 to 2025-12-31 · day unknown/);
  review.pin = 0;
  const [interval, day] = imagePair(atlas);
  assert.deepEqual([...interval.choice.source], [255, 255, 0, 255, 255, 255, 255, 255]);
  assert.deepEqual([...day.choice.source], [0, 0, 255, 255, 0, 0, 255, 255]);
  assert.deepEqual(imageSupport(atlas), { total: 8, valid: [1, 4], common: 0 });
  assert.match(imageAt(review, interval, [250, 50]), /Exposure day unknown/);
  assert.deepEqual(atlasDates([tile], Uint8Array.from(west)), [review.dates[1]]);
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

test("imagery coverage keeps single centers and single gaps distinct from empty and full areas", (t) => {
  const { session, site, atlas, view } = study(t);
  Object.assign(session.grid, { columns: 100, rows: 100 });
  const all = Array(10_000).fill(1);
  session.items.splice(0, session.items.length,
    image("one", "2023-01-01", all.map((_, i) => Number(i === 0))),
    image("almost", "2024-01-01", all.with(-1, 0)),
    image("full", "2025-01-01", all));
  const review = startAtlasImagery(atlas, site);
  Object.assign(review, { pin: 0, index: 1 });
  const sparse = imageDetails(view, review);
  assert.match(sparse, /Left<\/dt><dd>1 of 10,000 · &lt;0\.1%/);
  assert.match(sparse, /Right<\/dt><dd>9,999 of 10,000 · &gt;99\.9%/);
  assert.match(sparse, /Both<\/dt><dd>1 of 10,000 · &lt;0\.1%/);
  Object.assign(review, { pin: 1, index: 2 });
  const dense = imageDetails(view, review);
  assert.match(dense, /Both<\/dt><dd>9,999 of 10,000 · &gt;99\.9%/);
  assert.match(dense, /Right<\/dt><dd>10,000 of 10,000 · 100%/);
});

test("a painted edge strip keeps its acquisition, probe, credit and sampling without adding centers", (t) => {
  const { session, site, atlas: a, view } = study(t);
  site.boundary = [[0, 0], [340, 0], [340, 200], [0, 200]];
  const strip = [0, 0, 0, 1, 0, 0, 0, 1];
  const date = "2026-01-01";
  const b = image("B", date, strip);
  b.rgba[3 * 4] = 210;
  session.items.splice(0, session.items.length,
    image("A", date, strip.map((v) => 1 - v)), b, image("older", "2020-01-01"));
  session.preference = { priority: "detail", date };
  const review = startAtlasImagery(a, site);
  const [pane] = imagePair(a);
  view.probe = [320, 50];
  assert.match(imageAt(review, pane, view.probe), /Aerial B/);
  assert.deepEqual([...composePixels(session.items, pane.choice).slice(12, 16)], [210, 80, 90, 255]);
  assert.deepEqual(pane.choice.selected, [6, 0, 0]);
  assert.deepEqual(imageSupport(a), { total: 6, valid: [6], common: 6 });
  assert.equal(atlasImageryCredit(a), "Publisher A · Publisher B");
  const sampling = () => imageDetails(view, review).split('data-section="pa-image-sources"')[1];
  assert.match(sampling(), /Publisher A.*Publisher B/s);
  assert.doesNotMatch(sampling(), /Publisher older/);
  assert.match(JSON.stringify(atlasLegend(view, true, false)), /Publisher B/);
  const onlyB = review.dates.findIndex((d) => d.preference.acquisition === "B");
  assert.ok(onlyB >= 0);
  Object.assign(review, { pin: review.index, index: 0, split: 88 });
  assert.equal(atlasImageryCredit(a), "Publisher A · Publisher older");
  assert.doesNotMatch(sampling(), /Publisher B/);
  review.split = 89;
  assert.equal(atlasImageryCredit(a), "Publisher A · Publisher B · Publisher older");
  assert.match(sampling(), /Publisher B/);
  assert.equal(imagePair(a)[0], pane);
  review.split = 0;
  assert.equal(atlasImageryCredit(a), "Publisher older");
  assert.doesNotMatch(sampling(), /Publisher [AB]/);
  assert.match(imageDetails(view, review), /Aerial B/);
  review.split = 100;
  assert.equal(atlasImageryCredit(a), "Publisher A · Publisher B");
  assert.doesNotMatch(sampling(), /Publisher older/);
  review.opacity = 0;
  assert.equal(atlasImageryCredit(a), "");
  assert.doesNotMatch(sampling(), /Publisher/);
  assert.deepEqual(imageSupport(a), { total: 6, valid: [6, 6], common: 6 });
  Object.assign(review, { opacity: 100, pin: -1, index: onlyB });
  assert.equal(atlasImageryCredit(a), "Publisher B");
  assert.deepEqual(imageSupport(a), { total: 6, valid: [0], common: 0 });
  assert.match(imageDetails(view, review), /Image<\/dt><dd>0 of 6 · 0%/);
  assert.match(imageAt(review, imagePair(a)[0], [250, 50]), /No eligible/);
});

test("a concave outline clips both sides before divider, fallback and gap attribution", (t) => {
  // The two cut cells can have their centers outside or inside the field.
  for (const [edge, total, covered] of [[120, 6, 6], [160, 8, 7]]) {
    const { session, site, atlas: a, view } = study(t);
    site.boundary = [
      [0, 0], [400, 0], [400, 200], [400 - edge, 200], [400 - edge, 100], [edge, 100], [edge, 200], [0, 200],
    ];
    const date = "2026-01-01";
    session.items.splice(0, session.items.length,
      image("fine", date, [1, 1, 1, 1, 1, 0, 0, 1]),
      { ...image("coarse", date, [0, 0, 0, 0, 0, 1, 0, 0]), native: 2 });
    const review = startAtlasImagery(a, site);
    Object.assign(review, { pin: 0, quality: true });
    const pass = (split, i) => {
      review.split = split;
      return imagePasses(a)[i];
    };
    assert.deepEqual(imageSupport(a), { total, valid: [covered, covered], common: covered });
    const percent = edge / 4;
    assert.equal(pass(percent - 1, 1).fallback, true);
    assert.equal(pass(percent, 1).fallback, false);
    assert.equal(pass(percent, 1).sources.some((s) => s.id === "coarse"), false);
    assert.equal(pass(100 - percent, 0).gap, false);
    assert.equal(pass(101 - percent, 0).gap, true);
    assert.match(JSON.stringify(atlasLegend(view, true, false)), /dots.*stripes|stripes.*dots/);
  }
});

test("a narrow diagonal flight can cross a cell between centers and corners, but mere contact contributes nothing", (t) => {
  const { session, site, atlas: a, view } = study(t);
  site.boundary = [[0, 25], [400, 125], [400, 130], [0, 30]];
  const labels = ["2026-03-01", "2026-03-02", "2026-03-03"];
  session.items.splice(0, session.items.length,
    { ...image("line", null), days: { labels, index: Uint8Array.of(1, 1, 1, 3, 3, 3, 2, 2) } },
    image("touch", "2025-01-01", [0, 0, 0, 1, 0, 0, 0, 0]));
  const review = startAtlasImagery(a, site);
  assert.deepEqual(review?.dates.map((entry) => entry.preference.date), labels.slice(0, 2));
  Object.assign(review, { pin: 1, index: 0, split: 70 });
  const [bottom, top] = imagePair(a);
  assert.deepEqual(imageSupport(a), { total: 0, valid: [0, 0], common: 0 });
  assert.match(imageDetails(view, review), /No sample centers/);
  assert.match(imageAt(review, top, [290, 99]), /2026-03-01/);
  assert.match(imageAt(review, bottom, [290, 101]), /2026-03-02/);
  assert.deepEqual(imagePasses(a).map((p) => p.sources.length), [0, 1]);
  review.split = 72;
  assert.deepEqual(imagePasses(a).map((p) => p.sources.length), [1, 1]);
  review.split = 75;
  assert.deepEqual(imagePasses(a).map((p) => p.sources.length), [1, 0]);
  assert.equal(atlasImageryCredit(a), "Publisher line");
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
