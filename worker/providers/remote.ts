import { type Claim, sameClaim, sentinelClaim } from "../../shared/providers/sentinel-claim.ts";
import { sentinelRecheck } from "../../shared/providers/sentinel-recheck.ts";
import {
  sentinelInstant, sentinelPrefix, validSentinelDay as sentinelDay,
} from "../../shared/providers/sentinel-scene.ts";
import { atlasRouteId, managedSource, sourceFor, type Definition } from "../../shared/sources/atlas.ts";
import { UpstreamStatus } from "./atlas-response.ts";

const noStore = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const reject = (status: number) => new Response(null, { status, headers: noStore });

type Adapter = Pick<Definition, "id" | "route" | "family"> & {
  load: (request: Request) => Promise<Response>;
};

// A retired registration must never fall through to the legacy provider switch.
// Server code supplies the handler. Public metadata cannot supply a destination.
export function registerProviders(adapters: readonly Adapter[], lookup = sourceFor) {
  const routes = new Map<string, Adapter>();
  for (const adapter of adapters) {
    if (routes.has(adapter.id)) throw Error("Duplicate server adapter.");
    routes.set(adapter.id, adapter);
  }
  function prepare(request: Request) {
    const { pathname, searchParams: q } = new URL(request.url);
    const match = /^\/api\/atlas\/([a-z]+)\/([a-z0-9-]+)(?:\/|$)/.exec(pathname);
    if (!match) return;
    const [, family, endpoint] = match;
    const id = atlasRouteId(family, endpoint);
    const adapter = routes.get(id),
      source = lookup(id);
    if (!adapter && !source && !managedSource(id)) return; // Other IDs still have fixed, validated legacy routes.
    if (
      !adapter ||
      !source?.enabled ||
      source.family !== family ||
      adapter.family !== family ||
      adapter.route !== source.route
    ) {
      // Retirement closes all years and aliases before quota. A 404 on
      // hls-native would invite an older Worker's visual fallback.
      return reject(family === "crops" && (id === "hls" || id === "opera" || id === "nlcd") ? 410 : 404);
    }
    const coords = source.support === "cell" ? [q.get("lon"), q.get("lat")] : q.get("bbox")?.split(",");
    if (
      !coords ||
      coords.length !== (source.support === "cell" ? 2 : 4) ||
      coords.some((n) => !n || !/^-?\d{1,3}(?:\.\d{1,8})?$/.test(n))
    )
      return reject(400);
    const [w, s, e, n] = source.region;
    const [west, south, east = west, north = south] = coords.map(Number);
    if (west < w || south < s || east > e || north > n || west > east || south > north) return reject(400);
    if (id === "hydrobasins" && q.get("part") === "wbd" && !allowsWbd([west, south, east, north], lookup))
      return reject(404);
    return () => adapter.load(request);
  }
  function dispatch(request: Request) {
    const route = prepare(request);
    return typeof route === "function" ? route() : route;
  }
  dispatch.prepare = prepare;
  return dispatch;
}

// The US supplement is an independent recipient even on the combined route.
export function allowsWbd([w, s, e, n]: readonly number[], lookup = sourceFor) {
  const source = lookup("wbd");
  if (!source?.enabled || source.family !== "vectors" || source.route !== "usgs-wbd") return false;
  const [west, south, east, north] = source.region;
  return w >= west && s >= south && e <= east && n <= north;
}

// Each approved recipient gets its own fixed query and spatial precision.
// A fallback never inherits its predecessor's destination or headers.
const recipients = new Set([
  "earth",
  "swiss",
  "canada",
  "planet",
  "soilgrids",
  "swiss-tile",
  "gem",
  "hihydro",
]);
// One permission covers Earth Search and both rasters from prior search results.
export function sentinelRetirement(path: string) {
  if (!recipients.has("earth") && (path === "/api/remote/earth" || path.startsWith(sentinelPrefix)))
    return reject(410);
  return undefined;
}

export { sentinelDay };

const MiB = 1024 * 1024;
const decimal = /^-?\d{1,3}(?:\.\d{1,6})?$/;
const whole = /^-?\d{1,3}$/;
const planet = "https://tiles.openfreemap.org/planet";
const version = /^[\w-][\w.-]{0,63}$/;
const hihydro =
  "https://data.naturalcapitalalliance.stanford.edu/download/global/HiHydroSoilv2/HiHydroSoilV2_Soil_Groups_250m_reclassified.tif";
