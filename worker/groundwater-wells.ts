import { boundedBytes } from "../shared/providers/response.ts";
import { UpstreamStatus } from "./providers/atlas-response.ts";
import { checkLandscapeStatus } from "./providers/landscape-response.ts";
import { label, type Row } from "../shared/providers/geology-contract.ts";
import type { GroundReading, GroundSource, GroundWell, WellData } from "../shared/providers/groundwater-contract.ts";
import { fieldScale, usSurveyArea, type Bounds } from "../shared/providers/soils-contract.ts";

const usgs = "https://api.waterdata.usgs.gov/ogcapi/v1/collections/";
const sites = {
  collection: "monitoring-locations",
  limit: 200,
  filter: {
    site_type_code: "GW",
    properties:
      "id,site_type_code,monitoring_location_name,altitude,altitude_accuracy,altitude_method_name,vertical_datum,horizontal_positional_accuracy,horizontal_position_method_name,construction_date,aquifer_code,national_aquifer_code,well_constructed_depth,depth_source_code",
  },
};
const levels = {
  collection: "field-measurements",
  limit: 600,
  filter: {
    parameter_code: "72019",
    sortby: "-time",
    properties:
      "monitoring_location_id,value,unit_of_measure,reading_type,parameter_code,year,month,day,qualifier,observing_procedure,approval_status,vertical_datum",
  },
};
type Feature = { type?: string; geometry?: { type?: string; coordinates?: unknown }; properties?: Row };
type Service = typeof sites | typeof levels;
const format = (box: Bounds) => box.map((n) => n.toFixed(2)).join(",");

async function read(service: Service, box: Bounds, signal: AbortSignal, fetcher: typeof fetch) {
  signal.throwIfAborted();
  const query = new URLSearchParams({
    f: "json",
    bbox: format(box),
    limit: String(service.limit),
    ...service.filter,
  });
  const response = await fetcher(usgs + service.collection + "/items?" + query, {
    signal,
    redirect: "manual",
    headers: { Accept: "application/geo+json, application/json" },
  });
  checkLandscapeStatus(response);
  const mime = response.headers.get("content-type")?.split(";")[0];
  const bytes = await boundedBytes(
    response,
    768 * 1024,
    mime === "application/geo+json" ? mime : "application/json",
  );
  const data = JSON.parse(new TextDecoder().decode(bytes));
  if (
    data?.type !== "FeatureCollection" ||
    !Array.isArray(data.features) ||
    data.features.length > service.limit ||
    (data.numberReturned != null && data.numberReturned !== data.features.length)
  )
    throw Error("Unexpected USGS response.");
  const features: Feature[] = data.features;
  const more =
    data.links?.some((link: Row) => link?.rel === "next") ||
    data.numberMatched > features.length ||
    (features.length === service.limit && !data.links?.length && data.numberMatched == null);
  return { features, more };
}

function number(value: unknown) {
  if (typeof value === "string" && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())) value = Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// V1 time can pad a year-only observation to January 1. Use the precision
