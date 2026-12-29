// Synthetic display-only chart. No downloads, exports or changes to a study.
import { imageryCheckpoints } from "../../shared/evidence/imagery-grid.ts";
import { chooseImagery } from "../../landscape/imagery-choice.ts";
import { composePixels } from "../../landscape/imagery-inspect.ts";
import { clipAerial, decodeAerial } from "../../landscape/imagery-raster.ts";
import { mapPlane, sampling } from "../../landscape/imagery-window.ts";
import { syntheticOrtho } from "../../tests/fixtures/private-ortho.mjs";

const west = 557000, north = 4002012, east = west + 32, south = north - 16;
const grid = { epsg: 32617, west, south, east, north, columns: 128, rows: 64 };
const inside = new Uint8Array(grid.columns * grid.rows).fill(1);
const pitch = 0.25;
const widths = [1, 2, 4, 8];
const fineRecord = "2023-06-12";

// Four bands of repeating bars, followed by a ramp rising one byte per column.
function chart(x, y) {
  const width = widths[Math.floor(y / 8) - 1];
  if (!width) return 32 + x;
  return Math.floor(x / width) % 2 ? 224 : 32;
}

async function plane(id, { missing, bias = 0, blur, shift = 0, reduced = false } = {}) {
  const coarse = id === 100;
  const scale = coarse ? 4 : reduced ? 2 : 1;
  const frame = { ...grid, columns: grid.columns / scale, rows: grid.rows / scale };
  const left = id === 202 ? west + 16 : west, right = id === 201 ? east - 16 : east;
  const date = coarse ? "2025-06-12" : fineRecord;
  const request = {
    delivery: "usgs-naip", frame, exposures: [],
    item: {
      id, revision: "a".repeat(64), native: coarse ? 1 : pitch, date, year: Number(date.slice(0, 4)),
      rings: [[[left, north], [right, north], [right, south], [left, south], [left, north]]],
    },
  };
  function pixel(col, row) {
    if (missing) return [249, 249, 249];
    const x = col - shift;
    let value = chart(x, row);
    if (scale > 1) {
      // Box integration on the known target before quantizing the delivery.
      let sum = 0;
      for (let j = 0; j < scale; j++)
        for (let i = 0; i < scale; i++) sum += chart(scale * col + i, scale * row + j);
      value = Math.round(sum / (scale * scale));
    }
    if (blur) {
      // A horizontal 1:2:3:2:1 blur and 25% uniform grey veil before encoding.
      let sum = 0;
      for (let k = -2; k <= 2; k++) sum += (3 - Math.abs(k)) * chart(x + k, row);
      value = Math.round(sum / 12 + 32);
    }
    if (id === 301 && (x === 4 || x === 123) && (row === 4 || row === 59))
      return [value, 255, 1 + Number(x === 123) + 2 * Number(row === 59)];
    return [value + bias, value + bias, value + bias];
  }
  const bytes = syntheticOrtho(
    { dataset: { crs: "EPSG:32617", extent: [west, south, east, north] } },
    { width: frame.columns, height: frame.rows, pixel, tags: { GDAL_NODATA: "249" } },
  );
  const original = await decodeAerial(bytes.buffer, request, new AbortController().signal);
  const mapped = mapPlane(original, frame.columns, frame.rows, grid);
  return { ...clipAerial(mapped, request, grid), overview: coarse };
}

// Read the encoded marks, never the injected shift. Held-out reference locations
// are in metres east and south of the NW edge. No refit or outlier deletion.
function checkpoints({ rgba }) {
  const truth = [[1.125, 1.125], [30.875, 1.125], [1.125, 14.875], [30.875, 14.875]];
  const checks = [];
  let overPitch = 0;
  for (let i = 0; i < inside.length; i++) {
    if (rgba[4 * i + 3] !== 255 || rgba[4 * i + 1] !== 255) continue;
    const code = rgba[4 * i + 2];
    const [x, y] = truth[code - 1];
    const col = i % grid.columns, row = Math.floor(i / grid.columns);
    const ground = [west + x, north - y];
    checks.push({ id: String(code), independent: true, pixel: [col, row], ground });
    if (Math.hypot(pitch * (col + 0.5) - x, pitch * (row + 0.5) - y) > pitch) overPitch++;
  }
  return { ...imageryCheckpoints(grid, checks), overPitch };
}

