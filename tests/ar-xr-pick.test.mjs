import test from "node:test";
import assert from "node:assert/strict";
import { registerFlags, rotation } from "../landscape/ar-xr-fit.ts";
import { overlayGeometry } from "../landscape/ar-xr-gl.ts";
import { detailPages, hitMenu } from "../landscape/ar-xr-menu.ts";

const origin = rotation([0, 0, 0]);
const down = (x = 0, z = 0, y = 1) => new Float32Array([1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, x, y, z, 1]);
const point = (x, z = 0, rise = 0) => [100 + x, 200 + z, 300 + rise];
const layer = {
  id: "paths",
  title: "Paths",
  note: "Synthetic sample",
  color: "#8189cc",
  paths: [],
  pins: [],
};
// The miniature is 0.1 m per survey foot at the initial zoom.
const scene = { center: point(0), spanFt: 12, tabletop: true, layers: [] };

test("hover follows zoom and rotation, gives stable feature identity and measures in survey units", () => {
  const path = { id: "route", label: "Suggested route", points: [point(-1, 3), point(3, 3, 1)] };
  const { pick } = overlayGeometry({
    ...scene,
    layers: [{ ...layer, paths: [path] }],
    format: (ft) => (ft * 0.3048).toFixed(2) + " m",
  });
  const hit = pick(down(0, 0.3), origin);
  assert.equal(hit.path, path);
  assert.equal(hit.title, "Paths · Suggested route");
  assert.equal(hit.summary, "Horizontal length 1.22 m");
  assert.deepEqual(hit.details, [
    "Ground elevation 91.44 m – 91.74 m",
    "Relief along line 0.30 m",
    layer.note,
  ]);
  assert.equal(hit.first, 0);
  assert.equal(hit.count, 6);
  assert.equal(pick(down(0, 0.33), origin), undefined);
  // A quarter turn maps south to -X, east to +Z. Translation comes after scale.
  const model = rotation([3, 0, -1], 0, 1);
  for (let i = 0; i < 12; ++i) model[i] *= 2;
  assert.equal(pick(down(0, 0.3), model), undefined);
  assert.equal(pick(down(2.4, -0.47), model), hit);
  assert.equal(pick(down(2.4, -0.2), model), undefined);
  assert.equal(overlayGeometry(scene).pick(down(0, 0.3), origin), undefined);
});

test("pin stem and tip resolve to one row with the base elevation, never a fabricated tip height", () => {
  const pin = { label: "Gate", point: point(2, -3) };
  const { pick } = overlayGeometry({ ...scene, layers: [{ ...layer, pins: [pin] }] });
  const hit = pick(down(0.2, -0.3), origin);
  assert.equal(hit.pin, pin);
  assert.equal(hit.count, 18);
  assert.equal(hit.summary, "Ground elevation 300 ft");
  assert.deepEqual(hit.details, ["From grid origin · 102 ft east · 197 ft south", layer.note]);
  assert.equal(pick(rotation([0.2, 0.02, 0]), origin), hit);
});

test("long notes and source records remain readable on successive selection pages", () => {
  const pin = { label: "Bench", point: point(2, -3) };
  const note = Array.from({ length: 80 }, (_, i) => "entry" + i).join(" ");
  const source = "Synthetic survey source";
  const { pick } = overlayGeometry({ ...scene, layers: [{ ...layer, note, pins: [pin] }] });
  const hit = pick(down(0.2, -0.3), origin);
  const pages = detailPages(hit, source);
  assert.ok(pages.length > 2);
  assert.equal(pages[0].actions.length, 0, "field mode has no tabletop controls");
  for (const menu of detailPages(hit, source, true)) {
    assert.deepEqual(
      menu.actions.map(({ id }) => id),
      ["turn-left", "turn-right", "zoom-in", "zoom-out", "nearer", "farther"],
    );
    for (const cell of menu.cells) {
      assert.equal(hitMenu(menu, cell.x + cell.w / 2, cell.y + cell.h / 2), cell.button.id);
    }
  }
  const content = pages.flatMap((page) => page.controls.map((control) => control.sample.label));
  assert.equal(content.join(" "), [hit.summary, ...hit.details, source].join(" "));
  for (const page of pages) {
    assert.equal(page.controls[0].sample.title, hit.title);
    assert.ok(page.controls.length <= 4);
    const more = page.cells.find(({ button }) => button.id === "more-detail");
    assert.equal(hitMenu(page, more.x + more.w / 2, more.y + more.h / 2), "more-detail");
  }
});

