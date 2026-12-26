import test from "node:test";
import assert from "node:assert/strict";
import { createClock } from "../landscape/flow.ts";
import { nextCrest } from "../landscape/flow-map.ts";

test("changing speed, pausing and switching views preserve elapsed flow time", () => {
  let now = 1000;
  const clock = createClock(() => now);
  clock.set(1);
  now += 1250;
  clock.set(2);
  assert.equal(clock.seconds(), 1.25);
  now += 250;
  clock.set(0);
  now += 30000;
  assert.equal(clock.seconds(), 1.75);
  clock.set(0.5);
  now += 500;
  assert.equal(clock.seconds(), 2);
});

test("crests travel toward the outlet, independent of the visible reach start", () => {
  const positions = [-211, -185, -165].map((start) => start + nextCrest(start, 100, 1));
  for (const position of positions) assert.ok(Math.abs(position + 148) < 1e-8);
  assert.equal(nextCrest(-200, 100, 0), 0);
  assert.ok(Math.abs(nextCrest(-200, 100, 0.5) - 26) < 1e-8);
  assert.ok(Math.abs(nextCrest(-200, 100, 1) - 52) < 1e-8);
});
