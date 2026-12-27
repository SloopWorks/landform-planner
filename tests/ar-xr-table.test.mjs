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
  table.transform(a, { x: 1, y: 0 }, 0.065);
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

test("two-hand midpoint pushes along the pickup direction while twisting and spreading", () => {
  const table = tableView();
  const anchor = [2.2, 0.6, 4];
  const heading = [1, 0];
  table.track(anchor, rotation([1, 1.6, 4]), heading);
  table.transform({ x: 0.9, y: 3 }, { x: 1.1, y: 3 }, 0.065);
  // The wearer leans sideways. Ignore this and the lateral grip motion.
  table.track(anchor, rotation([2, 1.3, 5]), heading);
  table.transform({ x: 1.3, y: 2 }, { x: 1.3, y: 2.4 }, 0.065);
  const view = table.matrix(anchor, heading);
  near(view[0], 0);
  near(view[2], 2);
  near(view[5], 2);
  near(view[12], 2.5);
  near(view[13], 0.6);
  near(view[14], 4);
  table.release();
  // New tracking and a second pickup change the axis, not the anchor.
  const corrected = [2.4, 0.7, 4];
  table.track(corrected, rotation([2.7, 1.5, 5]), heading);
  table.transform({ x: 0, y: 3 }, { x: 1, y: 3 }, 0.065);
  table.transform({ x: 0, y: 3.25 }, { x: 1, y: 3.25 }, 0.065);
  const next = table.matrix(corrected, heading);
  near(next[12], 2.7);
  near(next[13], 0.7);
  near(next[14], 4.25);
  table.release();
  table.command("nearer");
  near(table.matrix(corrected, heading)[14], 4.4);
  table.command("farther");
  near(table.matrix(corrected, heading)[14], 4.25);
  table.command("fit-table");
  assert.deepEqual(table.matrix(corrected, heading), rotation(corrected));
  assert.deepEqual(anchor, [2.2, 0.6, 4]);
});

test("surface placements outside reach return smoothly, then stay within bounds on reversal", () => {
  function pickup(distance) {
    const table = tableView();
    const anchor = [0, 0.5, -distance];
    table.track(anchor, rotation([0, 1.5, 0]), [1, 0]);
    return (push) => {
      table.transform({ x: -0.1, y: -push }, { x: 0.1, y: -push }, 0.065);
      return -table.matrix(anchor, [1, 0])[14];
    };
  }
  const close = pickup(0.2);
  near(close(0), 0.2);
  near(close(-0.6), 0.2);
  near(close(0.1), 0.3);
  near(close(0), 0.3);
  near(close(0.4), 0.6);
  near(close(0), 0.45);
  near(close(4), 3);
  const distant = pickup(4);
  near(distant(0), 4);
  near(distant(1), 4);
  near(distant(-0.2), 3.8);
  near(distant(0), 3.8);
  near(distant(-1.2), 2.8);
  near(distant(0), 3);
  near(distant(-4), 0.45);
  const underfoot = pickup(0);
  near(underfoot(0), 0);
  near(underfoot(0.2), 0.2);
});

test("two fingers drag up to push away and down to bring closer independent of yaw", () => {
  const table = tableView();
  const anchor = [1.2, 0.5, 0];
  table.track(anchor, rotation([0, 1.5, 0]), [1, 0]);
  table.transform({ x: 20, y: 300 }, { x: 100, y: 300 }, 18, 1.5 / 600);
  // A viewport resize mid-gesture must not change the pickup scale.
  table.transform({ x: 100, y: 100 }, { x: 100, y: 260 }, 18, 1.5 / 300);
  assert.equal(table.label(), "200% · 90° from start · 1.50 m away");
  table.transform({ x: 20, y: 420 }, { x: 100, y: 420 }, 18, 1.5 / 300);
  assert.equal(table.label(), "100% · 0° from start · 0.90 m away");
  const view = table.matrix(anchor, [1, 0]);
  near(view[12], 0.9);
  near(view[13], 0.5);
  near(view[14], 0);
});

test("a disconnected hand blocks a re-grip until both release, then a new pair can push", () => {
  const table = tableGestures(new EventTarget(), () => true);
  const left = { inputSource: { gripSpace: { x: -0.1 } } };
  const right = { inputSource: { gripSpace: { x: 0.1 } } };
  const replacement = { inputSource: { gripSpace: { x: -0.1 } } };
  const anchor = [0, 0.5, -1.2];
  table.view.track(anchor, rotation([0, 1.5, 0]), [1, 0]);
  function move(z) {
    table.update({ getPose: ({ x }) => ({ transform: { matrix: rotation([x, 1, z]) } }) }, {});
    return table.view.matrix(anchor, [1, 0])[14];
  }
  table.begin(left);
  table.begin(right);
  near(move(0), -1.2);
  near(move(-0.3), -1.5);
  table.drop(left.inputSource);
  table.begin(replacement);
  near(move(-0.8), -1.5);
  near(move(-1.2), -1.5);
  assert.ok(table.select(right));
  table.end(right);
  table.end(replacement);
  assert.equal(table.active, false);
  table.begin(replacement);
  table.begin(right);
  near(move(0), -1.5);
  near(move(0.2), -1.3);
  right.inputSource.gripSpace.x = 2;
  near(move(0.6), -1.3);
  right.inputSource.gripSpace.x = 0.1;
  near(move(0.8), -1.3);
  table.destroy();
});
