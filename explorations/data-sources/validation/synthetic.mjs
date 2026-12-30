import { evaluate } from "./evaluate.mjs";

// Hand-set outcomes are separate from the rule logic and include deliberate misses.
const trials = {
  crossing: {
    inputs: (i) => ({
      routeComplete: i !== 4,
      concentrated: i !== 1,
      roadBarrier: i !== 3,
    }),
    values: [1, 0, 0, 1, 1, null],
  },
  persistence: {
    inputs: (i) => ({
      waterAtIssue: true,
      outletObserved: [false, true, true, false, null, true][i],
    }),
    values: [1, 0, 1, 1, 0, null],
  },
  vegetation: {
    inputs: (i) => ({
      sameStage: true,
      clear: i !== 4,
      ndviDelta: [-0.2, 0.08, -0.3, -0.01, -0.2, 0.2][i],
    }),
    values: [0, 0, 1, 0, 1, null],
  },
  moisture: {
    inputs: (i) => ({
      priorVwc: [0.2, 0.24, 0.25, 0.27, 0.28, 0.32][i],
      rainMm: [20, 0, 10, 30, null, 5][i],
    }),
    support: { unit: "m³/m³", depthCm: 5 },
    values: [0.23, 0.22, 0.26, 0.24, 0.32, null],
  },
  frost: {
    inputs: (i) => ({
      forecastC: [2, -1, 3, 1, 2, 5][i],
      hollow: [true, false, true, false, null, true][i],
    }),
    support: { unit: "°C", heightCm: 150 },
    values: [-1, 0, 4, 0, -2, null],
  },
};

export function fixture(target) {
  const trial = trials[target];
  return {
    development: [{ site: "reference", block: "west" }],
    through: "2023-12-31T00:00:00Z",
    rows: trial.values.map((value, i) => {
      const site = "plot-" + (i + 1),
        year = i < 3 ? 2025 : 2026;
      return {
        site,
        block: i % 2 ? "north" : "south",
        issued: year + "-04-15T06:00:00Z",
        inputs: {
          source: "synthetic-inputs-" + target,
          version: "1",
          available: year + "-04-15T05:00:00Z",
          unit: "event",
          ...trial.support,
          ...trial.inputs(i),
        },
        observation: {
          target,
          site,
          time: year + "-04-16T06:00:00Z",
          source: "synthetic-observer-" + site,
          method: trial.support ? "station" : "field",
          confirmed: true,
          uncertaintyM: 2,
          quality: value === null ? "missing" : "pass",
          unit: "event",
          ...trial.support,
          value,
        },
      };
    }),
  };
}

if (import.meta.main) {
  for (const target of Object.keys(trials))
    console.log(
      JSON.stringify({
        synthetic: true,
        target,
        ...evaluate(target, fixture(target)),
      }),
    );
}
