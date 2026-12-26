import test from "node:test";
import assert from "node:assert/strict";
import {
  waterModel,
  waterDefaults,
  saturationAt,
  waterChange,
  waterInput,
  waterPanel,
} from "../landscape/subsurface-water.ts";
import survey from "../landscape/soil-study.json" with { type: "json" };

const close = (a, b, tolerance = 1e-7) => assert.ok(Math.abs(a - b) < tolerance, a + " vs " + b);
const layer = (topCm = 0, bottomCm = 100, ksat = 1) => ({
  name: "A",
  texture: "Loam",
  topCm,
  bottomCm,
  ksat,
  fieldCapacityPct: 20,
  wiltingPointPct: 10,
  saturationPct: 40,
  ranges: { ksat: [0.1, 2] },
});
const soil = (...horizons) => ({ name: "Demo", restrictions: [], horizons });
const defaults = waterDefaults();
const [clifford, westfield] = survey.ClB.components;

function balance(run) {
  assert.ok(run);
  close(run.rainMm, run.enteredMm + run.excessMm);
  close(run.changeMm, run.storedMm - run.initialMm);
  close(run.rainMm + run.initialMm, run.excessMm + run.storedMm + run.deepMm);
  let input = run.enteredMm;
  for (const l of run.layers) {
    close(l.storedMm - l.initialMm, input - l.passedMm);
    assert.ok(l.storedMm >= 0 && l.storedMm <= l.capacityMm + 1e-8);
    assert.ok(l.saturationPct >= 0 && l.saturationPct <= 100);
    assert.ok(l.heldMm >= 0 && l.heldMm <= l.storedMm);
    assert.ok(l.fluxMmH >= 0 && l.fluxMmH <= l.kMmH + 1e-8);
    input = l.passedMm;
  }
  close(input, run.deepMm);
}

test("one layer matches the analytical gravity reservoir and units", () => {
  const initial = waterModel(soil(layer()), { ...defaults, moisture: "wet", elapsedMinutes: 0 }, 1);
  assert.equal(initial.rainMm, 0);
  assert.equal(initial.storedMm, 350);
  assert.equal(initial.layers[0].kMmH, 3.6);
  assert.equal(initial.layers[0].fieldMm, 200);
  assert.equal(initial.layers[0].capacityMm, 400);
  const noRain = waterModel(soil(layer()), { ...defaults, moisture: "wet" }, 0);
  close(noRain.deepMm, 150 * (1 - Math.exp(-3.6 / 200)));
  close(noRain.changeMm, -noRain.deepMm);
  const storm = waterModel(soil(layer()), defaults, 1);
  close(storm.rainMm, 25.4);
  close(storm.enteredMm, 3.6);
  close(storm.excessMm, 25.4 - 3.6);
  balance(initial);
  balance(noRain);
  balance(storm);
});

test("dry storage deficit, root zone partition and a known zero differ from missing data", () => {
  const start = { ...defaults, moisture: "dry", elapsedMinutes: 0 };
  const h = layer();
  const run = waterModel(soil(h), start, 1);
  close(run.rootDepthCm, 60);
  close(run.availableMm, 30);
  close(run.refillMm, 30);
  const sealed = waterModel(soil(layer(0, 35, 0)), defaults, 2);
  close(sealed.rainMm, 50.8);
  assert.equal(sealed.enteredMm, 0);
  close(sealed.excessMm, 50.8);
  assert.equal(sealed.rootDepthCm, 35);
  const missing = { ...h, wiltingPointPct: null };
  assert.equal(waterModel(soil(missing), start, 1), null);
  assert.equal(waterModel(soil(missing), defaults, 1).availableMm, null);
  assert.equal(waterModel(soil({ ...h, ksat: null }), defaults, 1), null);
  assert.equal(waterModel(soil({ ...h, ranges: {} }), { ...defaults, conductivity: "low" }, 1), null);
});

test("profile stops at gaps, restrictions, survey limits and missing hydraulic data", () => {
  const interrupted = waterModel(soil(layer(0, 15), layer(30, 80)), defaults, 1);
  assert.equal(interrupted.boundary, "gap");
  assert.equal(saturationAt(interrupted, 15), null);
  assert.equal(saturationAt(interrupted, 50), null);
  const absent = waterModel(soil(layer(0, 15), { ...layer(15, 30), saturationPct: null }), defaults, 1);
  assert.equal(absent.sourceLimitCm, 15);
  assert.equal(absent.baseLimitMmH, 3.6);
  const shallow = waterModel(
    { ...soil(layer()), restrictions: [{ depthCm: 45 }, { depthCm: 20 }] },
    defaults,
    4,
  );
  assert.equal(shallow.boundary, "restriction");
  assert.equal(shallow.sourceLimitCm, 20);
  assert.equal(shallow.baseLimitMmH, null);
  assert.equal(shallow.deepMm, 0);
  assert.equal(shallow.heldAtCm, 20);
  close(shallow.heldMm, shallow.enteredMm);
  assert.equal(saturationAt(shallow, 20), null);
  const interval = waterModel(soil(layer(0, 20), layer(20, 30)), defaults, 2);
  assert.equal(interval.boundary, "survey");
  assert.equal(saturationAt(interval, 20), interval.layers[1].saturationPct);
  assert.equal(saturationAt(interval, 30), null);
  assert.equal(saturationAt(interval, -1), null);
  assert.equal(saturationAt(interval, Number.NaN), null);
  balance(interrupted);
  balance(absent);
  balance(shallow);
  balance(interval);
});

