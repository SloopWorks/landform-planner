// Illustrative, fixed rules. No training or contact with a provider.
const targets = {
  crossing: { unit: "event" },
  persistence: { unit: "event" },
  vegetation: { unit: "event" },
  moisture: { unit: "m³/m³", depthCm: 5 },
  frost: { unit: "°C", heightCm: 150 },
};
const probability = (flag) => (flag ? 0.75 : 0.25);
const inRange = (n, low, high) => Number.isFinite(n) && n >= low && n <= high;
const tag = (s) => typeof s === "string" && s.trim() === s && s.length > 0;
const bool = (x) => typeof x === "boolean";

function predict(target, x) {
  switch (target) {
    case "crossing":
      if (x.routeComplete === true && bool(x.concentrated) && bool(x.roadBarrier))
        return [probability(x.concentrated), probability(x.concentrated && x.roadBarrier)];
      break;
    case "persistence":
      if (x.waterAtIssue === true && bool(x.outletObserved)) return [0.75, probability(!x.outletObserved)];
      break;
    case "vegetation":
      if (x.sameStage === true && x.clear === true && inRange(x.ndviDelta, -2, 2))
        return [0.25, probability(x.ndviDelta <= -0.15)];
      break;
    case "moisture":
      if (inRange(x.priorVwc, 0, 1) && inRange(x.rainMm, 0, 1000))
        return [x.priorVwc, Math.min(1, x.priorVwc + Math.min(0.05, x.rainMm * 0.002))];
      break;
    case "frost":
      if (inRange(x.forecastC, -90, 60) && bool(x.hollow))
        return [x.forecastC, x.forecastC - (x.hollow ? 2 : 0)];
  }
  return null;
}

function utc(value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().replace(".000Z", "Z") !== value)
    throw new Error("Use a valid UTC instant");
  return time;
}

function score(pairs, column, binary) {
  if (!pairs.length) return null;
  const errors = pairs.map((row) => row[column] - row[2]);
  const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
  const mse = mean(errors.map((x) => x * x));
  if (!binary)
    return {
      bias: mean(errors),
      mae: mean(errors.map(Math.abs)),
      rmse: Math.sqrt(mse),
    };
  return {
    brier: mse,
    falsePositives: pairs.filter((row) => row[column] >= 0.5 && row[2] === 0).length,
    falseNegatives: pairs.filter((row) => row[column] < 0.5 && row[2] === 1).length,
    calibration: [false, true].map((high) => {
      const bin = pairs.filter((row) => (high ? row[column] >= 0.5 : row[column] < 0.5));
      return {
        n: bin.length,
        predicted: bin.length ? mean(bin.map((row) => row[column])) : null,
        observed: bin.length ? mean(bin.map((row) => row[2])) : null,
      };
    }),
  };
}

// Each observation is matched to one prospective 24-hour forecast. The
// release time is the latest availability of any input, including revisions.
export function evaluate(target, { development, through, rows }) {
  if (
    !Object.hasOwn(targets, target) ||
    !development.length ||
    !rows.length ||
    !development.every((r) => tag(r.site) && tag(r.block))
  )
    throw new Error("Missing trial design");
  const spec = targets[target];
  const binary = spec.unit === "event";
  const end = utc(through);
  const inputSources = new Set(rows.map((row) => row.inputs.source));
  const matches = (data) =>
    data.unit === spec.unit && data.depthCm === spec.depthCm && data.heightCm === spec.heightCm;
  const seen = new Set(),
    pairs = [],
    visits = [];
  let eligible = 0;
  for (const { site, block, issued, inputs: x, observation: y } of rows) {
    const start = utc(issued);
    const key = JSON.stringify([site, issued]);
    if (
      !tag(site) ||
      !tag(block) ||
      seen.has(key) ||
      development.some((d) => d.site === site || d.block === block) ||
      start - end < 365 * 86400000 ||
      utc(x.available) > start ||
      !matches(x) ||
      !tag(x.source) ||
      !tag(x.version)
    )
      throw new Error("Repeated, unversioned or non-held-out forecast");
    seen.add(key);
    const prediction = predict(target, x);
    const reason = !prediction
      ? "missing evidence"
      : prediction[0] !== prediction[1]
        ? "disagreement"
        : binary && prediction[1] >= 0.5
          ? "flagged"
          : "control";
    visits.push({ site, issued, reason });

    if (
      y.site !== site ||
      y.target !== target ||
      utc(y.time) !== start + 86400000 ||
      !tag(y.source) ||
      inputSources.has(y.source) ||
      (y.method !== "field" && (binary || y.method !== "station")) ||
      y.confirmed !== true ||
      !inRange(y.uncertaintyM, 0, 5) ||
      !matches(y) ||
      !["pass", "missing", "suspect"].includes(y.quality)
    )
      throw new Error("Unconfirmed or incompatible observation");
    if (y.quality !== "pass") continue;
    if (
      !(binary
        ? [0, 1].includes(y.value)
        : target === "moisture"
          ? inRange(y.value, 0, 1)
          : inRange(y.value, -90, 60))
    )
      throw new Error("Invalid measurement");
    eligible++;
    if (prediction) pairs.push([...prediction, y.value]);
  }
  return {
    unit: spec.unit,
    eligible,
    unverified: rows.length - eligible,
    paired: pairs.length,
    abstention: eligible ? (eligible - pairs.length) / eligible : null,
    baseline: score(pairs, 0, binary),
    model: score(pairs, 1, binary),
    visits,
  };
}
