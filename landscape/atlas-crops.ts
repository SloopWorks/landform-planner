import { strFromU8, unzlibSync } from "fflate";
import {
  layout,
  hlsRaster,
  occurrence,
  raster,
  request,
  envelope,
  type Layout,
  type Values,
} from "./atlas-crops-raster.ts";
import { registerMap, verifiedHls } from "./atlas-comparison.ts";
import type { AtlasState } from "./atlas.ts";
import { fields } from "./atlas-crops-fields.ts";
import { sceneDate } from "../shared/evidence/hls.ts";
import { ProviderError } from "../shared/evidence/transport.ts";
import { atlasSources } from "../shared/sources/atlas.ts";
import { cropStop, invalidatesLayer, landCover, landCoverPlan, type AnnualOptions } from "./atlas-annual.ts";
import type { AtlasFeature, AtlasFrame, AtlasGrid, AtlasLayer } from "../shared/providers/atlas-contract.ts";
import type { Frame, XY } from "./types.ts";
import { contains, bounds } from "./model.ts";
import { fmt } from "./markup.ts";
import study from "./atlas-crops-study.json" with { type: "json" };
import crops from "./atlas-crops-legend.json" with { type: "json" };

export const cropIds = ["cdl", "nlcd", "csb", "hls", "jrc", "rap", "opera", "worldcereal"];
type Legend = AtlasGrid["legend"];
function legend(rows: [number, string, string][]): Legend {
  return rows.map(([value, label, color]) => ({ value, label, color: "#" + color }));
}
const cover = legend([
  [11, "Open water", "466b9f"],
  [12, "Perennial ice or snow", "d1def8"],
  [21, "Developed open space", "e6b9ae"],
  [22, "Low intensity development", "df8174"],
  [23, "Medium intensity development", "bf3c36"],
  [24, "High intensity development", "830618"],
  [31, "Barren", "b3aca4"],
  [41, "Deciduous forest", "79b474"],
  [42, "Evergreen forest", "1c613e"],
  [43, "Mixed forest", "459950"],
  [52, "Shrubland", "b89f63"],
  [71, "Grassland", "e8dfad"],
  [81, "Pasture or hay", "d8c74a"],
  [82, "Cultivated crops", "ab7142"],
  [90, "Woody wetlands", "72a6ae"],
  [95, "Herbaceous wetlands", "9bcbd3"],
]);
const greenness = legend([
  [-0.001, "≤-0.001", "645583"],
  [0.2, ">-0.001 to ≤0.2", "e5c78a"],
  [0.4, ">0.2 to ≤0.4", "adcf70"],
  [0.6, ">0.4 to ≤0.6", "529951"],
  [1, ">0.6 to ≤1", "185335"],
]);
const water = legend([
  [0, "No detections", "dfdfc7"],
  [25, "Up to 25%", "a0d9dc"],
  [50, "25 to 50%", "55b6cf"],
  [75, "50 to 75%", "207da7"],
  [100, "Above 75%", "174377"],
]);
const radar = legend([
  [0, "Land", "c7c8ad"],
  [1, "Open water", "116ea4"],
  [3, "Inundated vegetation", "45a86b"],
]);
// Give the generic USDA forest and development colors distinct subtype shades.
const cropLegend = crops.map((c) => ({
  ...c,
  label: c.label.trim(),
  color: cover.find((v) => v.value + 100 === c.value)?.color ?? c.color,
}));
const available = (v: Values) => v.filter((n): n is number => n !== null && Number.isFinite(n));
function median(v: Values) {
  const a = available(v).sort((x, y) => x - y),
    i = a.length >> 1;
  return a.length ? Math.round((a[i] + a[(a.length - 1) >> 1]) * 500) / 1000 : null;
}
function summary(values: Values, classes: Legend) {
  const counts = new Map<number, number>();
  for (const k of available(values)) counts.set(k, 1 + (counts.get(k) ?? 0));
  const total = available(values).length;
  const ordered = [...counts].sort((a, b) => b[1] - a[1]);
  const legend = ordered.map(
    ([k]) => classes.find((c) => c.value === k) ?? { value: k, label: "Class " + k, color: "#766491" },
  );
  const description = ordered
    .slice(0, 2)
    .map(([, n], i) => legend[i].label + " " + Math.round((100 * n) / total) + "%")
    .join(" · ");
  return { description, legend };
}