// fields supplied by the agency, including partial construction dates.
function date(year: unknown, month?: unknown, day?: unknown): string | null {
  const y = number(year),
    m = number(month),
    d = number(day);
  if (!y || !Number.isInteger(y) || y < 1000 || y > 9999) return null;
  if (month == null && day == null) return String(y);
  if (!m || !Number.isInteger(m) || m > 12 || m < 1) return null;
  const ym = y + "-" + String(m).padStart(2, "0");
  if (day == null) return ym;
  if (!d || !Number.isInteger(d) || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return ym + "-" + String(d).padStart(2, "0");
}
function code(value: unknown) {
  return typeof value === "string" && /^[A-Z0-9-]{1,16}$/.test(value) ? value : undefined;
}
// USGS Groundwater Site Schedule, field C29. Preserve the code alongside its meaning.
const depthSources: Record<string, string> = {
  A: "another government agency",
  D: "driller",
  G: "geologist",
  L: "logs",
  M: "recollection",
  O: "owner",
  R: "other report",
  S: "reporting agency",
  Z: "other",
};
// Approximate latitude distance only. Longitude scales with latitude and the
// agency's angular precision is not a circular confidence radius.
function locationAccuracy(p: Row) {
  const accuracy = label(p.horizontal_positional_accuracy, 80)?.replace("+ or - ", "±");
  const angle = accuracy?.match(/±(\d*\.?\d+) (sec|min)\b/);
  const seconds = angle ? Number(angle[1]) * (angle[2] === "min" ? 60 : 1) : 0;
  const scale = seconds ? `about ±${Math.round(seconds * (6068 / 60))} ft north–south` : "";
  return [accuracy ?? "Accuracy unknown", scale, label(p.horizontal_position_method_name, 120)]
    .filter(Boolean)
    .join(" · ");
}
function site(f: Feature, [w, s, e, n]: Bounds, today: string): GroundWell | null {
  const p = f?.properties,
    coords = f?.geometry?.coordinates;
  if (
    f?.type !== "Feature" ||
    p?.site_type_code !== "GW" ||
    typeof p.id !== "string" ||
    !/^USGS-\d{5,20}$/.test(p.id) ||
    f.geometry?.type !== "Point" ||
    !Array.isArray(coords)
  )
    return null;
  const [lon, lat] = coords;
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < w || lon > e || lat < s || lat > n) return null;
  const constructed = /^(\d{4})(?:-?(\d{2})(?:-?(\d{2}))?)?$/.exec(String(p.construction_date));
  const depth = number(p.well_constructed_depth),
    elevationFt = number(p.altitude),
    accuracyFt = number(p.altitude_accuracy);
  const depthSource = code(p.depth_source_code);
  const elevationMethod = label(p.altitude_method_name, 100);
  const built = constructed ? date(constructed[1], constructed[2], constructed[3]) : null;
  return {
    source: "usgs",
    id: p.id,
    lon,
    lat,
    // Extract short station codes only. Free-form site names can contain
    // addresses and personal details.
    name: label(p.monitoring_location_name)?.match(/^[A-Z]{2}-\d{1,5}\b/)?.[0],
    url: "https://waterdata.usgs.gov/monitoring-location/" + p.id,
    built: built && built <= today ? built : null,
    type: "Well",
    depthFt: depth !== null && depth > 0 ? depth : null,
    casingFt: null,
    yieldGpm: null,
    readings: [],
    accuracy: locationAccuracy(p),
    elevationFt,
    verticalDatum: elevationFt === null ? undefined : code(p.vertical_datum),
    aquiferCode: code(p.aquifer_code),
    nationalCode: code(p.national_aquifer_code),
    note:
      [
        depth !== null && depth > 0 && depthSource
          ? `Well depth source · ${depthSources[depthSource] ?? "unclassified"} (${depthSource})`
          : "",
        elevationFt !== null && elevationMethod ? `Land elevation · ${elevationMethod}` : "",
        elevationFt !== null && accuracyFt !== null && accuracyFt >= 0
          ? `Reported elevation accuracy ${accuracyFt} ft`
          : "",
      ]
        .filter(Boolean)
        .join(" · ") || undefined,
  };
}

function reading(p: Row, today: string): GroundReading | null {
  if (p.parameter_code !== "72019" || p.unit_of_measure !== "ft" || p.reading_type !== "ReferencePrimary")
    return null;
  const depthFt = number(p.value),
    when = date(p.year, p.month, p.day);
  if (depthFt === null || !when || when > today) return null;
  // A station may have e.g. NAVD88 ground elevation. 72019 field levels
  // use local land surface. Never reinterpret a conflicting datum as depth.
  const datum = label(p.vertical_datum, 60);
  if (datum && !/^(?:Local Assumed Datum|Land Surface Datum|Local Land Surface|LSD)$/i.test(datum))
    return null;
  const status = label(p.approval_status, 40);
  if (status && status !== "Approved" && status !== "Provisional") return null;
  const flags = Array.isArray(p.qualifier) ? p.qualifier : [p.qualifier];
  const qualifiers = flags.map((q) => label(q, 40));
  if (qualifiers.some((q) => q && /^(?:NoMeasurement|Dry|Obstructed)$/i.test(q))) return null;
  return {
    depthFt,
    date: when,
    method: label(p.observing_procedure, 110) ?? "Method unknown",
    quality: [status ?? "Approval unknown", ...qualifiers.slice(0, 5), datum ?? "Datum unreported"]
      .filter(Boolean)
      .join(" · "),
  };
}

// Search roughly 0.04° either side of the rounded study center. Never shrink
// below the study box. Densely monitored areas get a second, focused request.
function regional([w, s, e, n]: Bounds): Bounds {
  const x = Math.round((w + e) * 50),
    y = Math.round((s + n) * 50);
  return [
    Math.max(-180, Math.min(w, (x - 4) / 100)),
    Math.max(-90, Math.min(s, (y - 4) / 100)),
    Math.min(180, Math.max(e, (x + 4) / 100)),
    Math.min(90, Math.max(n, (y + 4) / 100)),
  ];
}