const exact = (q: URLSearchParams, ...keys: string[]) =>
  q.size === keys.length && keys.every((k) => q.has(k));

type Source = {
  address: string;
  format: "json" | "planet" | "vector" | "coverage" | "range";
  timeout: number;
  bytes: number;
  items?: number;
  since?: number;
};

function target(kind: string, q: URLSearchParams): Source | undefined {
  const lon = q.get("lon") ?? "",
    lat = q.get("lat") ?? "";
  const point = decimal.test(lon) && decimal.test(lat);
  if (kind === "earth" || kind === "swiss") {
    const period = kind === "earth" && exact(q, "bbox", "start", "end");
    if (!period && !exact(q, "bbox")) return;
    const raw = q.get("bbox")!.split(",");
    if (raw.length !== 4 || !raw.every((n) => decimal.test(n))) return;
    const [w, s, e, n] = raw.map(Number);
    if (w >= e || s >= n || e - w > 5 || n - s > 1.5) return;
    const bbox = [w, s, e, n].join(",");
    if (kind === "earth") {
      if (w < -180 || e > 180 || s < -56 || n > 84) return;
      const since = Math.floor(Date.now() / 1000) * 1000 - 370 * 86400000;
      let datetime = new Date(since).toISOString().slice(0, 19) + "Z/..";
      if (period) {
        const start = q.get("start")!,
          end = q.get("end")!;
        if (
          !sentinelDay(start) ||
          !sentinelDay(end) ||
          start > end ||
          Date.parse(end) - Date.parse(start) >= 370 * 86400000
        )
          return;
        datetime = start + "T00:00:00Z/" + end + "T23:59:59.999Z";
      }
      const params = new URLSearchParams({
        bbox,
        collections: "sentinel-2-l2a",
        datetime,
        limit: "12",
      });
      return {
        address: "https://earth-search.aws.element84.com/v1/search?" + params,
        format: "json",
        timeout: 10000,
        bytes: 2 * MiB,
        items: 12,
        since: period ? undefined : since,
      };
    }
    if (w < 5 || s < 45 || e > 11.5 || n > 48.5 || w > 10.53 || e < 5.94 || s > 47.82 || n < 45.8) return;
    const params = new URLSearchParams({ collections: "ch.swisstopo.swissalti3d", bbox, limit: "100" });
    return {
      address: "https://data.geo.admin.ch/api/stac/v0.9/search?" + params,
      format: "json",
      timeout: 12000,
      bytes: 2 * MiB,
      items: 100,
    };
  }
  if (kind === "canada") {
    if (!exact(q, "lon", "lat") || !point || +lon < -142 || +lon > -51 || +lat < 40 || +lat > 85) return;
    const params = new URLSearchParams({
      collections: "hrdem-lidar",
      limit: "8",
      intersects: JSON.stringify({ type: "Point", coordinates: [+lon, +lat] }),
    });
    return {
      address: "https://datacube.services.geo.ca/stac/api/search?" + params,
      format: "json",
      timeout: 3000,
      bytes: 512 * 1024,
      items: 8,
    };
  }
  if (kind === "planet") {
    if (!q.size) return { address: planet, format: "planet", timeout: 7500, bytes: 512 * 1024 };
    if (!exact(q, "version", "x", "y")) return;
    const edition = q.get("version")!,
      x = q.get("x")!,
      y = q.get("y")!;
    if (!version.test(edition) || ![x, y].every((n) => /^\d{1,5}$/.test(n) && +n < 2 ** 14)) return;
    return {
      address: planet + "/" + edition + "/14/" + Number(x) + "/" + Number(y) + ".pbf",
      format: "vector",
      timeout: 7500,
      bytes: 3 * MiB,
    };
  }
  if (kind === "soilgrids") {
    if (
      !exact(q, "lon", "lat", "property", "depth", "statistic") ||
      !point ||
      Math.abs(+lon) > 180 ||
      Math.abs(+lat) > 90
    )
      return;
    const property = q.get("property")!,
      depth = q.get("depth")!,
      statistic = q.get("statistic")!;
    if (
      !["sand", "clay"].includes(property) ||
      !["0-5cm", "5-15cm", "15-30cm", "30-60cm", "60-100cm", "100-200cm"].includes(depth) ||
      !["mean", "Q0.05", "Q0.95"].includes(statistic)
    )
      return;
    const crs = "http://www.opengis.net/def/crs/EPSG/0/4326";
    const params = new URLSearchParams({
      map: "/map/" + property + ".map",
      SERVICE: "WCS",
      VERSION: "2.0.1",
      REQUEST: "GetCoverage",
      COVERAGEID: [property, depth, statistic].join("_"),
      FORMAT: "image/tiff",
      SUBSETTINGCRS: crs,
      OUTPUTCRS: crs,
    });
    const window = (x: number) => "(" + (x - 0.0056).toFixed(6) + "," + (x + 0.0056).toFixed(6) + ")";
    params.append("SUBSET", "Lat" + window(+lat));
    params.append("SUBSET", "Long" + window(+lon));
    return {
      address: "https://maps.isric.org/mapserv?" + params,
      format: "coverage",
      timeout: 4000,
      bytes: 128 * 1024,
    };
  }
  const raster = (address: string): Source => ({ address, format: "range", timeout: 15000, bytes: 24 * MiB });
  if (kind === "hihydro" && !q.size) return raster(hihydro);
  if (kind === "swiss-tile" && exact(q, "id")) {
    const id = q.get("id")!,
      tile = /^swissalti3d_20\d{2}_(\d{4})-(\d{4})$/.exec(id);
    if (!tile || +tile[1] < 2400 || +tile[1] > 2900 || +tile[2] < 1000 || +tile[2] > 1400) return;
    return raster("https://data.geo.admin.ch/ch.swisstopo.swissalti3d/" + id + "/" + id + "_2_2056_5728.tif");
  }
  if (kind === "gem" && exact(q, "lat", "lon")) {
    if (!whole.test(lat) || !whole.test(lon) || +lat < -60 || +lat > 84 || +lon < -180 || +lon > 179) return;
    const group = (x: number) => (x < 0 ? "m" : "p") + Math.abs(10 * Math.floor(x / 10));
    const tile = (x: number) => (x < 0 ? "m" + Math.abs(x) : String(x));
    const asset =
      "gem-15_v1.1.0/" +
      group(+lat) +
      "_" +
      group(+lon) +
      "/w" +
      tile(+lon) +
      "s" +
      tile(+lat) +
      "/dtm/zall/mosaic.tif";
    return raster(
      "https://storage.googleapis.com/storage/v1/b/climate-and-sustainability/o/" +
        encodeURIComponent(asset) +
        "?alt=media",
    );
  }
  return undefined;
}

