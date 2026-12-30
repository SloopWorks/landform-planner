import { bounds, contains, groups, inRing } from "./model.ts";
import { geologyAt } from "./geology.ts";
import type { Ring, Soil } from "./types.ts";
import { escape } from "./markup.ts";
import type { ViewState } from "./view.ts";

// Match the west–east bounds and 44 / 6 pixel gutters. The soil strip has its own display resolution.
const columns = 256;
const earth = ["#c69055", "#baa47a", "#aa6741", "#9a552b", "#805646"];
const gap = "url(#ls-strata-gap)";

// Intersect each polygon with the transect once. Pairing crossings by parity
// preserves interior holes, disjoint spans and the model's half-open edge rule.
function spans(rings: Ring[], y: number, x: (east: number) => number) {
  const edges: number[] = [];
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = ring[j],
        [c, d] = ring[i];
      if (b > y !== d > y)
        edges.push(Math.max(0, Math.min(columns, Math.ceil(x(a + ((c - a) * (y - b)) / (d - b)) - 0.5))));
    }
  }
  edges.sort((a, b) => a - b);
  return edges;
}

function row<T extends { rings: Ring[] }>(units: T[], y: number, x: (east: number) => number) {
  const samples = new Array<T | undefined>(columns).fill(undefined);
  for (const unit of units) {
    const edges = spans(unit.rings, y, x);
    for (let i = 1; i < edges.length; i += 2) samples.fill(unit, edges[i - 1], edges[i]);
  }
  return samples;
}

function top(soil: Soil | undefined) {
  const h = soil?.horizons.find((h) => h.topCm === 0 && h.bottomCm > 0);
  const k = h?.ksat;
  const value =
    typeof k === "number" && Number.isFinite(k) && k >= 0
      ? k.toLocaleString("en-US", { maximumSignificantDigits: 3 }) + " µm/s"
      : "unknown";
  return [
    soil?.symbol || (soil ? "Soil" : "Unmapped soil"),
    soil?.hsg && soil.symbol !== "HSG " + soil.hsg ? "HSG " + soil.hsg : null,
    h?.texture,
    "Top Ksat " + value,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function strata(v: ViewState): string {
  const {
    site,
    data,
    probe: [east, y],
  } = v;
  const { left, width } = bounds(site.boundary);
  if (!(width > 0) || ![left, width, east, y].every(Number.isFinite)) return "";
  const x = (e: number) => ((e - left) * columns) / width;
  const within = row([{ rings: [site.boundary] }], y, x);
  const soils = data.soils.units,
    rocks = data.geology?.units ?? [];
  if (!soils.length && !rocks.length)
    return (
      '<section class="ls-strata" aria-label="West–east soil and geology"><p>' +
      (v.pending ? "Loading soil and geology…" : "No soil or geologic polygons along this section.") +
      "</p></section>"
    );
  // Soil probing takes the first hit. The geology view paints the last hit on top.
  const soilRow = row(soils.slice().reverse(), y, x),
    rockRow = row(rocks, y, x);
  const here = inRing(v.probe, site.boundary);
  const soil = here ? soils.find((s) => contains(v.probe, s.rings)) : undefined;
  const rock = here && data.geology ? geologyAt(data.geology, v.probe) : undefined;
  const parts = new Map<string, string[]>([[gap, []]]);
  function block(fill: string, start: number, end: number, upper: number, lower: number) {
    const paths = parts.get(fill) ?? [];
    paths.push(`M${start} ${upper}H${end}V${lower}H${start}Z`);
    parts.set(fill, paths);
  }
  const valid = (h: Soil["horizons"][number]) =>
    Number.isFinite(h.topCm) &&
    h.topCm >= 0 &&
    h.topCm < 200 &&
    h.bottomCm > h.topCm &&
    Number.isFinite(h.bottomCm);
  const profiles = soilRow.some((s, k) => within[k] && s?.horizons.slice(0, 24).some(valid));
  for (let i = 0; i < columns;) {
    if (!within[i]) {
      i++;
      continue;
    }
    const start = i,
      s = soilRow[i],
      r = rockRow[i];
    do {
      i++;
    } while (i < columns && within[i] && s === soilRow[i] && r === rockRow[i]);
    const color = r?.color;
    block(color && /^#[0-9a-f]{6}$/i.test(color) ? color : gap, start, i, 4, 17);
    block(s?.hsg && Object.hasOwn(groups, s.hsg) ? groups[s.hsg] : gap, start, i, 22, 35);
    if (!profiles) continue;
    block(gap, start, i, 44, 124);
    // A grey interval stays visible if the survey omits a depth. Never
    // interpolate between neighboring components or extend the last horizon.
    for (const [j, h] of (s?.horizons ?? []).slice(0, 24).entries()) {
      if (!valid(h)) continue;
      const depth = (cm: number) => +(44 + Math.min(200, cm) * 0.4).toFixed(2);
      block(earth[j % earth.length], start, i, depth(h.topCm), depth(h.bottomCm));
    }
  }
  const height = profiles ? 132 : 40;
  const marker = +Math.max(0, Math.min(columns, x(east))).toFixed(2);
  const rockName = rock?.name || "Unmapped geology";
  const summary = escape(rockName + " · " + top(soil));
  const axis = profiles
    ? [0, 50, 100, 150, 200]
        .map((cm) => `<text y="${48 + cm * 0.4}" x="0">${cm}${cm === 0 ? " cm" : ""}</text>`)
        .join("")
    : "";
  const fields = [...parts.entries()]
    .map(([color, paths]) => `<path fill="${color}" d="${paths.join("")}"/>`)
    .join("");
  return `<section class="ls-strata" aria-label="West–east soil and geology">
    <div style="display:grid;grid-template-columns:44px minmax(0,1fr) 6px">
    <svg width="44" height="${height}" aria-hidden="true" fill="#405b4e" font-size="11"><text x="0" y="14">Map</text><text x="0" y="33">HSG</text>${axis}</svg>
    <svg width="100%" height="${height}" viewBox="0 0 256 ${height}" preserveAspectRatio="none" role="img" aria-label="West to east. Geologic map, hydrologic soil group and representative depths. At probe · ${summary}">
    <defs><pattern id="ls-strata-gap" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="#eff1ed"/><path d="M0 6L6 0" stroke="#c7cec6"/></pattern></defs>
    ${fields}
    ${profiles ? '<path d="M0 64H256M0 84H256M0 104H256" stroke="#563d28" opacity=".45" stroke-dasharray="2 3"/>' : ""}
    <path d="M${marker} 4V${height - 6}" stroke="white" stroke-width="3"/><path d="M${marker} 4V${height - 6}" stroke="#16392d" stroke-width="1.4"/>
    <circle cx="${marker}" cy="6" r="3.6" fill="#ffbd49" stroke="#16392d"/>
    </svg></div>
    <p><b>At probe</b> · ${summary}</p>
    <p>Map shows geology by location only. HSG is the hydrologic soil group. ${profiles ? "Bands show representative horizons below ground." : "No mapped horizons along this section."} Hatching means unknown.</p>
  </section>`;
}
