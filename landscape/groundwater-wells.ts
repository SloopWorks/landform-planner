import { boundedBytes } from "../shared/providers/response.ts";
import type { GroundLoader, WellData } from "../shared/providers/groundwater-contract.ts";
import { fieldScale, type Bounds } from "../shared/providers/soils-contract.ts";
import type { Frame } from "./types.ts";
import sample from "./groundwater-wells-study.json" with { type: "json" };

// Only send an outward-rounded envelope, never vertices, logs or a probe.
function envelope(frame: Frame) {
  let w = Infinity,
    s = Infinity,
    e = -Infinity,
    n = -Infinity;
  for (const pt of frame.boundary) {
    const [lon, lat] = frame.toGeo(...pt);
    w = Math.min(w, lon);
    s = Math.min(s, lat);
    e = Math.max(e, lon);
    n = Math.max(n, lat);
  }
  const box: Bounds = [
    Math.floor(w * 100) / 100,
    Math.floor(s * 100) / 100,
    Math.ceil(e * 100) / 100,
    Math.ceil(n * 100) / 100,
  ];
  if (!fieldScale(box)) throw new Error("Choose a smaller, georeferenced area to search for wells.");
  return box.map((v) => v.toFixed(2)).join(",");
}

export const loadWells: GroundLoader<WellData> = async (frame, signal) => {
  signal.throwIfAborted();
  const response = await fetch("/api/groundwater/wells?bbox=" + envelope(frame), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(16500)]),
    credentials: "same-origin",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  const bytes = await boundedBytes(response, 768 * 1024, "application/json").catch(() => {
    throw Error("Well service unavailable.");
  });
  signal.throwIfAborted();
  const data: WellData = JSON.parse(new TextDecoder().decode(bytes));
  if (
    !Array.isArray(data?.sources) ||
    data.sources.length !== 1 ||
    data.sources[0]?.id !== "usgs" ||
    !Array.isArray(data.wells) ||
    data.wells.length > 200 ||
    data.wells.some(
      (well) =>
        well?.source !== "usgs" ||
        !/^USGS-\d{5,20}$/.test(well.id) ||
        !Number.isFinite(well.lon) ||
        !Number.isFinite(well.lat) ||
        well.url !== "https://waterdata.usgs.gov/monitoring-location/" + well.id ||
        !Array.isArray(well.readings),
    )
  )
    throw Error("Incomplete well data.");
  return data;
};

export function sampleWells(frame: Frame): WellData | undefined {
  if (
    frame.boundary.length !== sample.boundary.length ||
    !sample.boundary.every(([x, y, lon, lat], index) => {
      const [a, b] = frame.boundary[index],
        [lng, north] = frame.toGeo(a, b);
      return Math.hypot(a - x, b - y) < 0.001 && Math.hypot(lng - lon, north - lat) < 1e-7;
    })
  )
    return;
  return structuredClone(sample.data) as WellData;
}
