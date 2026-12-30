import { boundedBytes } from "../shared/providers/response.ts";
import { UpstreamStatus } from "./providers/atlas-response.ts";
import { checkLandscapeStatus } from "./providers/landscape-response.ts";
import {
  mapRecord,
  minZoom,
  maxZoom,
  pointLimit,
  tileLimit,
  type Row,
  type GeologicRecord,
} from "../shared/providers/geology-contract.ts";

function error(message: string, status: number) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "no-store" } });
}

function sourceFor(url: URL) {
  const tile = /^\/api\/geology\/tile\/(\d{2})\/(0|[1-9]\d{0,4})\/(0|[1-9]\d{0,4})$/.exec(url.pathname);
  if (tile && !url.search) {
    const [z, x, y] = tile.slice(1).map(Number);
    if (z >= minZoom && z <= maxZoom && x < 2 ** z && y < 2 ** z)
      return { url: `https://tiles.macrostrat.org/carto/${z}/${x}/${y}`, tile: true };
  }
  const params = url.searchParams;
  if (url.pathname !== "/api/geology/point" || params.size !== 2) return;
  const lng = params.get("lng"),
    lat = params.get("lat");
  const decimal = /^-?\d{1,3}(?:\.\d{1,7})?$/;
  if (!lng || !lat || !decimal.test(lng) || !decimal.test(lat) || Math.abs(+lng) > 180 || Math.abs(+lat) > 90)
    return;
  const coords = `lat=${Number(lat).toFixed(7)}&lng=${Number(lng).toFixed(7)}`;
  return { url: "https://macrostrat.org/api/v2/geologic_units/map?" + coords, tile: false };
}

const isRow = (row: unknown): row is Row => !!row && typeof row === "object" && !Array.isArray(row);

function pointRecords(bytes: Uint8Array): GeologicRecord[] {
  const result: unknown = JSON.parse(new TextDecoder().decode(bytes));
  const data = isRow(result) && result.success;
  if (
    !isRow(data) ||
    data.v !== 2 ||
    data.license !== "CC-BY 4.0" ||
    !Array.isArray(data.data) ||
    data.data.length > 24 ||
    !isRow(data.refs)
  )
    throw new Error("Unsupported map records.");
  const refs = data.refs;
  return data.data.map((row: unknown) => {
    if (!isRow(row) || typeof row.source_id !== "number") throw new Error("Invalid map record.");
    return mapRecord(row, refs[row.source_id]);
  });
}

export async function handleGeology(request: Request, fetcher = globalThis.fetch): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
  const url = new URL(request.url);
  const source = sourceFor(url);
  if (!source)
    return error("Invalid geology tile or location.", url.pathname === "/api/geology/point" ? 400 : 404);
  // Reuse only public, unmodified map tiles. Never cache point locations or forward client headers.
  const cache = source.tile ? globalThis.caches?.default : undefined;
  const hit = await cache?.match(url.href).catch(() => undefined);
  if (hit) return hit;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(11000)]);
  try {
    signal.throwIfAborted();
    const type = source.tile ? "application/x-protobuf" : "application/json";
    const response = await fetcher(source.url, {
      signal,
      redirect: "manual",
      headers: { Accept: type, "User-Agent": "LandformPlanner/1.0 (geologic map viewer)" },
    });
    checkLandscapeStatus(response);
    const bytes = await boundedBytes(response, source.tile ? tileLimit : pointLimit, type);
    signal.throwIfAborted();
    const headers = {
      "Cache-Control": source.tile && bytes.length ? "public, max-age=86400" : "no-store",
      "X-Content-Type-Options": "nosniff",
    };
    if (!source.tile) return Response.json(pointRecords(bytes), { headers });
    const tile = new Response(bytes, { headers: { ...headers, "Content-Type": type } });
    if (cache && bytes.length) await cache.put(url.href, tile.clone()).catch(() => {});
    return tile;
  } catch (failure) {
    if (failure instanceof UpstreamStatus) return failure.reply();
    return error("Geologic mapping is unavailable.", 502);
  }
}