// Bound upstream load. A missing response never becomes an empty or zero-valued frame.
async function batch<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  signal: AbortSignal,
  hlsPass?: "catalog" | "maps",
) {
  const results: (R | undefined)[] = new Array(items.length);
  let next = 0,
    failed = 0;
  let stopped: Error | undefined;
  async function run() {
    while (!stopped && next < items.length) {
      signal.throwIfAborted();
      const i = next++;
      try {
        results[i] = await fn(items[i]);
      } catch (cause) {
        signal.throwIfAborted();
        stopped = cropStop(stopped, cause);
        failed++;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(2, items.length) }, run));
  signal.throwIfAborted();
  if (stopped) {
    if (hlsPass || invalidatesLayer(stopped) || !results.some((item) => item !== undefined)) throw stopped;
    failed += items.length - next;
  }
  if (hlsPass !== "maps" && failed === items.length && failed > 0)
    throw Error("The provider could not return data for this study.");
  return { items: results.filter((r): r is R => r !== undefined), failed };
}
function period(dates: string[]) {
  return dates.length > 1 ? dates[0] + " – " + dates.at(-1) : dates[0] || "No dates";
}
function gap(n: number) {
  return n ? " " + n + " source requests failed." : "";
}
function spacing(plan: Layout, res: number) {
  const step = Math.max(plan.grid.width / plan.grid.columns, plan.grid.height / plan.grid.rows) * 0.3048;
  return res + " m source" + (step > res * 1.2 ? " · " + Math.round(step) + " m samples" : "");
}
type MapFrame = AtlasFrame & { grid: AtlasGrid };
async function annual(
  id: "cdl" | "nlcd",
  frame: Frame,
  signal: AbortSignal,
  options: AnnualOptions,
): Promise<AtlasLayer> {
  const cdl = id === "cdl";
  const registration = cdl ? undefined : landCoverPlan(frame, signal, options.previous);
  const coarse = registration?.layout ?? layout(frame, 30);
  const fine = cdl ? layout(frame, 10) : undefined;
  async function read(year: number, deadline?: number): Promise<MapFrame> {
    const plan = year >= 2024 && fine ? fine : coarse;
    const { values, proof, dimensions, pixels, epoch } = await raster(id + "/" + year, plan, signal, deadline);
    const details = summary(values, cdl ? cropLegend : cover);
    if (!cdl && details.legend.some((k) => !cover.some((entry) => entry.value === k.value)))
      throw Error("Unexpected land cover classes. Review the source edition.");
    const source = spacing(plan, cdl && year >= 2024 ? 10 : 30);
    const item: MapFrame = {
      date: cdl || proof ? String(year) : "Unverified",
      grid: { ...plan.grid, values, legend: details.legend },
      summary: source + " · " + (details.description || "No valid classes"),
      ...(cdl
        ? {}
        : {
            annual: {
              requestedYear: year,
              verifiedYear: proof?.year ?? null,
              retrieved: new Date().toISOString(),
              asset: proof && String(proof.item),
              release: proof?.release,
              valid: available(values).length,
              total: plan.indices.length,
            },
          }),
    };
    return proof ? registerMap(item, plan, dimensions, pixels, { epoch }) : item;
  }
  if (registration)
    return landCover(options, signal, read, (frames) => registration.bind(annualLayer(id, frames)));
  const { items, failed } = await batch(
    Array.from({ length: 18 }, (_, i) => 2008 + i),
    (year) => read(year),
    signal,
  );
  return annualLayer(
    id,
    items.filter((x) => x.grid.legend.length),
    failed,
  );
}

// Keep the chart linear in the number of loaded years as history arrives.
const fractions = new WeakMap<AtlasGrid, Map<number, number>>();
function percent(grid: AtlasGrid, code: number) {
  let shares = fractions.get(grid);
  if (!shares) {
    shares = new Map();
    const cells = available(grid.values);
    for (const value of cells) shares.set(value, (shares.get(value) ?? 0) + 1);
    for (const [id, n] of shares) shares.set(id, Math.round((1000 * n) / cells.length) / 10);
    fractions.set(grid, shares);
  }
  return shares.get(code) ?? 0;
}