test("invalid pairs and exhausted stroke budgets leave clean gaps in selection and length", () => {
  const gap = { id: "gapped", points: [point(-5), point(-3), point(0, 0, NaN), point(3), point(4)] };
  const { pick } = overlayGeometry({ ...scene, layers: [{ ...layer, paths: [gap] }] });
  assert.equal(pick(down(), origin), undefined);
  const hit = pick(down(-0.4), origin);
  assert.equal(pick(down(0.36), origin), hit);
  assert.equal(hit.count, 12);
  assert.equal(hit.summary, "Horizontal length 3 ft");
  assert.match(hit.details.join(" "), /visible segments/);

  const dense = { id: "dense", points: Array.from({ length: 30000 }, (_, i) => point(i % 2, 6)) };
  const last = { id: "end", points: [point(-4), point(-1), point(5, 0, 70)] };
  const crowded = overlayGeometry({ ...scene, layers: [{ ...layer, paths: [dense, last] }] });
  assert.ok(crowded.truncated);
  assert.equal(crowded.pick(down(), origin), undefined);
  const end = crowded.pick(down(-0.2), origin);
  assert.equal(end.first, 29999 * 6);
  assert.equal(end.count, 6);
  assert.equal(end.summary, "Horizontal length 3 ft");
  assert.ok(end.details.includes("Relief along line 0 ft"));
});

test("nearest projected line wins, with coincident paths resolved by the renderer's paint order", () => {
  const path = { id: "route", points: [point(-5), point(5)] };
  const near = { id: "closer", points: [point(-5, 0.05), point(5, 0.05)] };
  const { pick } = overlayGeometry({
    ...scene,
    layers: [
      { ...layer, paths: [path, near] },
      { ...layer, id: "keylines", paths: [path] },
    ],
  });
  assert.equal(pick(down(), origin).layer.id, "keylines");
  assert.equal(pick(down(0, 0.005), origin).path, near);
});

test("near-plane crossings match shader clipping, with no hits behind the eye or beyond the backdrop", () => {
  const line = { id: "cross", points: [point(-2, 5), point(1, -6)] };
  const { pick } = overlayGeometry({ ...scene, layers: [{ ...layer, paths: [line] }] });
  assert.equal(pick(origin, origin).path, line);
  assert.equal(pick(rotation([-0.1, 0, 0]), origin), undefined);
  assert.equal(pick(rotation([0, 0, -2]), origin), undefined);
  assert.equal(pick(down(0, 0, 31), origin), undefined);
  assert.equal(pick(down(0, 0, 0.03), origin), undefined);
});

test("field view measures from flag A and allows distant overlays in the registered heading", () => {
  const a = point(40, 600);
  const path = { id: "ridge", points: [point(35, 100), point(45, 100)] };
  const { pick } = overlayGeometry({ ...scene, tabletop: false, a, layers: [{ ...layer, paths: [path] }] });
  // The ridge is 500 ft north of A. Facing east in the room after a quarter turn
  // should resolve it at full scale, well beyond the miniature's 30 m far plane.
  const model = rotation([1, 0, 2], 0, 1);
  assert.equal(pick(rotation([1, 0, 2]), model), undefined);
  const hit = pick(rotation([1, 0, 2], 0, 1), model);
  assert.equal(hit.path, path);
  assert.equal(hit.summary, "Horizontal length 10 ft");
  assert.equal(pick(rotation([1, 0, 7], 0, 1), model), undefined);
});

test("diagonal field flags keep a raised line at survey scale as the viewer moves and turns", () => {
  const a = point(10, 20, 10);
  const b = point(22, 36, 13);
  // A to B is 20 ft (6.096 m) horizontally. The measured 6.2 m along +X is within tolerance.
  const fit = registerFlags(a, b, [1, 0, -2], [7.2, 0.9144, -2]);
  assert.ok(fit.matrix, fit.problem);
  const path = { id: "ridge", points: [point(13, 17, 15), point(15, 17, 15)] };
  const { pick } = overlayGeometry({ ...scene, tabletop: false, a, layers: [{ ...layer, paths: [path] }] });

  // The midpoint is 4 ft east and 3 ft north of A, perpendicular to AB, and 5 ft higher.
  // In the room that is 5 ft along -Z and 5 ft up, even with the spacing discrepancy.
  const [x, y, z] = [1, 1.524, -3.524];
  assert.equal(pick(down(x, z, y + 0.5), fit.matrix)?.path, path);
  const eye = [x + 3, y, z + 4];
  assert.equal(pick(rotation(eye), fit.matrix), undefined);
  assert.equal(pick(rotation(eye, 0.8, -0.6), fit.matrix)?.path, path);
});
