import { test } from "node:test";
import assert from "node:assert/strict";
import { hitMark, visibleMarks, sampleDrawing, dimensions, outline } from "../landscape/edit-tools.ts";
import { localRoom, commandRequest, applyDraft, drafts } from "../landscape/edit-store.ts";
import { markdown } from "../landscape/edit-view.ts";
import { projectDraftSchema } from "../shared/schema.ts";

const site = {
  boundary: [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
  ],
  dataset: { spacing: 1 },
};
const sample = ([x, y]) => [x, y, 200 + x + y];

test("circles and rectangles resolve to the same closed terrain paths as lines", () => {
  const controls = [
    [40, 40],
    [43, 44],
  ];
  const circle = sampleDrawing("circle", controls, site, sample);
  assert.equal(circle.length, 65);
  assert.deepEqual(circle[0], circle.at(-1));
  assert.ok(
    circle.every(([x, y, z]) => Math.abs(Math.hypot(x - 40, y - 40) - 5) < 1e-6 && z === 200 + x + y),
  );
  const ring = sampleDrawing("rectangle", controls, site, sample);
  assert.deepEqual(ring, [
    [40, 40, 280],
    [43, 40, 283],
    [43, 44, 287],
    [40, 44, 284],
    [40, 40, 280],
  ]);
  assert.deepEqual(dimensions(ring), { length: 14, area: 12 });
  assert.deepEqual(
    outline("rectangle", controls),
    ring.map(([x, y]) => [x, y]),
  );
  assert.deepEqual(controls, [
    [40, 40],
    [43, 44],
  ]);
  assert.equal(
    sampleDrawing(
      "rectangle",
      [
        [50, 50],
        [50, 60],
      ],
      site,
      sample,
    ),
    undefined,
  );
  assert.equal(
    sampleDrawing(
      "circle",
      [
        [10, 10],
        [30, 30],
      ],
      site,
      sample,
    ),
    undefined,
  );
  assert.equal(
    sampleDrawing(
      "line",
      [
        [10, 10],
        [90, 90],
      ],
      site,
      (p) => (Math.abs(p[0] - 51) < 1 ? undefined : sample(p)),
    ),
    undefined,
  );
  assert.equal(
    sampleDrawing(
      "rectangle",
      [
        [10, 10],
        [90, 90],
      ],
      site,
      (p) => (Math.abs(p[0] - 51) < 1 ? undefined : sample(p)),
    ),
    undefined,
  );
  assert.equal(
    sampleDrawing(
      "paint",
      [
        [10, 10],
        [90, 90],
      ],
      site,
      (p) => (Math.abs(p[0] - 51) < 1 ? undefined : sample(p)),
    ),
    undefined,
  );
});

test("picking follows visible paths including mid-segment and honors the topmost overlapping flag", () => {
  const path = {
    id: "path",
    points: [
      [2, 2, 5],
      [42, 2, 3],
    ],
  };
  const flag = { id: "flag", layerId: "a", points: [[22, 2, 5]] };
  const unknown = { ...flag, id: "unknown", layerId: "elsewhere" };
  const room = { layers: [{ id: "a" }], annotations: [path, flag, unknown] };
  const all = visibleMarks(room, new Set());
  assert.deepEqual(all, [path, flag]);
  assert.equal(hitMark(all, [22, 2], 1), flag);
  assert.equal(hitMark(all, [20, 2.5], 1), path);
  assert.equal(hitMark(visibleMarks(room, new Set(["a"])), [22, 2], 1), path);
  assert.equal(hitMark(all, [49, 2], 1), undefined);
  assert.equal(visibleMarks(room, new Set(["", "a"])).length, 0);
});

test("local drawings round-trip to the scoped property draft without a client identity or role", () => {
  const user = { name: "Juniper", id: crypto.randomUUID() };
  let room = applyDraft(localRoom(), user, { kind: "layer", name: "North orchard" });
  const layer = room.layers[0];
  const mark = {
    id: crypto.randomUUID(),
    color: "#225138",
    label: "Check drain",
    layerId: layer.id,
    points: [[1, 2, 3]],
    note: "**Spring** visit",
    media: [{ kind: "link", url: "https://example.org/check" }],
  };
  room = applyDraft(room, user, { kind: "mark", mark });
  const previous = room.annotations[0];
  assert.deepEqual(drafts(room), { layers: [{ id: layer.id, name: layer.name }], annotations: [mark] });
  assert.ok(projectDraftSchema.safeParse(drafts(room)).success);
  const update = { kind: "mark", previous, mark: { ...mark, label: "Checked" } };
  const request = commandRequest({ ...room, role: "editor" }, user, update);
  assert.equal(request.method, "PUT");
  assert.equal(request.body.revision, 1);
  assert.equal(request.body.version, 1);
  assert.equal(request.path, "/annotations/" + mark.id);
  assert.throws(() => commandRequest({ ...room, role: "editor" }, { id: "other" }, update));
  assert.throws(() => commandRequest({ ...room, role: "viewer" }, user, update));
  assert.throws(() => applyDraft(room, user, { kind: "removeLayer", previous: layer }));
  room = applyDraft(room, user, update);
  assert.throws(() => commandRequest(room, user, { kind: "removeMark", previous }), /changed/);
  assert.throws(() => applyDraft(room, user, { kind: "layer", name: "north orchard" }));
  room = applyDraft(room, user, { kind: "removeMark", previous: room.annotations[0] });
  room = applyDraft(room, user, { kind: "removeLayer", previous: layer });
  assert.deepEqual(drafts(room), { layers: [], annotations: [] });
});

test("notes support inline Markdown and never introduce user HTML or automatic media requests", () => {
  assert.equal(markdown("* Check *depth*"), "• Check <em>depth</em>");
  const rendered = markdown("# Visit\n- **Bank** *edge*\n<img src=x> ![hidden](https://example.org/a)");
  assert.match(rendered, /<b>Visit<\/b><br>• <strong>Bank<\/strong> <em>edge<\/em>/);
  assert.match(rendered, /&lt;img/);
  assert.doesNotMatch(rendered, /<img|<a /);
});