function annualLayer(id: "cdl" | "nlcd", frames: MapFrame[], failed = 0): AtlasLayer {
  const cdl = id === "cdl";
  const dated = frames.filter((f) => f.annual?.verifiedYear !== null);
  const dates = dated.map((f) => f.date);
  const series: [number, string][] = cdl
    ? [
        [176, "Grassland or pasture"],
        [5, "Soybeans"],
        [1, "Corn"],
      ]
    : [
        [41, "Deciduous forest"],
        [42, "Evergreen forest"],
        [81, "Pasture or hay"],
        [82, "Cultivated crops"],
      ];
  return {
    id,
    date: dated.length < frames.length ? "Unverified" : period(dates),
    credit: cdl ? "USDA NASS · Cropland Data Layer" : "USGS Annual NLCD · Esri Living Atlas",
    evidence: "mapped",
    scope: "study",
    empty: !frames.length,
    frames,
    summary:
      dated.length < frames.length
        ? "Preview only. The provider did not confirm the year."
        : frames.length
          ? frames.length +
            (frames.length === 1 ? " annual map." : " annual maps.") +
            " Percentages describe classified samples inside the study."
          : "No classified samples in the study.",
    note:
      (cdl
        ? "30 m through 2023 and 10 m from 2024. A change in resolution can change mapped crop shares. CDL also informs the estimated field edges."
        : "30 m land cover. Narrow features can be missed. Check release changes before comparing years.") +
      gap(failed),
    metrics: [
      ["Years mapped", String(dated.length)],
      ["Class share", "Sample count"],
    ],
    series: series
      .map(([code, label]) => ({
        label,
        dates,
        unit: "%",
        values: dated.map((f) => percent(f.grid, code)),
      }))
      .filter((s) => s.values.some((v) => v > 0)),
  };
}

interface Scene {
  id: string;
  cloud: number;
  date: string;
}

export function hlsReference(a: AtlasState, frame: AtlasFrame, id = a.id) {
  return id === "hls" && a.origin.hls !== "sample" && !verifiedHls(frame);
}

export function timelineDate(a: AtlasState, frame: AtlasFrame) {
  return frame.date + (hlsReference(a, frame) ? " · Visual only" : "");
}

function vegetationSummary(verified: number, clear: number, references: number) {
  if (!verified) return references ? "Visual only. Resized maps cannot establish coverage." : "No HLS dates found.";
  const support = verified === 1
    ? `${clear ? "Clear" : "No clear"} vegetation samples at study cell centers on the verified date.`
    : `${clear} of ${verified} ${references ? "verified " : ""}dates have clear vegetation samples at study cell centers.`;
  if (!references) return support + (verified > 1 ? " Compare similar seasons." : "");
  return support + (references === 1 ? " One visual reference." : ` ${references} visual references.`);
}

