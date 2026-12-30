import { UpstreamStatus } from "./atlas-response.ts";
import { readBytes } from "./remote.ts";

// The browser treats 401 as a lost planner session. Only 403 crosses
// this boundary for a supplier refusal, including ArcGIS token errors.
function failure(code: unknown) {
  if (code === 401 || code === 403 || code === 498 || code === 499) return 403;
  if (code === 410 || code === 429 || code === 503) return code;
  return 502;
}

function arcgisFailure(data: unknown) {
  if (!data || typeof data !== "object" || !("error" in data)) return;
  const error = data.error;
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return failure(code);
}

// ArcGIS can supply the failure code in JSON and the retry hint in HTTP.
export function checkAerialError(data: unknown, response?: Response) {
  const status = arcgisFailure(data);
  if (!status) return;
  const error = new UpstreamStatus(response ?? new Response(null, { status }));
  error.status = status;
  throw error;
}

export async function checkAerialStatus(
  response: Response,
  signal: AbortSignal,
  limit: number,
  mode: "strict" | "access" = "strict",
) {
  if (response.status === 200 && !response.redirected && (mode === "access" || !response.headers.has("Retry-After")))
    return;
  const http = failure(response.status);
  let terminal;
  // A generic HTTP failure or a success with a retry hint can wrap a
  // terminal ArcGIS error. Read within the existing limit regardless of MIME.
  if ((response.status >= 400 || response.ok) && (http === 502 || http === 503) && response.body) {
    try {
      const bytes = await readBytes(response, limit, signal);
      if (bytes?.length) {
        const code = arcgisFailure(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
        if (code === 403 || code === 410 || code === 429) terminal = code;
      }
    } catch {
      // Unreadable errors retain their HTTP failure. Never use them as data.
    }
  }
  // Keep each caller's handling of ordinary outages and HTTP retry hints.
  if (mode === "access" && !response.ok && http !== 403 && !terminal) return;
  const error = new UpstreamStatus(response);
  error.status = terminal ?? http;
  if (error.status === 502 && error.retryAt !== undefined) error.status = 503;
  throw error;
}

export type Transport = { fetch: typeof fetch; signal: AbortSignal };

export function aerialBytes(
  service: string,
  operation: "query",
  fields: Record<string, string>,
  transport: Transport,
): Promise<unknown>;
export function aerialBytes(
  service: string,
  operation: "exportImage",
  fields: Record<string, string>,
  transport: Transport,
): Promise<Uint8Array<ArrayBuffer>>;
export async function aerialBytes(
  service: string,
  operation: "query" | "exportImage",
  fields: Record<string, string>,
  transport: Transport,
) {
  const url = new URL(service + "/" + operation);
  url.search = new URLSearchParams(fields).toString();
  const { signal, fetch: fetcher } = transport;
  signal.throwIfAborted();
  const response = await fetcher(url, { cache: "no-store", redirect: "manual", signal });
  await checkAerialStatus(response, signal, 512 * 1024);
  const media = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  const json = media === "application/json";
  const raster = operation === "exportImage" && media === "image/tiff";
  const body = await readBytes(response, raster ? 5 * 1024 * 1024 : 512 * 1024, signal);
  if (!body?.length) throw Error("Missing or oversized response.");
  if (raster && (
    (body[0] === 73 && body[1] === 73 && body[2] === 42 && body[3] === 0) ||
    (body[0] === 77 && body[1] === 77 && body[2] === 0 && body[3] === 42)
  )) return body;
  // An incorrect media type cannot hide a refusal or authorize a result.
  if (body.length <= 512 * 1024) {
    const result: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    checkAerialError(result);
    if (json && operation === "query") return result;
  }
  throw Error("Unexpected image service response.");
}