// These sources need large-file offsets and exact body lengths. Check both
// declared and actual bytes, including chunked or compressed responses.
export async function readBytes(response: Response, limit: number, signal: AbortSignal) {
  if (signal.aborted || !response.body || Number(response.headers.get("Content-Length")) > limit) {
    void response.body?.cancel().catch(() => {});
    return;
  }
  const reader = response.body.getReader(),
    bytes = new Uint8Array(limit);
  let length = 0;
  const cancel = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) return signal.aborted ? undefined : bytes.subarray(0, length);
      if (length + value.length > limit) {
        cancel();
        return;
      }
      bytes.set(value, length);
      length += value.length;
    }
    return undefined;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export async function handleRemote(
  request: Request,
  fetcher = globalThis.fetch,
  approved: ReadonlySet<string> = recipients,
): Promise<Response> {
  if (request.method !== "GET") return reject(405);
  const url = new URL(request.url);
  const retired = sentinelRetirement(url.pathname);
  if (retired) return retired;
  const kind = /^\/api\/remote\/([a-z-]+)$/.exec(url.pathname)?.[1];
  if (!kind || !recipients.has(kind)) return reject(404);
  if (!approved.has(kind)) return reject(403);
  const source = target(kind, url.searchParams);
  if (!source) return reject(400);

  const range = request.headers.get("Range");
  const partial = source.format === "range";
  const match = /^bytes=(\d{1,15})-(\d{1,15})$/.exec(range ?? "");
  const start = Number(match?.[1]),
    end = Number(match?.[2]);
  if (partial ? !match || end < start || end - start + 1 > source.bytes : range !== null) return reject(416);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(source.timeout)]);
  try {
    signal.throwIfAborted();
    const response = await fetcher(source.address, {
      signal,
      cache: "no-store",
      redirect: "manual",
      headers: partial ? { Range: "bytes=" + start + "-" + end } : {},
    });
    if (
      response.status !== (partial ? 206 : 200) ||
      response.redirected ||
      response.headers.has("Retry-After")
    ) {
      const failure = new UpstreamStatus(response);
      return failure.status === 404 && failure.retryAt === undefined ? reject(404) : failure.reply();
    }
    const headers = new Headers(noStore);
    let limit = source.bytes;
    if (partial) {
      const text = response.headers.get("Content-Range");
      const actual = /^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15})$/.exec(text ?? "");
      if (
        !actual ||
        +actual[1] !== start ||
        +actual[2] < start ||
        +actual[2] !== Math.min(end, +actual[3] - 1)
      ) {
        void response.body?.cancel().catch(() => {});
        return reject(502);
      }
      limit = +actual[2] - start + 1;
      headers.set("Content-Range", text!);
      headers.set("Accept-Ranges", "bytes");
    }
    const bytes = await readBytes(response, limit, signal);
    if (!bytes || (partial && bytes.length !== limit)) return reject(502);
    if (source.format === "json" || source.format === "planet") {
      const data = JSON.parse(new TextDecoder().decode(bytes));
      if (source.format === "planet") {
        const template = data?.tiles?.[0];
        const edition =
          typeof template === "string" &&
          /^https:\/\/tiles\.openfreemap\.org\/planet\/([\w-][\w.-]{0,63})\/\{z\}\/\{x\}\/\{y\}\.pbf$/.exec(
            template,
          );
        return edition ? Response.json({ tiles: [template] }, { headers }) : reject(502);
      }
      if (!Array.isArray(data?.features) || data.features.length > source.items!) return reject(502);
      if (kind === "earth") {
        const start = url.searchParams.get("start"),
          end = url.searchParams.get("end");
        const conflicts = new Set<string>();
        const claims = new Map<string, Claim>();
        let invalid = false;
        for (const scene of data.features) {
          // Older unfiltered responses can omit the collection. A reviewed
          // historical search must prove both collection and UTC day.
          if (scene?.collection !== "sentinel-2-l2a" && (start || scene?.collection !== undefined)) {
            invalid = true;
            continue;
          }
          if (start && end) {
            // Compare UTC days even when a publisher gives an offset.
            const day = sentinelInstant(scene?.properties?.datetime)?.slice(0, 10);
            if (!day || day < start || day > end) invalid = true;
          }
          // A sibling can invalidate the page. Even on a rejected page,
          // a verified contradiction can disqualify a held observation.
          const pin = sentinelClaim(scene, !!start);
          if (!pin) continue;
          const previous = claims.get(pin.id);
          if (pin.conflict || (previous && !sameClaim(previous, pin))) conflicts.add(pin.id);
          else claims.set(pin.id, pin);
        }
        if (invalid) {
          if (conflicts.size) headers.set("X-Sentinel-Conflicts", [...conflicts].sort().join(","));
          // Only relay coherent in-period claims. A later duplicate may
          // have disputed an earlier row even if that row passed alone.
          const recheck = sentinelRecheck([...claims.values()].filter(({ id, scene }) =>
            !conflicts.has(id) && (start && end ? scene.date >= start && scene.date <= end :
              source.since !== undefined && Date.parse(scene.instant) >= source.since)));
          if (recheck) headers.set("X-Sentinel-Recheck", recheck);
          return new Response(null, { status: 502, headers });
        }
        // A short page can still be incomplete. Never follow or forward
        // pagination links, which can include the study bounds or a token.
        const { features, numberMatched, links } = data;
        const count = Number.isSafeInteger(numberMatched) && numberMatched >= features.length;
        const next = Array.isArray(links) && links.some(
          (link) => link?.rel === "next" && typeof link.href === "string" && /^\S+$/.test(link.href),
        );
        return Response.json(
          { features, numberMatched: count ? numberMatched : undefined, limited: next || undefined },
          { headers },
        );
      }
      return Response.json({ features: data.features }, { headers });
    }
    if (
      source.format === "coverage" &&
      !response.headers.get("Content-Type")?.toLowerCase().startsWith("image/tiff")
    )
      return reject(502);
    headers.set("Content-Type", source.format === "vector" ? "application/x-protobuf" : "image/tiff");
    headers.set("Content-Length", String(bytes.length));
    return new Response(bytes, { status: response.status, headers });
  } catch {
    return reject(502);
  }
}