async function vegetation(frame: Frame, signal: AbortSignal): Promise<AtlasLayer> {
  const plan = layout(frame, 30),
    now = new Date().getUTCFullYear(),
    pageSize = 250;
  const catalogs = await batch(
    [now - 1, now],
    async (year) => {
      const scenes: Scene[] = await (await request("scenes/" + year, plan.bbox, signal)).json();
      if (
        !Array.isArray(scenes) ||
        scenes.length > pageSize ||
        scenes.some(
          (s) =>
            !s ||
            typeof s.id !== "string" ||
            typeof s.date !== "string" ||
            !s.date.startsWith(year + "-") ||
            sceneDate(s.id) !== s.date ||
            !Number.isFinite(s.cloud) ||
            s.cloud < 0 ||
            s.cloud > 100,
        )
      )
        throw Error("Unexpected HLS catalog.");
      return scenes;
    },
    signal,
    "catalog",
  );
  const months = new Map<string, Scene[]>();
  for (const scene of catalogs.items.flat().sort((a, b) => a.cloud - b.cloud || a.id.localeCompare(b.id))) {
    const key = scene.date.slice(0, 7);
    const candidates = months.get(key) ?? [];
    if (!candidates.some((c) => c.id === scene.id)) candidates.push(scene);
    months.set(key, candidates);
  }
  async function read(scene: Scene) {
    const { values, moisture, water, dimensions, pixels, observation } = await hlsRaster(
      scene.id,
      plan,
      signal,
    );
    // Resized pixels still paint the preview, but cannot establish clear support.
    const count = available(values).length;
    const native = !!observation;
    // Keep the ratio intact. Three decimal places distinguish even one
    // clear or missing center on the largest (160 × 160) study grid.
    const valid = native ? (100 * count) / plan.indices.length : null;
    const chain = observation?.proof.processing;
    const details = chain && [
      chain.level, chain.version && "version " + chain.version,
      chain.software?.replaceAll("+", ", "), chain.partial && "partial band record",
    ].filter(Boolean).join(" · ");
    const item: MapFrame = {
      date: scene.date,
      grid: { ...plan.grid, values, legend: greenness, ramp: true, unit: "NDVI" },
      summary:
        scene.id +
        " · " +
        (valid !== null
          ? `${count} of ${plan.indices.length} clear vegetation samples at study cell centers (${fmt(valid, 3)}%) · 30 m native grid`
          : "Visual only. Native grid unverified.") +
        (details ? " · Processing " + details : ""),
    };
    if (observation) registerMap(item, plan, dimensions, pixels, observation);
    // A repeated study center cannot give a native cell another vote in
    // either a median or the monthly tie-break. Each index has its own mask.
    const seen = new Set<number>();
    let secondary = 0;
    const unique = plan.indices.filter((i) => {
      if (seen.has(pixels[i])) return false;
      seen.add(pixels[i]);
      if (water) {
        if (moisture[i] !== null) secondary++;
        if (water[i] !== null) secondary++;
      }
      return true;
    });
    const center = (v: Values) => (native ? median(unique.map((i) => v[i])) : null);
    return {
      item,
      native,
      count,
      secondary,
      usable: count > 0 || secondary > 0,
      complete: native && count === plan.indices.length && secondary === 2 * unique.length,
      valid,
      ndvi: center(values),
      ndmi: center(moisture),
      mndwi: water ? center(water) : null,
    };
  }

  type Reading = Awaited<ReturnType<typeof read>>;
  function prefer(row: Reading, old: Reading) {
    // A visible preview beats a blank map. Prefer native measurements
    // when both are usable, and the verified mask when both are blank.
    if (row.usable !== old.usable) return row.usable;
    if (row.native !== old.native) return row.native;
    if (row.count !== old.count) return row.count > old.count;
    return row.secondary > old.secondary;
  }

  // Each round gives unfinished months one turn. The first pass and ties
  // keep calendar order. Failed reads spend a turn just like cloudy scenes.
  const candidates = [...months.values()].sort(([a], [b]) => a.date.localeCompare(b.date));
  const winners = new Map<string, Reading>();
  const current = (s: Scene) => winners.get(s.date.slice(0, 7));
  const coverage = (s: Scene) => {
    const row = current(s);
    if (!row) return -1;
    return row.native ? row.count : 0;
  };
  const limit = 24;
  let attempts = 0,
    failed = 0;
  for (let round = 0; attempts < limit; round++) {
    const next = candidates
      .map((month) => month[round])
      .filter((s) => s && !current(s)?.complete)
      .sort((a, b) => coverage(a) - coverage(b))
      .slice(0, limit - attempts);
    if (!next.length) break;
    const result = await batch(next, read, signal, "maps");
    attempts += next.length;
    failed += result.failed;
    for (const row of result.items) {
      const key = row.item.date.slice(0, 7);
      const old = winners.get(key);
      // Preserve the initial cloud and scene-ID order on equal support.
      if (!old || prefer(row, old)) winners.set(key, row);
    }
  }
  const items = [...winners.values()].sort((a, b) => a.item.date.localeCompare(b.item.date));
  if (!items.length && candidates.length)
    throw Error("No usable HLS image. Check scene identity, bands and grid registration.");
  const dates = items.map((x) => x.item.date);
  const verified = items.filter((x) => x.native);
  const clear = verified.filter((x) => x.count > 0).length;
  const references = items.length - verified.length;
  const alternatives = attempts - candidates.length;
  const untried = candidates.reduce((n, month) => n + month.length, 0) - attempts;
  return {
    id: "hls",
    scope: "study",
    date: period(dates),
    credit:
      "NASA HLS S30 v2.0 · DOI 10.5067/HLS/HLSS30.002 · Microsoft Planetary Computer" +
      (dates.length
        ? " · Contains modified Copernicus Sentinel data " +
          [...new Set(dates.map((date) => date.slice(0, 4)))].join(", ")
        : ""),
    evidence: references && !verified.length ? "reference" : "observed",
    empty: !items.some((x) => x.usable),
    summary: vegetationSummary(verified.length, clear, references),
    note:
      `One catalog page per UTC year (${now - 1} and ${now}, up to ${pageSize} records each) may omit scenes.` +
      (attempts === limit ? " Scene limit reached." : "") +
      (untried
        ? ` ${untried} returned scene${untried === 1 ? "" : "s"} untried.`
        : attempts ? " All returned scenes attempted." : "") +
      " One scene shown per month, ranked by clear NDVI centers, then distinct NDMI and MNDWI readings. Cloud, shadow, snow, high aerosol and uncertain pixels stay blank. Water flags exclude NDVI greenness and NDMI vegetation moisture. MNDWI suggests possible water. It cannot establish flooding." +
      (verified.some(x => x.item.date < "2025-07-01")
        ? " Older S30 processing can miss data loss or leave artifacts near swath edges. Cross-check other dates."
        : "") +
      (references
        ? " A resized reference appears only if no checked native scene yielded an index at a study center that month. Its pixels can repeat and never count toward coverage, medians or change."
        : "") +
      gap(catalogs.failed + failed),
    metrics: [
      ["Resolution", spacing(plan, 30)],
      ["Dates with clear centers", verified.length ? String(clear) : "Unknown"],
      ["Scenes checked", `${attempts} of ${limit} allowed · ${alternatives} alternative${alternatives === 1 ? "" : "s"}`],
    ],
    frames: items.map((x) => x.item),
    series: [
      { label: "Median greenness", unit: "NDVI", dates, values: items.map((x) => x.ndvi) },
      { label: "Median moisture", unit: "NDMI", dates, values: items.map((x) => x.ndmi) },
      { label: "Valid greenness samples", unit: "%", dates, values: items.map((x) => x.valid) },
      ...(verified.length
        ? [{ label: "Median water index", unit: "MNDWI", dates, values: items.map((x) => x.mndwi) }]
        : []),
    ],
  };
}

