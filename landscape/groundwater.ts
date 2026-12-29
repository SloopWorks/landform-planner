import { center, inRing, contains } from "./model.ts";
import type {
  GroundWell,
  LocatedWell,
  AquiferData,
  WellData,
  GroundAquifer,
} from "../shared/providers/groundwater-contract.ts";
import type { Frame, XY, GroundwaterScene } from "./types.ts";
import type { SlicePainter } from "./paint.ts";
import type { Collection, localRecords } from "./groundwater-nc.ts";

export const tabs = { wells: "Wells", aquifers: "Aquifers", logs: "Logs", sources: "Sources" };
export interface GroundState {
  initialized: boolean;
  offline: boolean;
  tab: keyof typeof tabs;
  wells?: WellData;
  aquifers?: AquiferData;
  wellOrigin?: "snapshot" | "online";
  aquiferOrigin?: "snapshot" | "online";
  stations: ReturnType<typeof localRecords>;
  collection: Collection;
  selected?: string;
  // Indices belong to a specific query result. Clear when replacing the response.
  observations: Record<string, number>;
  aquifer?: string;
  local: GroundWell[];
  located: LocatedWell[];
  pending: boolean;
  issues: string[];
  message: string;
  xray: boolean;
  depthScale: number;
  scope: "all" | "inside" | "water" | "local";
  order: "distance" | "depth" | "readings";
  page: number;
  vicinity: boolean;
}
export const groundDefaults = (offline = false): GroundState => ({
  initialized: false,
  offline,
  tab: "wells",
  stations: [],
  collection: "dwr",
  local: [],
  observations: {},
  located: [],
  pending: false,
  issues: [],
  message: "",
  xray: true,
  depthScale: 1,
  scope: "all",
  order: "distance",
  page: 0,
  vicinity: false,
});
export function locate(records: GroundWell[], f: Frame): LocatedWell[] {
  const [x, y] = center(f.boundary);
  return records
    .map((w) => {
      const point = f.toLocal(w.lon, w.lat);
      return {
        ...w,
        point,
        inside: inRing(point, f.boundary),
        distanceFt: Math.hypot(x - point[0], y - point[1]),
      };
    })
    .filter((w) => Number.isFinite(w.distanceFt))
    .sort(
      (a, b) =>
        Number(b.inside) - Number(a.inside) || a.distanceFt - b.distanceFt || a.id.localeCompare(b.id),
    );
}
export const selection = (g: GroundState) => g.located.find((w) => w.id === g.selected);
export const tag = (g: GroundState, w: LocatedWell) => "W" + (g.located.indexOf(w) + 1);
export function wellList(g: GroundState) {
  const wells = g.located.filter(
    (w) =>
      g.scope === "all" ||
      (g.scope === "inside" ? w.inside : g.scope === "water" ? w.readings.length : w.source === "local"),
  );
  if (g.order === "depth") wells.sort((a, b) => (b.depthFt ?? -1) - (a.depthFt ?? -1));
  if (g.order === "readings") wells.sort((a, b) => b.readings.length - a.readings.length);
  return wells;
}
export function register(g: GroundState, f: Frame) {
  g.located = locate([...(g.wells?.wells ?? []), ...g.local], f);
  const list = wellList(g);
  if (!list.some((w) => w.id === g.selected)) g.selected = list[0]?.id;
  if (!g.aquifers?.aquifers.some((a) => a.id === g.aquifer)) {
    const c = f.toGeo(...center(f.boundary));
    const units = g.aquifers?.aquifers ?? [];
    g.aquifer = (units.find((a) => covers(a, c)) ?? units[0])?.id;
  }
  if (!g.located.some((w) => w.inside)) g.vicinity = true;
  g.page = Math.max(0, Math.floor(list.findIndex((w) => w.id === g.selected) / 6));
}
export const covers = (a: GroundAquifer, c: XY) => a.polygons.some((p) => contains(c, p));
export function selectedReading(w: Pick<GroundWell, "id" | "readings">, g?: GroundState) {
  return w.readings[g?.observations?.[w.id] ?? 0] ?? w.readings[0];
}
export function groundScene(g: GroundState, metric: boolean, onPick: (id: string) => void): GroundwaterScene {
  return {
    depthScale: g.depthScale,
    xray: g.xray,
    metric,
    onPick,
    selected: g.selected,
    wells: wellList(g)
      .filter((w) => w.inside)
      .map((w) => ({
        id: w.id,
        label: tag(g, w),
        point: w.point,
        depthFt: w.depthFt,
        casingFt: w.casingFt,
        waterFt: selectedReading(w, g)?.depthFt ?? null,
      })),
  };
}
export function groundPainter(g: GroundState): SlicePainter {
  const scene = groundScene(g, false, () => {});
  return (c, flat, step) => {
    if (!flat) return;
    c.save();
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.font = "bold " + step * 26 + "px sans-serif";
    for (const w of scene.wells.sort((a, b) => Number(a.id === g.selected) - Number(b.id === g.selected))) {
      const [x, y] = w.point;
      c.beginPath();
      c.arc(x, y, step * 11, 0, 2 * Math.PI);
      c.fillStyle = g.selected === w.id ? "#f8b849" : "#074865";
      c.fill();
      c.lineWidth = 3 * step;
      c.strokeStyle = "#fff";
      c.stroke();
      c.lineWidth = 6 * step;
      c.strokeStyle = "#123648";
      c.strokeText(w.label, x, y - 28 * step);
      c.fillStyle = "#fff";
      c.fillText(w.label, x, y - 28 * step);
    }
    c.restore();
  };
}
export function localDay(now = new Date()) {
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}
export function localWell(
  form: FormData,
  point: XY,
  f: Frame,
  metric: boolean,
  existing: GroundWell[],
): GroundWell {
  if (!inRing(point, f.boundary)) throw Error("Choose a point inside the outline.");
  if (existing.length >= 100) throw Error("This study holds up to 100 field records.");
  const get = (key: string) => String(form.get(key) ?? "").trim();
  const name = get("name"),
    date = get("date"),
    note = get("source");
  if (!name || name.length > 60 || !note || note.length > 160)
    throw Error("Enter a short ID and the source of the record.");
  if (existing.some((w) => w.name === name)) throw Error("Use a distinct well ID.");
  if (
    date &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      date > localDay())
  )
    throw Error("Enter a valid observation date through today.");
  function input(k: string, scale = metric ? 0.3048 : 1) {
    const s = get(k);
    if (!s) return null;
    const n = Number(s) / scale;
    if (
      !Number.isFinite(n) ||
      n > 50000 ||
      n < (k === "water" ? -1000 : 0) ||
      (!n && ["depth", "casing"].includes(k))
    )
      throw Error("Check the " + k + " value and units.");
    return n;
  }
  const depthFt = input("depth"),
    casingFt = input("casing"),
    water = input("water"),
    yieldGpm = input("yield", metric ? 3.785411784 : 1);
  if (depthFt != null && Math.max(water ?? 0, casingFt ?? 0) > depthFt)
    throw Error("Casing and water depths cannot exceed total depth.");
  if (date && water == null) throw Error("Add the water reading for this date.");
  const [lon, lat] = f.toGeo(...point);
  return {
    id: "local-" + crypto.randomUUID(),
    lon,
    lat,
    name,
    note,
    source: "local",
    built: null,
    depthFt,
    casingFt,
    yieldGpm,
    accuracy: "User-placed map point · accuracy unknown",
    readings:
      water == null
        ? []
        : [{ depthFt: water, date: date || null, method: "User entry", quality: "Unverified" }],
  };
}
export function groundExport(g: GroundState, f: Frame) {
  const [lon, lat] = f.toGeo(...center(f.boundary));
  return {
    type: "FeatureCollection",
    schema: "landform-groundwater-v1",
    studyCenter: [lon, lat],
    description:
      "All well records. Coordinates in WGS84 longitude, latitude. Distance from study center in local feet. Water depth positive below local ground. Null means unknown. Dates belong to readings, built is separate. Regional aquifer geometry stays in the source viewer. State test k is in ft/day and t is in ft²/day. Displayed reading reflects the selected observation for each well.",
    sources: [
      ...(g.wells?.sources ?? []),
      ...(g.aquifers?.sources ?? []),
      ...g.stations.map((s) => s.source),
    ],
    wellOrigin: g.wellOrigin,
    aquiferOrigin: g.aquiferOrigin,
    fieldRecords: g.local.length ? "User-provided, unverified. See record note." : undefined,
    aquifers: g.aquifers?.aquifers.map(({ polygons, ...a }) => ({
      ...a,
      approximateCenterMatch: covers({ ...a, polygons }, [lon, lat])
        ? true
        : g.aquifers?.sources.some((s) => s.status === "partial")
          ? null
          : false,
    })),
    stateIndexes: g.stations.map((s) => ({ source: s.source.id, sha256: s.sha256, records: s.records })),
    features: g.located.map(({ point: _, lon, lat, ...w }) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [lon, lat] },
      properties: { ...w, displayedReading: selectedReading(w, g) ?? null },
    })),
    issues: g.issues,
  };
}
