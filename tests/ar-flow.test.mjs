import test from "node:test";
import assert from "node:assert/strict";
import {
  downstreamView,
  flowClock,
  featuredReach,
  registerRunoff,
  runoff,
  stopCount,
} from "../landscape/ar-flow.ts";
import { overlayGeometry } from "../landscape/ar-xr-gl.ts";
import { strokeStride } from "../landscape/ar-xr-pick.ts";
import { xrMenu, hitMenu } from "../landscape/ar-xr-menu.ts";

const sample = (x, y) => [x, y, 500 - 0.025 * x];
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + " vs " + b);

test("no-data fragments retain phase, area, grade direction, display units and independent eye-level stops", () => {
  const layer = {
    id: "flow",
    title: "Drainage",
    color: "#54d9ff",
    pins: [],
    paths: [
      { id: "run", points: [sample(0, 5), sample(60, 5), sample(120, 5)] },
      { id: "run.1", points: [sample(150, 5), sample(180, 5)] },
    ],
  };
  const [a, b] = layer.paths;
  registerRunoff(
    {
      points: [
        [0, 5],
        [100, 5],
        [180, 5],
      ],
      start: -225,
      width: 0.87,
      partial: true,
      acres: 2,
    },
    layer.paths,
    "0.81 ha",
  );
  assert.deepEqual(runoff(a), {
    start: -225,
    width: 0.87,
    partial: true,
    acres: 2,
    area: "0.81 ha",
    length: 120,
    drop: 3,
  });
  assert.equal(runoff(b).start, -75);
  assert.equal(featuredReach(layer.paths), a);
  assert.equal(stopCount(runoff(a)), 3);
  assert.equal(stopCount(runoff(b)), 1);
  assert.equal(
    downstreamView(a, () => undefined, 5, 0),
    undefined,
  );
  assert.equal(downstreamView(a, sample, 5, 3), undefined);
  const stop = downstreamView(a, sample, 5, 2);
  assert.equal(stop.lift, 5);
  close(stop.origin[0], 80);
  assert.ok(stop.pitch < 0 && Math.abs(stop.heading - 90) < 18);
  assert.equal(JSON.stringify(layer).includes("acres"), false);
  // The meter conversion for placement cannot alter the path station in feet.
  for (const tabletop of [true, false]) {
    const { geometry } = overlayGeometry({
      a: sample(0, 5),
      center: sample(60, 5),
      spanFt: 180,
      tabletop,
      layers: [layer],
    });
    assert.equal(geometry.length, strokeStride * 6 * 3);
    for (let j = 0; j < 3; j++) {
      close(geometry[strokeStride * 6 * j + 11], [-225, -165, -75][j]);
      close(geometry[strokeStride * 6 * j + 12], [60, 60, 30][j]);
    }
  }
});

test("flow playback respects reduced motion, pause, hidden intervals and speed changes without phase jumps", () => {
  const clock = flowClock(true);
  assert.equal(clock.playing, false);
  clock.tick(50);
  assert.equal(clock.tick(222), 0);
  clock.toggle();
  clock.tick(300);
  close(clock.tick(400), 0.052);
  clock.faster();
  close(clock.tick(500), 0.156);
  clock.faster();
  assert.equal(clock.speed, 0.5);
  close(clock.tick(600), 0.182);
  close(clock.tick(650, false), 0.182);
  close(clock.tick(13490), 0.182);
  clock.toggle();
  close(clock.tick(14720), 0.182);
});

test("flow controls on the shared spatial menu fit each backdrop and do not override field passthrough", () => {
  const layers = Array.from({ length: 8 }, (_, i) => ({ id: i ? String(i) : "flow", title: "Layer " + i }));
  const clock = flowClock();
  for (const backdrop of ["Pine", undefined]) {
    const menu = xrMenu(layers, new Set(["flow"]), backdrop, 1, [], -1, undefined, { clock, focused: true });
    for (const { x, y, w, h, button } of menu.cells) {
      assert.ok(x >= 0 && y >= 0 && x + w <= 1 && y + h <= 1.001);
      assert.equal(hitMenu(menu, x + w / 2, y + h / 2), button.id);
    }
    assert.deepEqual(
      menu.rows.filter((b) => b.id.startsWith("flow-")).map((b) => b.label),
      ["Next reach", "Pause flow", "1× motion"],
    );
    assert.equal(
      menu.rows.some((b) => b.id === "Black"),
      !!backdrop,
    );
  }
  assert.ok(!xrMenu(layers.slice(1), new Set(), undefined, 0).rows.some((b) => b.id.startsWith("flow-")));
});