async function surfaceWater(frame: Frame, signal: AbortSignal): Promise<AtlasLayer> {
  const plan = layout(frame, 30),
    values = await occurrence(plan, signal),
    samples = available(values);
  return {
    id: "jrc",
    date: "1984–2024",
    scope: "study",
    credit: "EC JRC / Google · Global Surface Water v1.5",
    evidence: "mapped",
    empty: !samples.length,
    summary: samples.length
      ? "Water detected in up to " + Math.max(...samples) + "% of valid observations at sampled cells."
      : "No valid water occurrence samples.",
    note: "Landsat can miss small ponds or water under trees. Zero detections cannot rule out water. Observation counts vary by location.",
    metrics: [
      ["Source", spacing(plan, 30)],
      ["Sampled cells", String(samples.length)],
    ],
    frames: [
      {
        date: "2024",
        grid: { ...plan.grid, values, legend: water, ramp: true, unit: "%" },
        summary: "1984–2024 water occurrence",
      },
    ],
  };
}

// CMR supplies the GIBS request key. GIBS may return the nearest available
// time, so keep the original sortable keys separate from the display labels.
export function radarDay(date: string, multiple = false) {
  return (multiple ? "Requested catalog days " : "Requested catalog day ") + date;
}
const radarSummary = (count: number) =>
  "Mapped samples in " + count + (count === 1 ? " radar preview." : " radar previews.");
const radarNote =
  "Previews cannot measure water depth or changes in extent. Unrecognized colors, gaps and radar masks stay blank. A land classification can miss small ponds.";

function radarCredit(frames: AtlasFrame[], retrieved: string) {
  const product = "NASA/JPL OPERA DSWx-S1 v1 · PO.DAAC DOI 10.5067/OPDSWS1-L3V1";
  if (!frames.length) return product + " · NASA CMR";
  const years = [...new Set(frames.map((f) => f.date.slice(0, 4)))];
  return (
    product +
    " · Contains modified Copernicus Sentinel data " +
    years.join(", ") +
    " (based on requested catalog days from NASA CMR)" +
    " · Preview imagery provided by NASA’s Global Imagery Browse Services (GIBS), part of NASA’s Earth Science Data and Information System (ESDIS)." +
    " Retrieved " +
    retrieved
  );
}