async function lookup(
  local: Bounds,
  signal: AbortSignal,
  fetcher: typeof fetch,
  headers: Headers,
): Promise<WellData> {
  const box = regional(local);
  const source: GroundSource = {
    id: "usgs",
    title: "USGS Water Data · wells and field levels",
    url: usgs + sites.collection,
    retrieved: new Date().toISOString().slice(0, 10),
    status: "outside",
    description:
      "U.S. monitoring locations (GW). Field measurements (72019) in feet below local land surface. Negative depths are above ground. Coverage and dates vary.",
  };
  const result: WellData = { sources: [source], wells: [] };
  if (!usSurveyArea(local)) {
    source.note = "Outside the U.S. search regions.";
    return result;
  }
  const messages: string[] = [];
  let cooldown: UpstreamStatus | undefined;
  let retryAt = 0;
  async function page(service: Service, area: Bounds) {
    try {
      return { ...(await read(service, area, signal, fetcher)), box: area };
    } catch (error) {
      if (error instanceof UpstreamStatus) {
        if ([401, 403, 410].includes(error.status)) throw error;
        const until = error.retryAt ?? Date.now() + 60000;
        if (until > retryAt) {
          cooldown = error;
          retryAt = until;
        }
      }
      return null;
    }
  }
  // Both collections share a supplier. Wait for both decisions before
  // sending the more precise envelope to either collection.
  let [locations, observations] = await Promise.all([page(sites, box), page(levels, box)]);
  if (!locations) {
    if (cooldown) throw cooldown;
    source.status = "unavailable";
    source.note = "USGS well locations unavailable. Try again later.";
    return result;
  }
  if (!cooldown && format(local) !== format(box)) {
    const [focusedSites, focusedLevels] = await Promise.all([
      locations.more ? page(sites, local) : null,
      observations?.more ? page(levels, local) : null,
    ]);
    if (focusedSites?.features.length) locations = focusedSites;
    if (focusedLevels?.features.length) observations = focusedLevels;
  }
  // Preserve usable sites when levels or a focused page were throttled.
  if (cooldown) headers.set("Retry-After", String(Math.max(1, Math.ceil((retryAt - Date.now()) / 1000))));
  source.description += ` WGS84 search (west, south, east, north) · ${format(locations.box)}.`;
  if (locations.box === local || observations?.box === local) {
    const narrow =
      locations.box === local ? (observations?.box === local ? "sites and levels" : "sites") : "levels";
    messages.push(`Dense results. Search narrowed from ${format(box)} to ${format(local)} for ${narrow}.`);
  }
  if (locations.more) messages.push(`Only the first ${locations.features.length} sites returned.`);
  const byId = new Map<string, GroundWell>();
  for (const feature of locations.features) {
    const well = site(feature, locations.box, source.retrieved);
    if (well) byId.set(well.id, well);
  }
  if (byId.size !== locations.features.length) messages.push("Some sites were invalid or duplicated.");
  if (!observations) messages.push("Field levels unavailable.");
  else {
    if (observations.more)
      messages.push(`Only the newest ${observations.features.length} field records returned.`);
    let invalid = 0,
      provisional = 0;
    for (const f of observations.features) {
      const p = f?.properties;
      if (f?.type !== "Feature" || typeof p?.monitoring_location_id !== "string") {
        invalid++;
        continue;
      }
      const well = byId.get(p.monitoring_location_id);
      if (!well) continue;
      const level = reading(p, source.retrieved);
      if (level) {
        if (well.depthFt !== null && level.depthFt > well.depthFt)
          level.quality += " · Exceeds recorded well depth";
        if (p.approval_status === "Provisional") provisional++;
        well.readings.push(level);
      } else invalid++;
    }
    if (invalid)
      messages.push(
        `Field readings omitted · ${invalid} without a usable primary depth. See USGS for visit details.`,
      );
    if (provisional) source.description += ` Provisional observations (${provisional}) may be revised.`;
  }
  result.wells = [...byId.values()];
  for (const well of result.wells) well.readings.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  source.status = messages.length ? "partial" : byId.size ? "ok" : "empty";
  if (!byId.size) messages.push("No matching USGS wells returned. Private wells can be missing.");
  source.note = messages.join(" ") || undefined;
  return result;
}

export async function handleGroundWells(request: Request, fetcher = globalThis.fetch): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
  const { pathname, searchParams } = new URL(request.url);
  if (pathname !== "/api/groundwater/wells") return new Response(null, { status: 404 });
  const values = searchParams.get("bbox")?.split(",");
  if (
    searchParams.size !== 1 ||
    values?.length !== 4 ||
    values.some((v) => !/^-?\d{1,3}\.\d{2}$/.test(v)) ||
    !fieldScale(values.map(Number) as Bounds)
  )
    return Response.json({ message: "Invalid rounded study bounds." }, { status: 400 });
  const scope = new AbortController();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(14000), scope.signal]);
  const headers = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  try {
    const result = await lookup(values.map(Number) as Bounds, signal, fetcher, headers);
    request.signal.throwIfAborted();
    return Response.json(result, { headers });
  } catch (error) {
    scope.abort();
    if (error instanceof UpstreamStatus) return error.reply();
    throw error;
  }
}