test("rain falls only within the specified duration and travels at most one layer per step", () => {
  const c = soil(layer(0, 20), layer(20, 50));
  const sample = (elapsedMinutes) => waterModel(c, { ...defaults, durationHours: 0.25, elapsedMinutes }, 1);
  close(sample(1).rainMm, 25.4 / 15);
  assert.equal(sample(1).layers[0].passedMm, 0);
  assert.equal(sample(2).deepMm, 0);
  assert.ok(sample(3).deepMm > 0);
  close(sample(15).rainMm, 25.4);
  close(sample(90).rainMm, 25.4);
  assert.equal(sample(90).entryMmH, 0);
  assert.ok(sample(90).deepMm > sample(15).deepMm);
  assert.deepEqual(sample(15), sample(15), "scrubbing is deterministic");
});

test("Transou minor rock contact limits leakage and screens lateral flow independently", () => {
  const normal = waterModel(clifford, defaults, 1);
  assert.equal(normal.sourceLimitCm, 200);
  assert.equal(normal.boundary, "window");
  assert.ok(saturationAt(normal, 200) > 0);
  assert.equal(saturationAt(normal, 201), null);
  const wet = { ...defaults, moisture: "wet" };
  const hill = waterModel(westfield, wet, 4, 10),
    flat = waterModel(westfield, wet, 4, 0),
    unknown = waterModel(westfield, wet, 4);
  assert.equal(hill.sourceLimitCm, 122);
  assert.equal(hill.boundary, "restriction");
  assert.equal(saturationAt(hill, 122), null);
  close(hill.baseLimitMmH, 0.03 * 3.6);
  assert.ok(hill.deepMm <= hill.baseLimitMmH + 1e-9);
  assert.ok(hill.heldMm > 0 && hill.lateralCheckMmH > 0);
  assert.equal(flat.lateralCheckMmH, 0);
  assert.equal(unknown.lateralCheckMmH, null);
  assert.deepEqual(hill.layers, flat.layers);
  assert.deepEqual(hill.layers, unknown.layers);
  balance(hill);
});

test("realistic Ksat sensitivity without modifying surveyed horizons", () => {
  const before = structuredClone(clifford);
  const representative = waterModel(clifford, defaults, 3);
  const low = waterModel(clifford, { ...defaults, conductivity: "low" }, 3);
  const high = waterModel(clifford, { ...defaults, conductivity: "high" }, 3);
  close(low.layers[0].kMmH, 14 * 3.6);
  close(high.layers[0].kMmH, 42 * 3.6);
  assert.ok(low.excessMm > representative.excessMm);
  assert.ok(high.excessMm < representative.excessMm);
  assert.deepEqual(waterModel(clifford, { ...defaults, paused: !defaults.paused }, 3), representative);
  assert.deepEqual(clifford, before);
});

test("mass balance holds across all bundled components, conductivity estimates, storm lengths and moisture states", () => {
  const components = Object.values(survey).flatMap((unit) => unit.components);
  assert.ok(components.length > 20);
  for (const component of components)
    for (const conductivity of ["low", "typical", "high"])
      for (const moisture of ["dry", "typical", "wet"])
        for (const [durationHours, elapsedMinutes, rain] of [
          [0.25, 0, 1],
          [0.25, 15, 6],
          [3, 67, 1.5],
          [6, 360, 4],
          [24, 1800, 0.25],
        ])
          balance(
            waterModel(
              component,
              { ...defaults, durationHours, elapsedMinutes, moisture, conductivity },
              rain,
              4,
            ),
          );
});

test("reject invalid simulations and do not infer missing data", () => {
  for (const c of [
    undefined,
    soil(),
    soil(layer(8)),
    soil(layer(0, 10), layer(5, 20)),
    soil({ ...layer(), ksat: -0.1 }),
    soil({ ...layer(), saturationPct: 15 }),
    soil({ ...layer(), fieldCapacityPct: NaN }),
    soil(...Array.from({ length: 65 }, (_, i) => layer(i, i + 1))),
  ])
    assert.equal(waterModel(c, defaults, 1), null);
  for (const patch of [
    { durationHours: 0 },
    { durationHours: 999 },
    { elapsedMinutes: 421 },
    { elapsedMinutes: -1 },
    { moisture: "strange" },
    { conductivity: "other" },
  ])
    assert.equal(waterModel(clifford, { ...defaults, ...patch }, 1), null);
  for (const amount of [Infinity, NaN, -1, 6.25]) assert.equal(waterModel(clifford, defaults, amount), null);
  assert.equal(saturationAt(null, 15), null);
});