async function radarWater(frame: Frame, signal: AbortSignal): Promise<AtlasLayer> {
  const target = 31.25;
  const plan = layout(frame, target);
  const days: string[] = await (await request("radar", plan.bbox, signal)).json();
  const receipts = new Set<string>();
  const { items, failed } = await batch(
    days.sort(),
    async (date) => {
      const { values } = await raster("opera/" + date, plan, signal);
      const valid = available(values),
        wet = valid.filter((v) => v === 1 || v === 3).length;
      if (valid.length) receipts.add(new Date().toISOString().slice(0, 10));
      return {
        date,
        grid: { ...plan.grid, values, legend: radar },
        summary: wet + " water or inundated vegetation samples out of " + valid.length + " mapped",
        valid: valid.length,
      };
    },
    signal,
  );
  const frames = items.filter((x) => x.valid).map(({ date, grid, summary }) => ({ date, grid, summary }));
  return {
    id: "opera",
    date: period(frames.map((x) => x.date)),
    scope: "study",
    evidence: "mapped",
    credit: radarCredit(frames, [...receipts].sort().join(", ") + " UTC"),
    frames,
    empty: !frames.length,
    summary: radarSummary(frames.length),
    note: radarNote + gap(failed),
    metrics: [
      ["Preview", spacing(plan, 30) + " · " + target + " m target"],
      ["Catalog days checked", String(days.length)],
    ],
  };
}
async function production(frame: Frame, signal: AbortSignal): Promise<AtlasLayer> {
  const rows: [string, number | null, number | null, number | null][] = await (
    await request("rap", envelope(frame), signal)
  ).json();
  const dates = rows.map((row) => row[0]);
  const series = ["Herbaceous production", "Annual grasses and forbs", "Perennial grasses and forbs"].map(
    (label, i) => ({
      label,
      unit: "lb/ac",
      dates,
      values: rows.map((row) => {
        const v = row[[3, 1, 2][i]];
        return typeof v === "number" && v >= 0 ? Math.round(v * 10) / 10 : null;
      }),
    }),
  );
  const count = available(series[0].values).length;
  return {
    id: "rap",
    date: period(dates.filter((_, i) => series[0].values[i] !== null)),
    credit: "Rangeland Analysis Platform · Production v3",
    scope: "nearby",
    evidence: "modeled",
    series,
    empty: !count,
    summary: count + " modeled 16-day intervals for the surrounding study rectangle after masking.",
    note: "The provider masks cropland, development and water. Other cover can remain. Check pasture conditions before estimating forage available to livestock.",
  };
}

export async function loadCrop(
  id: string,
  frame: Frame,
  signal: AbortSignal,
  options: AnnualOptions = {},
): Promise<AtlasLayer> {
  signal.throwIfAborted();
  const [w, s, e, n] = envelope(frame).split(",").map(Number);
  if ((id === "hls" || id === "opera") && !atlasSources.choose(id))
    throw new ProviderError("retired", "This source is no longer available.");
  if (
    id === "nlcd"
      ? !atlasSources.choose(id, [w, s]) || !atlasSources.choose(id, [e, n])
      : ["cdl", "rap", "csb"].includes(id) && (w < -126 || e > -65 || s < 23 || n > 51)
  )
    throw Error("This map covers the contiguous United States.");
  switch (id) {
    case "cdl":
    case "nlcd":
      return annual(id, frame, signal, options);
    case "hls":
      return vegetation(frame, signal);
    case "csb":
      return fields(frame, signal);
    case "jrc":
      return surfaceWater(frame, signal);
    case "opera":
      return radarWater(frame, signal);
    case "worldcereal": {
      const plan = layout(frame, 10);
      const { values } = await raster("worldcereal", plan, signal);
      const matched = available(values).length;
      return {
        id,
        date: "2021",
        credit: "ESA WorldCereal Consortium · v1 via Terrascope · CC BY 4.0 · sampled preview",
        scope: "study",
        evidence: "mapped",
        empty: matched === 0,
        summary: matched + " samples classified as temporary crops in 2021.",
        metrics: [["Resolution", spacing(plan, 10)]],
        note: "The preview highlights positive matches only. Blank cells combine other land cover and missing data. Import the original classification to inspect other classes.",
        frames: [
          {
            date: "2021",
            grid: { ...plan.grid, values, legend: legend([[100, "Temporary crops", "e47c05"]]) },
          },
        ],
      };
    }
    case "rap":
      return production(frame, signal);
    default:
      throw Error("Import a provider extract to use this dataset.");
  }
}

