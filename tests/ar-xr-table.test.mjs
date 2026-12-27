import test from "node:test";
import assert from "node:assert/strict";
import { rotation } from "../landscape/ar-xr-fit.ts";
import { tableView, tableGestures } from "../landscape/ar-xr-table.ts";

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + " differs from " + b);

test("tabletop maintains a fixed anchor and proportional relief through twists, spread and reset", () => {
  const table = tableView();
  const anchor = [1, 0.5, -2];
  const a = { x: 0, y: 0 };
  table.transform(a, { x: 0.2, y: 0 }, 0.065);
  table.transform(a, { x: 0, y: 0.4 }, 0.065);
  const m = table.matrix(anchor, [0, 1]);
  assert.deepEqual([...m.slice(12, 15)], anchor);
  near(m[0], -2);
  near(m[2], 0);
  near(m[5], 2);
  near(m[10], -2);
  table.transform(a, { x: 2, y: 0 }, 0.065);
  near(table.matrix(anchor, [1, 0])[5], 3);
  table.transform(a, { x: 0.075, y: 0 }, 0.065);
  near(table.matrix(anchor, [1, 0])[5], 0.5);
  table.release();
  table.command("fit-table");
  assert.deepEqual(table.matrix(anchor, [1, 0]), rotation(anchor));
  table.transform(a, { x: -1, y: 0.01 }, 0.065);
  table.transform(a, { x: -1, y: -0.01 }, 0.065);
  assert.equal(table.label(), "100% · 1° from start");
  table.release();
  table.command("turn-right");
  table.command("zoom-out");
  assert.equal(table.label(), "80% · 16° from start");
});

test("joint tracking loss, near-coincident hands, release and stale selects require a fresh pair", () => {
  const table = tableGestures(new EventTarget(), () => true);
  const left = { inputSource: { hand: new Map([["index-finger-tip", {}]]) } };
  const right = { inputSource: { gripSpace: {} } };
  const pose = (x, y, z) => ({ transform: { matrix: rotation([x, y, z]) } });
  function step(x, lost = false) {
    table.update(
      {
        getJointPose: () => (lost ? null : pose(0, 0, 0)),
        getPose: () => pose(x, x * 2, 0),
      },
      {},
    );
  }
  table.begin(left);
  table.begin(right);
  step(0.1);
  step(0.15);
  assert.equal(table.view.label(), "150% · 0° from start");
  step(0.2, true);
  step(0.3);
  assert.equal(table.view.label(), "150% · 0° from start");
  assert.ok(table.select(left));
  table.end(left);
  table.begin(left);
  step(0.3);
  step(0.12);
  assert.equal(table.view.label(), "150% · 0° from start");
  table.end(left);
  assert.ok(table.select(right));
  table.end(right);
  assert.equal(table.active, false);
  table.begin(left);
  table.begin(right);
  step(0.15);
  step(0.1);
  assert.equal(table.view.label(), "100% · 0° from start");
  step(0.005);
  step(-0.1);
  assert.equal(table.view.label(), "100% · 0° from start");
  table.end(right);
  table.end(left);
  table.begin(left);
  assert.equal(table.select(left), false);
  table.end(left);
  table.destroy();
});
