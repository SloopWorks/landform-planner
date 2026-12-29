import {
  managedSource,
  atlasSources,
  permissions,
  sourceFor,
  type Destination,
} from "../shared/sources/atlas.ts";
import { evidenceSchema, type SavedEvidence } from "../shared/evidence/receipt.ts";
import { frameFor, type AtlasState } from "./atlas.ts";
import { completeRain } from "../shared/evidence/units.ts";

type Use = Destination | "scene" | "ai";
export function permitted(a: AtlasState, id: string, use: Use) {
  const origin = a.origin[id],
    layer = a.layers[id];
  if (!layer || layer.id !== id || !origin) return false;
  if (layer.frames?.some((f) => f.annual?.verifiedYear === null)) return false;
  // Existing private imports cannot enter shared or remote views. These
  // capabilities are independent of which layers happen to be visible.
  if (use === "scene" || use === "ai")
    return origin === "sample" || (origin === "live" && !managedSource(id));
  if (!managedSource(id))
    return use !== "summary" && (origin === "sample" || origin === "local" || origin === "live");
  return permissions(id, origin, use);
}
export function excluded(a: AtlasState, dest: "offline" | "export") {
  return Object.keys(a.layers).filter((id) => !permitted(a, id, dest));
}

export function atlasFor(a: AtlasState, dest: "offline" | "export"): AtlasState {
  if (a.pending.length) throw Error("Finish or cancel map requests first.");
  const blocked = excluded(a, dest);
  const layers: AtlasState["layers"] = {},
    origin: AtlasState["origin"] = {};
  for (const [id, layer] of Object.entries(a.layers)) {
    if (blocked.includes(id)) continue;
    const registration = sourceFor(id);
    layers[id] = registration && a.origin[id] === "live" ? { ...layer, credit: registration.notice } : layer;
    origin[id] = a.origin[id];
  }
  const visible = a.visible.filter((id) => !blocked.includes(id));
  return {
    ...a,
    visible,
    layers,
    origin,
    offline: dest === "offline",
    playing: false,
    pending: [],
    errors: {},
    notice: blocked.length ? "Excluded from this copy: " + blocked.join(", ") + "." : "",
    nlcdProgress: undefined,
    ...(blocked.includes(a.id) ? { pin: -1, index: 0 } : {}),
  };
}

function climateRecord(a: AtlasState) {
  const weather = a.layers.gridmet?.weather;
  if (!weather || !permitted(a, "gridmet", "summary")) return;
  const values = weather.months.map((month) => month.sum);
  const total = completeRain(values, 12);
  return {
    route: "thredds-precipitation" as const,
    period: weather.period,
    retrieved: weather.retrieved,
    unit: "mm" as const,
    complete: values.filter((n) => n !== null).length,
    total: total === null ? null : Math.round(total * 10) / 10,
  };
}
export function evidenceAtSave(a: AtlasState, prior?: SavedEvidence) {
  if (a.pending.length) throw Error("Finish or cancel map requests before saving the study.");
  const gridmet = climateRecord(a) ?? prior?.gridmet;
  return gridmet && permissions("gridmet", "live", "summary")
    ? evidenceSchema.parse({ version: 1, gridmet })
    : undefined;
}
export function evidenceStatus(a: AtlasState, id: string, receipt?: SavedEvidence) {
  const saved = receipt?.gridmet;
  if (id !== "gridmet" || !saved) return "";
  const now = climateRecord(a);
  const status = !now
    ? "Load to compare."
    : now.complete !== saved.complete
      ? "The number of complete months changed."
      : now.total === null || saved.total === null
        ? "Both totals are unavailable. The same number of months is complete, but the gaps may differ."
        : Math.round(now.total * 10) !== Math.round(saved.total * 10)
          ? "The annual total changed."
          : "The total and coverage match. Individual months can differ.";
  return (
    "Saved gridMET summary · " +
    saved.period +
    " · " +
    (saved.total === null ? "incomplete" : saved.total.toFixed(1) + " mm") +
    " · " +
    saved.complete +
    "/12 months · retrieved " +
    saved.retrieved +
    ". " +
    status
  );
}

export function provenance(a: AtlasState, id: string) {
  const l = a.layers[id],
    d = sourceFor(id);
  if (!d || !l || a.origin[id] !== "live") return [];
  const out = [d.notice + " · " + d.route + " · format " + d.version];
  if (l.weather) {
    const w = l.weather;
    out.push(
      w.period + " · regional cell, about 4 km · retrieved " + w.retrieved,
      w.months.reduce((n, m) => n + m.validDays, 0) +
        " of 365 days · daily depth in mm, complete monthly sums and daily peaks. Release unknown.",
    );
  } else if (l.basin) {
    const b = l.basin;
    out.push("Level 3 region · retrieved " + b.retrieved + ". Release unknown.");
    if (b.wbd.state !== "outside")
      out.push(
        "USGS WBD · " +
          (b.wbd.state === "failed" ? "unavailable (" + b.wbd.reason + ")" : b.wbd.state) +
          " · checked " +
          b.wbd.retrieved,
      );
  } else if (id === "nlcd") {
    const f = frameFor(a, id),
      p = f?.annual;
    if (p)
      out.push(
        (p.verifiedYear ? "Year " + p.verifiedYear : "Year unverified") +
          " · " +
          p.valid +
          " of " +
          p.total +
          " classified samples · 30 m source · nearest neighbor · " +
          (p.release ?? "release unknown") +
          " · retrieved " +
          p.retrieved.slice(0, 10),
      );
  }
  out.push(d.policy);
  return out;
}

export function regionalAvailability(id: string, point: [number, number]) {
  const descriptor = sourceFor(id);
  if (!descriptor) return "";
  if (!descriptor.enabled) return "This delivery service is retired.";
  return atlasSources.choose(id, point) ? "" : "Outside the supported region for this source.";
}