function bars(sample, left) {
  // Worst signed contrast of any complete aligned pair. Missing support abstains.
  const contrast = widths.map((width, band) => {
    let minimum = Infinity;
    for (let x = left; x < left + 64; x += 2 * width) {
      let sum = 0;
      for (let k = 0; k < width; k++) {
        const y = 12 + 8 * band;
        const dark = sample(x + k, y), bright = sample(x + width + k, y);
        if (dark === null || bright === null) return null;
        sum += bright - dark;
      }
      minimum = Math.min(minimum, sum / width);
    }
    return minimum;
  });
  // Require every wider pattern too, so a single aliased response cannot pass.
  const index = contrast.findIndex((_, i) => contrast.slice(i).every(v => v !== null && v >= 96));
  return { contrast, equivalentM: index === -1 ? null : widths[index] * pitch };
}

function render(items, preference = { priority: "detail" }) {
  const choice = chooseImagery(items, inside, preference);
  const pixels = composePixels(items, choice);
  const sample = (x, y) => {
    const i = 4 * (y * grid.columns + x);
    return pixels[i + 3] === 255 ? pixels[i] : null;
  };
  const transect = y => Array.from({ length: 8 }, (_, k) => sample(60 + k, y));
  const ramp = transect(48);
  const sampleErrors = ramp.slice(3, 5).map((v, k) => v === null ? null : v - (95 + k));
  return {
    ids: items.map(item => item.id), dates: items.map(item => item.date),
    recordDates: items.map(item => item.recordDate ?? null),
    nativeM: items.map(item => item.native), deliveredM: items.map(item => item.delivered),
    resolvedM: items.map(item => item.resolvedM ?? null),
    registration: items.map(item => item.registration),
    valid: choice.valid, selected: choice.selected, covered: choice.covered, classifiedClear: choice.clear,
    opaque: pixels.filter((v, i) => i % 4 === 3 && v === 255).length,
    fallback: choice.fallback.reduce((n, flag) => n + flag, 0),
    reason: choice.reason, reasons: choice.reasons,
    bars: [bars(sample, 0), bars(sample, 64)], finest: transect(12), ramp, sampleErrors,
    stepError: sampleErrors.includes(null) ? null : sampleErrors[1] - sampleErrors[0],
  };
}

export async function opticalBenchmark() {
  const overview = await plane(100), westTile = await plane(201), eastTile = await plane(202);
  const split = [overview, westTile, eastTile];
  const masked = [overview, westTile, await plane(202, { missing: true })];
  const blurred = [overview, westTile, await plane(202, { blur: true })];
  // Explicit second passes with independently evaluated fixture evidence only.
  const measured = blurred.map(item => {
    const supported = render([item]).bars.map(b => b.equivalentM).filter(v => v !== null);
    return supported.length ? { ...item, resolvedM: Math.max(...supported) } : item;
  });
  const aligned = await plane(301), shifted = await plane(301, { shift: 2 });
  const controls = { aligned: checkpoints(aligned), shifted: checkpoints(shifted) };
  const checked = [overview, { ...aligned, ...controls.aligned }];
  return {
    synthetic: true, gridM: sampling(grid), total: inside.length, barWidthsM: widths.map(w => w * pitch),
    overview: render([overview]), split: render(split), recent: render(split, { priority: "recent" }),
    reduced: render([overview, westTile, await plane(202, { reduced: true })]),
    biased: render([overview, westTile, await plane(202, { bias: 12 })]),
    masked: render(masked), interrupted: render([overview, westTile]),
    collection: render(masked, { priority: "detail", collection: "usgs-naip:" + fineRecord }),
    exact: render(masked, { priority: "detail", date: fineRecord }),
    blurred: render(blurred), measured: render(measured),
    controls, aligned: render(checked), unchecked: render([overview, shifted]),
    rejected: render([overview, { ...shifted, ...controls.shifted }]),
    analysis: render(checked, { priority: "analysis" }),
  };
}

if (import.meta.main) console.log(JSON.stringify(await opticalBenchmark(), null, 2));
