import { readText } from "../shared/providers/response.ts";
import {
  climateIds,
  gridCell,
  months,
  monthLengths,
  parseClimate,
  parseWeather,
  presentWeather,
  type ClimateLayer,
} from "../shared/evidence/climate.ts";
import { completeRain, decodeMeasurement } from "../shared/evidence/units.ts";
import { UpstreamStatus } from "./providers/atlas-response.ts";
import { checkAerialError, checkAerialStatus } from "./providers/imagery-http.ts";
import { stations } from "./atlas-stations.ts";
const invalid = (): never => {
  throw Error("Provider did not return a complete result.");
};
function numeric(x: unknown): number | null {
  if (typeof x !== "number" && !(typeof x === "string" && /^-?\d+(\.\d+)?$/.test(x))) return null;
  return Number.isFinite(+x) ? +x : null;
}
const date = () => new Date().toISOString().slice(0, 10);
const rain = (x: number | null) => (x === null ? "Unknown" : x.toFixed(2) + " in");
function csvRow(line: string) {
  return Array.from((line + ",").matchAll(/(?:"((?:[^"]|"")*)"|([^,]*)),/g), (x) =>
    (x[1] ?? x[2]).replaceAll('""', '"'),
  );
}
async function boundedText(
  signal: AbortSignal, fetcher: typeof fetch, url: string,
  { body, arcgis }: { body?: string; arcgis?: boolean } = {},
) {
  signal.throwIfAborted();
  const response = await fetcher(url, {
    signal,
    cache: "no-store",
    redirect: "manual",
    headers: {
      "User-Agent": "LandformPlanner/1.0 (+https://landform-planner-explorer.patjackson52.workers.dev/)",
    },
    ...(body ? { method: "POST", body: new URLSearchParams(body) } : {}),
  });
  const limit = 1_400_000;
  if (arcgis) await checkAerialStatus(response, signal, limit, "access");
  if (response.status !== 200) throw new UpstreamStatus(response);
  if (!response.body) return invalid();
  const text = await readText(response.body, limit);
  signal.throwIfAborted();
  return { text, response };
}

// Packed daily tenths of a millimetre. The 2025 DAS describes the scale,
// offset and fill before conversion. Keep calendar alignment exact.
const packing = { unit: "mm", scale: 0.1, offset: 0, fill: 32767, min: 0, max: 32766 * 0.1 } as const;
async function weather(lat: number, lon: number, signal: AbortSignal, fetcher: typeof fetch) {
  const cell = gridCell(lat, lon);
  const { text } = await boundedText(
    signal,
    fetcher,
    `https://thredds.northwestknowledge.net/thredds/dodsC/MET/pr/pr_2025.nc.ascii?precipitation_amount%5B0:1:364%5D%5B${cell.row}%5D%5B${cell.column}%5D`,
  );
  const days = Array.from(text.matchAll(/^\[(\d+)\]\[0\], (\d+)\s*$/gm), (m, i) => {
    if (Number(m[1]) !== i) return invalid();
    return decodeMeasurement(Number(m[2]), packing, "mm");
  });
  if (days.length !== 365) return invalid();
  const monthly = monthLengths.map((length) => {
    const samples = days.splice(0, length);
    const valid = samples.filter((v): v is number => v !== null);
    const total = completeRain(samples, length);
    // Quantize only to the exact packed source increment after summation.
    return {
      validDays: valid.length,
      sum: total === null ? null : Math.round(total * 10) / 10,
      dailyMax: total === null ? null : Math.round(Math.max(...valid) * 10) / 10,
    };
  });
  return parseWeather(
    {
      version: 1,
      id: "gridmet",
      period: "2025",
      retrieved: date(),
      cell,
      quantity: "precipitationDepth",
      unit: "mm",
      months: monthly,
    },
    { lat, lon },
  );
}