export function sampleCrops(frame: Frame): AtlasLayer[] {
  const saved = study as { boundary?: number[][]; data?: string };
  if (
    !saved.data ||
    !saved.boundary ||
    saved.boundary.length !== frame.boundary.length ||
    !saved.boundary.every(([x, y, lon, lat], i) => {
      const [a, b] = frame.boundary[i],
        [lng, north] = frame.toGeo(a, b);
      return Math.hypot(a - x, b - y) < 0.001 && Math.hypot(lng - lon, north - lat) < 1e-7;
    })
  )
    return [];
  const layers: AtlasLayer[] = JSON.parse(
    strFromU8(unzlibSync(Uint8Array.from(atob(saved.data), (c) => c.charCodeAt(0)))),
  );
  // The published sample predates receipt credits. Keep its documented collection day on reopen.
  const opera = layers.find((layer) => layer.id === "opera");
  if (opera?.credit === "NASA/JPL OPERA DSWx-S1 · CMR and GIBS" && opera.frames) {
    opera.credit = radarCredit(opera.frames, "2026-12-19");
    opera.summary = radarSummary(opera.frames.length);
    opera.note = radarNote;
    const checked = opera.metrics?.find(([name]) => name === "Dates checked");
    if (checked) checked[0] = "Catalog days checked";
    const preview = opera.metrics?.find(([name]) => name === "Preview");
    if (preview?.[1] === "31.25 m source") preview[1] = "30 m source · 31.25 m target";
  }
  return layers;
}

// Sample the same clipped 2023 block through time. Share counts local sample
// centres, without extrapolating from a partial block to the full field.
const histories = new WeakMap<AtlasGrid, WeakMap<AtlasFeature, ReturnType<typeof dominant>>>();
function dominant(grid: AtlasGrid, paths: AtlasFeature["paths"]) {
  const b = bounds(paths[0]);
  const dx = grid.width / grid.columns,
    dy = grid.height / grid.rows;
  const counts = new Map<number, number>();
  let total = 0,
    samples = 0;
  for (let i = 0; i < grid.values.length; i++) {
    const x = grid.left + ((i % grid.columns) + 0.5) * dx,
      y = grid.top + (Math.floor(i / grid.columns) + 0.5) * dy;
    if (x < b.left || x > b.left + b.width || y < b.top || y > b.top + b.height || !contains([x, y], paths))
      continue;
    total++;
    const value = grid.values[i];
    if (value === null || !Number.isFinite(value)) continue;
    samples++;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  const code = samples && ranked[0][1] !== ranked[1]?.[1] ? ranked[0][0] : null;
  const label = !samples
    ? "No samples"
    : code === null
      ? "Mixed"
      : (grid.legend.find((c) => c.value === code)?.label ?? "Class " + code);
  return {
    code,
    label,
    share: samples ? Math.round((1000 * ranked[0][1]) / samples) / 10 : null,
    samples,
    total,
  };
}
export function cropHistory(cdl: AtlasLayer | undefined, csb: AtlasLayer | undefined, point: XY) {
  if (cdl?.id !== "cdl" || csb?.id !== "csb" || !cdl.frames?.length) return null;
  const feature = csb.features?.find(
    (f) => f.kind === "polygon" && f.paths[0]?.length && contains(point, f.paths),
  );
  if (!feature) return null;
  const years = cdl.frames
    .flatMap(({ date, grid }) => {
      if (!grid) return [];
      let cache = histories.get(grid);
      if (!cache) {
        cache = new WeakMap();
        histories.set(grid, cache);
      }
      let row = cache.get(feature);
      if (!row) {
        row = dominant(grid, feature.paths);
        cache.set(feature, row);
      }
      return [{ date, ...row }];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
  return years.length
    ? { field: String(feature.properties?.field ?? ""), label: feature.label, years }
    : null;
}
