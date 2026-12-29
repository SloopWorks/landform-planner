"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const path = require("node:path");

function loadUnits() {
  const context = { window: {}, localStorage: { getItem() {}, setItem() {} } };
  vm.runInNewContext(readFileSync(path.join(__dirname, "..", "field-units.js"), "utf8"), context);
  return context.window.LandformFieldUnits;
}

test("metric display converts volume, rainfall, discharge and pipe cost in their physical units", () => {
  const u = loadUnits();
  u.setMetric(true);
  assert.equal(u.format(1, "ac-ft", 3), "1,233.482 m³");
  assert.equal(u.format(1, "yd³", 3), "0.765 m³");
  assert.equal(u.format(1, "in/hr", 1), "25.4 mm/h");
  assert.equal(u.format(1, "ft³/s", 4), "0.0283 m³/s");
  assert.equal(u.format(0.3048, "$/ft", 2), "1 $/m");
  assert.equal(u.format(NaN, "ft"), "—");
  u.setMetric(false);
  assert.equal(u.format(1, "yd³"), "1 yd³");
});

test("drainage thresholds use the displayed area and unit", () => {
  const u = loadUnits();
  assert.equal(u.format(1, "acres"), "1 acre");
  assert.equal(u.format(1.001, "acres", 2), "1 acre");
  assert.equal(u.format(1.25, "acres", 2), "1.25 acres");
  u.setMetric(true);
  assert.equal(u.format(1, "acres", 2), "0.4 ha");
});

test("metric edits round trip through native-foot control values and constraints", () => {
  const u = loadUnits();
  const label = { nodeType: 3, nodeValue: "Height (ft)" };
  const input = {
    tagName: "INPUT",
    type: "number",
    parentElement: { childNodes: [label] },
    value: "3.75",
    min: ".1",
    max: "12",
    step: ".05",
    get valueAsNumber() {
      return this.value === "" ? NaN : Number(this.value);
    }
  };
  u.bind({ querySelectorAll: () => [input] });
  u.setMetric(true);
  assert.equal(label.nodeValue, "Height (m)");
  assert.equal(input.value, "1.143");
  assert.equal(input.max, "3.6576");
  input.value = "1.8";
  const physical = u.read(input);
  assert.equal(physical, 1.8 / 0.3048);
  for (let i = 0; i < 10; i++) {
    u.setMetric(false);
    assert.equal(input.step, "any");
    assert.equal(u.read(input), physical);
    u.setMetric(true);
    assert.equal(input.value, "1.8");
    assert.equal(u.read(input), physical);
  }
});