const units = { isMetric: () => false, format: (x, u, d) => Number(x.toFixed(d)) + " " + u };
const v = {
  rain: 6,
  u: units,
  probe: [5, 10],
  data: {},
  water: { links: [{ a: [0, 4], b: [10, 4] }] },
};

test("storm controls distinguish UI playback from simulated time and leave unrelated controls alone", () => {
  const change = (suffix, value, checked = false) =>
    waterChange({ dataset: { choose: "ss-water-" + suffix }, value, checked }, defaults, 1);
  assert.equal(change("duration", "0.25").options.elapsedMinutes, 15);
  assert.equal(change("time", "300").options.elapsedMinutes, 300);
  assert.equal(change("rain", "3.25").rainIn, 3.25);
  assert.equal(change("moisture", "wet").options.moisture, "wet");
  assert.equal(change("conductivity", "low").options.conductivity, "low");
  assert.equal(change("paused", "on", true).options.paused, true);
  assert.equal(change("paused", "on", true).options.elapsedMinutes, 60);
  for (const [key, value] of [
    ["rain", "6.25"],
    ["rain", "0.3"],
    ["moisture", "NaN"],
    ["conductivity", "nan"],
    ["time", "5000"],
    ["duration", "999"],
    ["opacity", "1"],
  ])
    assert.equal(change(key, value), null);
  const output = {};
  const el = {
    dataset: { choose: "ss-water-time" },
    valueAsNumber: 95,
    closest: () => ({ querySelector: () => output }),
    setAttribute: (a, v) => (output[a] = v),
  };
  assert.equal(waterInput(el, units), true);
  assert.equal(output.textContent, "1 h 35 min");
  assert.equal(output["aria-valuetext"], "1 h 35 min");
  el.dataset.choose = "ss-water-rain";
  el.valueAsNumber = 2;
  assert.equal(waterInput(el, units), true);
  assert.equal(output.textContent, "2 in");
  assert.equal(waterInput({ dataset: {} }, units), false);
});

test("panel includes accessible depth movement, limits, path context and safe text", () => {
  const c = structuredClone(westfield);
  c.name = '<svg onload="hello">';
  c.horizons[0].name = "<x>";
  const panel = waterPanel(v, c, { ...defaults, paused: true, moisture: "wet" }, 130);
  assert.match(panel, /data-paused="true"/);
  assert.match(panel, /Modeled saturation by depth/);
  assert.match(panel, /class="sw-flux"/);
  assert.match(panel, /At 130 cm <strong>Unknown/);
  assert.match(panel, /Mapped restriction at 122 cm/);
  assert.match(panel, /Nearest modeled surface path ~6 ft/);
  assert.match(panel, /&lt;svg/);
  assert.doesNotMatch(panel, /<svg onload|<x>|NaN|Infinity|undefined/);
  assert.match(waterPanel(v, undefined, defaults, 2), /surveyed soil profile/);
  assert.match(waterPanel(v, soil({ ...layer(), ksat: null }), defaults, 15), /No continuous surface layer/);
  const zero = waterPanel(v, clifford, { ...defaults, elapsedMinutes: 0 }, 123);
  assert.doesNotMatch(zero, /class="sw-flux"/);
});

test("AWC is a separate capacity that requires complete root-zone coverage", () => {
  const profile = soil({ ...layer(0, 10), awc: 0.2 }, { ...layer(10, 70), awc: 0.1 }, layer(70, 200));
  const r = waterModel(profile, defaults, 0);
  close(r.awcMm, 70);
  close(r.availableMm, 60);
  assert.match(waterPanel(v, profile, defaults, -1), /No slice at this probe/);
  assert.match(waterPanel(v, profile, defaults, 10), /Survey AWC storage/);
  profile.horizons[1].awc = null;
  assert.equal(waterModel(profile, defaults, 2).awcMm, null);
  assert.doesNotMatch(waterPanel(v, profile, defaults, 10), /Survey AWC storage/);
});

test("live storm previews preserve the level plane and expanded details", () => {
  const status = {},
    details = { open: true };
  const result = { querySelector: () => details };
  const panel = { dataset: { plane: "110" }, querySelector: (q) => (q === ".sw-preview" ? result : status) };
  const el = {
    dataset: { choose: "ss-water-time" },
    valueAsNumber: 65,
    value: "65",
    closest: (q) => (q === "label" ? null : { querySelector: () => panel }),
    setAttribute: () => {},
  };
  const state = { ...v, sub: { water: defaults, mode: "level", tab: "water", depthCm: 20 } };
  assert.equal(waterInput(el, units, state, clifford), true);
  assert.match(result.innerHTML, /At 110 cm/);
  assert.equal(status.textContent, "5 min after rain");
  assert.equal(details.open, true);
  panel.dataset.plane = "-1";
  waterInput(el, units, state, clifford);
  assert.match(result.innerHTML, /No slice at this probe/);
  el.dataset.choose = "ss-depth";
  assert.equal(waterInput(el, units, state, clifford), false);
  assert.doesNotMatch(result.innerHTML, /At 65 cm/);
  state.sub.mode = "depth";
  assert.equal(waterInput(el, units, state, clifford), false);
  assert.match(result.innerHTML, /At 65 cm/);
});
