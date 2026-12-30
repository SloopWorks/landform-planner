import type { Horizon, SoilComponent, SoilProperty, SoilRange } from "../shared/providers/types.ts";
import { UpstreamStatus } from "./providers/atlas-response.ts";

type Row = Record<string, unknown>;
type Query = (limit: number, sql: string) => Promise<Row[]>;

export function label(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 300) return null;
  return v.trim() || null;
}
export function measurement(v: unknown, max = Infinity): number | null {
  if (!((typeof v === "string" && v.trim()) || typeof v === "number")) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
}
export function numericId(value: unknown): string {
  const text = String(value);
  if (!/^\d{1,18}$/.test(text)) throw new Error("Unexpected provider key.");
  return text;
}

// SSURGO columns. Numeric triplets are low, representative, high. A low/high
// observation is not a statistical confidence interval or a boundary surface.
const properties: Record<SoilProperty, string> = {
  topCm: "hzdept",
  bottomCm: "hzdepb",
  ksat: "ksat",
  sandPct: "sandtotal",
  siltPct: "silttotal",
  clayPct: "claytotal",
  fragmentsPct: "fragvol",
  omPct: "om",
  ph: "ph1to1h2o",
  bulkDensity: "dbthirdbar",
  awc: "awc",
  fieldCapacityPct: "wthirdbar",
  wiltingPointPct: "wfifteenbar",
  saturationPct: "wsatiated",
};
const fields = Object.keys(properties) as SoilProperty[];
const suffixes = ["_l", "_r", "_h"];
const horizonColumns = fields
  .flatMap((field) => {
    const source = properties[field];
    return suffixes.map((suffix) => (source === "fragvol" ? "f." : "h.") + source + suffix);
  })
  .join(",");
// A horizon can have several size classes of fragments. Aggregate once by
// horizon. Suppress partial sums and physically impossible totals over 100%.
const fragmentColumns = suffixes
  .map((s) => {
    const name = "fragvol" + s;
    return "CASE WHEN COUNT(" + name + ")=COUNT(*) THEN SUM(" + name + ") END AS " + name;
  })
  .join(",");

function range(row: Row, field: string, max?: number): SoilRange | undefined {
  const low = measurement(row[field + "_l"], max),
    high = measurement(row[field + "_h"], max);
  if ((low === null && high === null) || (low !== null && high !== null && low > high)) return undefined;
  return [low, high];
}

function horizon(row: Row): Horizon | undefined {
  const topCm = measurement(row.hzdept_r),
    bottomCm = measurement(row.hzdepb_r);
  if (topCm === null || bottomCm === null || bottomCm <= topCm) return;
  const result: Horizon = {
    name: label(row.hzname),
    topCm,
    bottomCm,
    texture: label(row.texdesc) ?? "Unknown",
    ksat: measurement(row.ksat_r),
  };
  const ranges: NonNullable<Horizon["ranges"]> = {};
  for (const field of fields) {
    const source = properties[field];
    const max = field.endsWith("Pct") ? 100 : field === "ph" ? 14 : field === "awc" ? 1 : Infinity;
    if (field !== "topCm" && field !== "bottomCm") result[field] = measurement(row[source + "_r"], max);
    const pair = range(row, source, max);
    if (pair) ranges[field] = pair;
  }
  if (Object.keys(ranges).length) {
    result.ranges = ranges;
    result.rangeKind = "survey-low-high";
  }
  return result;
}

async function horizons(ids: string[], query: Query) {
  const grouped = new Map<string, Horizon[]>();
  if (!ids.length) return grouped;
  const rows = await query(
    2400,
    "h.cokey,h.hzname,t.texdesc," +
      horizonColumns +
      " FROM chorizon h " +
      "LEFT JOIN chtexturegrp t ON t.chkey=h.chkey AND t.rvindicator='Yes' " +
      "OUTER APPLY (SELECT " +
      fragmentColumns +
      " FROM chfrags g WHERE g.chkey=h.chkey) f " +
      "WHERE h.cokey IN (" +
      ids.join(",") +
      ") ORDER BY h.cokey,h.hzdept_r,h.chkey",
  );
  const allowed = new Set(ids);
  for (const row of rows) {
    const id = numericId(row.cokey);
    if (!allowed.has(id)) throw new Error("Unexpected horizon component.");
    const value = horizon(row);
    if (!value) continue;
    const entries = grouped.get(id) ?? [];
    entries.push(value);
    grouped.set(id, entries);
  }
  return grouped;
}

