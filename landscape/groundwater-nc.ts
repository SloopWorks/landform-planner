import { gunzipSync, strFromU8 } from "fflate";
import { packed, retrieved } from "./groundwater-nc-data.ts";
import { center } from "./model.ts";
import type { Frame } from "./types.ts";
import type { GroundSource } from "../shared/providers/groundwater-contract.ts";

export const collections = {
  dwr: "Monitoring wells",
  logs: "Geophysical logs",
  frame: "Framework boreholes",
  aqcharacter: "Aquifer tests",
};
export type Collection = keyof typeof collections;
export interface Station {
  quad: string;
  county: string;
  lon: number;
  lat: number;
  accuracy: string | null;
  aquifer?: string;
  date?: string | null;
  log?: string;
  test?: string;
  k?: number | null;
  t?: number | null;
}
type Tables = Record<Collection, { page: number; sha256: string; records: Station[] }>;
let tables: Tables | undefined;
function data() {
  return (tables ??= JSON.parse(
    strFromU8(gunzipSync(Uint8Array.from(atob(packed), (s) => s.charCodeAt(0)))),
  ) as Tables);
}

export function localRecords(f: Frame) {
  const [x, y] = center(f.boundary);
  const [lon, lat] = f.toGeo(x, y);
  if (lon < -85 || lon > -75 || lat < 33 || lat > 37) return [];
  return (Object.keys(collections) as Collection[]).map((id) => {
    const { page, sha256, records } = data()[id];
    const nearby = records
      .filter((r) => Math.abs(r.lon - lon) < 0.53 && Math.abs(r.lat - lat) < 0.42)
      .map((r) => {
        const [a, b] = f.toLocal(r.lon, r.lat);
        return { ...r, distanceFt: Math.hypot(a - x, b - y) };
      })
      .filter((s) => s.distanceFt <= 25 * 5280)
      .sort((a, b) => a.distanceFt - b.distanceFt);
    const source: GroundSource = {
      id: "nc-" + id,
      title: "NC DWR · " + collections[id],
      url: "https://www.ncwater.org/?page=" + page,
      retrieved,
      description:
        (id === "dwr" ? "Active network only. " : "") +
        records.length +
        " rows statewide. Public index within 25 mi of study center. Station positions approximate. The agency flags these databases as works in progress.",
      status: nearby.length ? "ok" : "empty",
    };
    return { id, source, sha256, records: nearby };
  });
}