export async function climate(
  id: string,
  lat: number,
  lon: number,
  signal: AbortSignal,
  fetcher = fetch,
): Promise<ClimateLayer> {
  const read = async (url: string, body?: string) => (await boundedText(signal, fetcher, url, { body })).text;
  const base = { id, scope: "regional", date: date(), evidence: "modeled" } as const;
  const box = (km: number) => {
    const dy = km / 111.2,
      dx = dy / Math.cos((lat * Math.PI) / 180);
    return [lon - dx, lat - dy, lon + dx, lat + dy].map((v) => v.toFixed(4)).join(",");
  };
  const distance = (y: number, x: number) =>
    111.2 * Math.hypot(y - lat, (x - lon) * Math.cos((lat * Math.PI) / 180));
  if (id === "atlas14") {
    const data = await read(
      `https://hdsc.nws.noaa.gov/cgi-bin/new/cgi_readH5.py?lat=${lat}&lon=${lon}&type=pf&data=depth&units=english&series=pds`,
    );
    if (
      !data.includes("unit = 'english'") ||
      !data.includes("datatype = 'depth'") ||
      !data.includes("ser = 'pds'")
    )
      return invalid();
    const matrix = (key: string) => {
      const s = data.split(key + " = ")[1]?.split(";")[0] ?? "";
      if (!/^[\d,.'\s[\]-]+$/.test(s)) return invalid();
      const rows = JSON.parse(s.replaceAll("'", '"'));
      if (rows.length !== 19 || !rows.every((a: unknown[]) => Array.isArray(a) && a.length === 10))
        return invalid();
      return (i: number) =>
        (rows[i] as unknown[]).map((x) => {
          const n = numeric(x);
          return n !== null && n > 0 && n < 200 ? n : null;
        });
    };
    const mid = matrix("quantiles"),
      lo = matrix("lower"),
      hi = matrix("upper");
    const dates = "1 2 5 10 25 50 100 200 500 1000".split(" ").map((s) => s + " yr");
    if (mid(9).every((v) => v === null)) return invalid();
    return {
      ...base,
      credit: "NOAA Atlas 14 · PFDS · PDS",
      date: "Volume " + (data.match(/volume = '(\d+)'/)?.[1] ?? "unknown") + " · retrieved " + date(),
      summary: rain(mid(9)[3]) + " over 24 hours · 10-year interval",
      note: "Frequency estimates at the study center. Lower and upper estimates bound the 90% confidence interval. These are scenarios, not forecasts.",
      series: [4, 7, 9].flatMap((i, k) =>
        [mid, lo, hi].map((f, j) => ({
          dates,
          label: [1, 6, 24][k] + " h" + ["", " low", " high"][j],
          unit: "in",
          values: f(i),
        })),
      ),
    };
  }
  if (id === "prism") {
    const result = JSON.parse(
      await read(
        "https://prism.oregonstate.edu/explorer/dataexplorer/rpc.php",
        `spares=800m&interp=0&stats=ppt+tmean&units=eng&range=monthly_normals&lon=${lon}&lat=${lat}&call=pp%2Fmonthly_normals_timeseries&proc=gridserv`,
      ),
    ).result;
    const series = ["ppt", "tmean"].map((key, i) => {
      const a = result.data[key];
      if (!Array.isArray(a) || a.length !== 12) return invalid();
      return {
        label: i ? "Mean temperature" : "Normal rainfall",
        unit: i ? "°F" : "in",
        dates: months,
        values: a.map(numeric).map((n) => (n === null || n < (i ? -100 : 0) || n > 300 ? null : n)),
      };
    });
    if (series[0].values.every((n) => n === null)) return invalid();
    return {
      ...base,
      credit: "PRISM Climate Group, Oregon State University",
      date: "1991–2020",
      summary: rain(numeric(result.annual_normals.ppt)) + " annual normal",
      note: "800 m climate normal at the center. Differences within a field can be larger than this grid resolves.",
      series,
    };
  }
  if (id === "gridmet") return presentWeather(await weather(lat, lon, signal, fetcher));
  if (id === "econet") {
    const s = await read("https://econet.climate.ncsu.edu/products/econet-daily-summary/");
    const stamp = s.match(/Daily Summary for ([A-Za-z]+ \d{1,2}, \d{4})/)?.[1];
    if (!stamp) return invalid();
    const data = new Map<string, string[][]>();
    const tables = s
      .split(/<table\b/i)
      .slice(1)
      .map((t) => t.split("</table>")[0])
      .filter((t) => t.includes('class = "item"'));
    if (tables.length !== 4) return invalid();
    tables.forEach((t, i) => {
      for (const row of t.matchAll(/<tr class = "item">([\s\S]*?)<\/tr>/g)) {
        const cells = Array.from(row[1].matchAll(/<td>([\s\S]*?)<\/td>/g), (m) =>
          m[1].replace(/<[^>]*>/g, "").trim(),
        );
        if (!Object.hasOwn(stations, cells[0])) continue;
        if (!data.has(cells[0])) data.set(cells[0], []);
        data.get(cells[0])![i] = cells;
      }
    });
    const [key, km] =
      Array.from(data.keys(), (k) => [k, distance(...stations[k])] as const).sort((a, b) => a[1] - b[1])[0] ??
      invalid();
    if (km > 110) return invalid();
    const a = data.get(key)!;
    const metric = (i: number, j: number, unit: string, min = -90, max = 150) => {
      const n = numeric(a[i]?.[j]);
      return n === null || n < min || n > max ? "Unknown" : n + unit;
    };
    return {
      ...base,
      evidence: "observed",
      date: stamp,
      credit: "NC State Climate Office · ECONet",
      summary: `${key} · ${a[0]?.[2]?.slice(0, 55) ?? "station"} · ${km.toFixed(1)} km away`,
      note: "Nearest reporting station. Local soil and rain may differ. Preliminary daily readings.",
      metrics: [
        ["Rain", metric(1, 3, " in", 0)],
        ["Soil water · 20 cm", metric(3, 3, " m³/m³", 0, 1)],
        ["Soil · 10 cm", metric(3, 6, " °F")],
        ["Mean air", metric(0, 3, " °F")],
        ["Mean wind", metric(2, 3, " mph", 0)],
      ],
    };
  }
  if (id === "mtbs") {
    const { text, response } = await boundedText(
      signal, fetcher,
      "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MTBS_01/MapServer/63/query?geometry=" +
        box(10) +
        "&geometryType=esriGeometryEnvelope&inSR=4326&returnGeometry=false&outFields=year,fire_name,acres&f=json",
      { arcgis: true },
    );
    const data = JSON.parse(text);
    checkAerialError(data, response);
    if (!Array.isArray(data.features) || data.exceededTransferLimit) return invalid();
    const events = data.features
      .map(({ attributes: a }: { attributes: Record<string, unknown> }) => ({
        name: String(a.fire_name ?? "Unnamed").slice(0, 65),
        year: numeric(a.year),
        acres: numeric(a.acres),
      }))
      .sort((a: { year: number }, b: { year: number }) => b.year - a.year);
    return {
      ...base,
      evidence: "mapped",
      credit: "USFS / USGS · MTBS perimeters",
      scope: "nearby",
      summary: events.length + " fire perimeters in a 20 km box",
      empty: !events.length,
      note: "Large fires only, since 1984. Acres refer to the whole fire. Small fires and recent burns may be missing.",
      metrics: events
        .slice(0, 8)
        .map((e: { year: number; name: string; acres: number | null }) => [
          e.year + " · " + e.name,
          e.acres === null ? "Unknown" : Math.round(e.acres) + " ac",
        ]),
    };
  }
  if (id === "wqp") {
    const s = await read(
      "https://waterqualitydata.us/wqx3/Station/search?bBox=" +
        encodeURIComponent(box(5)) +
        "&mimeType=csv&zip=no",
    );
    const [header, ...rows] = s.trim().split(/\r?\n/).map(csvRow);
    const keys = ["Location_Identifier", "Location_Type", "Location_Latitude", "Location_Longitude"].map(
      (k) => header.indexOf(k),
    );
    if (keys.includes(-1) || rows.some((r) => r.length !== header.length)) return invalid();
    const points = rows
      .map((r) => {
        const [key, type, y, x] = keys.map((i) => r[i]);
        if (numeric(y) === null || numeric(x) === null) return invalid();
        return { key, type, d: distance(+y, +x) };
      })
      .filter((p) => p.d <= 5)
      .sort((a, b) => a.d - b.d);
    return {
      ...base,
      credit: "Water Quality Portal · USGS / EPA / NWQMC",
      scope: "nearby",
      evidence: "reference",
      empty: !points.length,
      summary: points.length + " monitoring locations within 5 km",
      note: "Nearest stations by straight-line distance. Check sampling dates and drainage connections before using any results. No quality rating is inferred.",
      metrics: points
        .slice(0, 6)
        .map((p) => [p.type.slice(0, 30) + " · " + p.key.slice(0, 50), p.d.toFixed(2) + " km"]),
    };
  }
  return invalid();
}
export async function handleAtlasClimate(req: Request, fetcher = fetch) {
  const url = new URL(req.url),
    id = url.pathname.slice("/api/atlas/climate/".length);
  const lat = numeric(url.searchParams.get("lat")),
    lon = numeric(url.searchParams.get("lon"));
  const series = id === "gridmet" && url.searchParams.get("format") === "series-v1";
  if (
    !climateIds.includes(id) ||
    req.method !== "GET" ||
    lat === null ||
    lon === null ||
    lat < 24 ||
    lat > 50 ||
    lon < -125 ||
    lon > -66 ||
    url.searchParams.size !== (series ? 3 : 2)
  )
    return Response.json({ error: "Choose a study in the contiguous US." }, { status: 400 });
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(18000)]);
  const center = { lat: +lat.toFixed(4), lon: +lon.toFixed(4) };
  try {
    const data = series
      ? await weather(center.lat, center.lon, signal, fetcher)
      : await climate(id, center.lat, center.lon, signal, fetcher);
    signal.throwIfAborted();
    return Response.json(id === "gridmet" ? data : parseClimate(id, data, center), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof UpstreamStatus) return error.reply();
    return Response.json(
      { error: "No verified provider response for this center. Try later." },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