async function components(ids: string[], query: Query) {
  // Keep every restriction and the shallowest reported wet soil by component.
  // The map unit's wtdepannmin and drainage can differ from these values.
  const rows = await query(
    1200,
    "c.mukey,c.cokey,c.compname,c.comppct_r,c.drainagecl,c.hydgrp," +
      "r.reskind,r.resdept_r,r.resdept_l,r.resdept_h,w.water_r,w.water_l,w.water_h " +
      "FROM component c LEFT JOIN corestrictions r ON r.cokey=c.cokey " +
      "OUTER APPLY (SELECT MIN(s.soimoistdept_r) AS water_r," +
      "MIN(s.soimoistdept_l) AS water_l,MIN(s.soimoistdept_h) AS water_h " +
      "FROM comonth m JOIN cosoilmoist s ON s.comonthkey=m.comonthkey " +
      "WHERE m.cokey=c.cokey AND s.soimoiststat='Wet') w " +
      "WHERE c.mukey IN (" +
      ids.join(",") +
      ") ORDER BY c.mukey,c.comppct_r DESC,c.cokey,r.resdept_r,r.reskind",
  );
  const allowed = new Set(ids);
  const owners = new Map<string, string>();
  const byUnit = new Map<string, SoilComponent[]>();
  for (const row of rows) {
    const id = numericId(row.mukey),
      key = numericId(row.cokey);
    if (!allowed.has(id) || (owners.has(key) && owners.get(key) !== id))
      throw new Error("Unexpected survey component.");
    owners.set(key, id);
    const entries = byUnit.get(id) ?? [];
    let entry = entries.find((c) => c.key === key);
    if (!entry) {
      entry = {
        key,
        name: label(row.compname) ?? "Unspecified component",
        share: measurement(row.comppct_r, 100),
        hsg: label(row.hydgrp),
        drainage: label(row.drainagecl),
        waterTableCm: measurement(row.water_r),
        waterRangeCm: range(row, "water"),
        horizons: [],
        restrictions: [],
      };
      entries.push(entry);
      byUnit.set(id, entries);
    }
    const depthCm = measurement(row.resdept_r);
    const pair = range(row, "resdept");
    const kind = label(row.reskind);
    if (kind || depthCm !== null || pair) {
      entry.restrictions.push({
        kind: kind ?? "Unspecified restriction",
        depthCm,
        lowCm: pair?.[0] ?? null,
        highCm: pair?.[1] ?? null,
      });
    }
  }
  return byUnit;
}

function missingProfile(error: unknown) {
  if (error instanceof UpstreamStatus) throw error;
  return null;
}

export async function surveyProfiles(units: Row[], query: Query) {
  const keys = units.map((r) => numericId(r.mukey));
  const dominant = units.flatMap((r) => (r.cokey == null ? [] : [numericId(r.cokey)]));
  const byUnit = (await components(keys, query).catch(missingProfile)) ?? new Map<string, SoilComponent[]>();
  let detailsUnavailable = false;
  // Headers and component lists must agree on the primary identity. If SDA
  // is mid-refresh, retain only the existing primary summary for that unit.
  units.forEach((unit, i) => {
    if (unit.cokey != null && byUnit.get(keys[i])?.[0]?.key !== String(unit.cokey)) {
      detailsUnavailable = true;
      byUnit.delete(keys[i]);
    }
  });
  const all = [
    ...new Set([...dominant, ...Array.from(byUnit.values()).flatMap((list) => list.map((c) => c.key))]),
  ];
  let grouped = await horizons(all, query).catch(missingProfile);
  if (!grouped && all.length > dominant.length) {
    // Preserve primary profiles for large map units even if the full table
    // exceeds the row or byte budget. Do not cache an incomplete result.
    detailsUnavailable = true;
    grouped = await horizons(dominant, query).catch(missingProfile);
  }
  for (const list of byUnit.values()) {
    for (const c of list) c.horizons = grouped?.get(c.key) ?? [];
  }
  return { byUnit, grouped, detailsUnavailable };
}
