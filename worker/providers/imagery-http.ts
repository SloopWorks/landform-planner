import { UpstreamStatus } from "./atlas-response.ts";
import { readBytes } from "./remote.ts";

// The browser treats 401 as a lost planner session. Only 403 crosses
// this boundary for a supplier refusal, including ArcGIS token errors.
function failure(code: unknown) {
  if (code === 401 || code === 403 || code === 498 || code === 499) return 403;
  if (code === 410 || code === 429 || code === 503) return code;
  return 502;
}

export function checkAerialStatus(response: Response) {
  if (response.status === 200 && !response.redirected && !response.headers.has("Retry-After")) return;
  const error = new UpstreamStatus(response);
  error.status = failure(error.status);
  if (error.status === 502 && error.retryAt !== undefined) error.status = 503;
  throw error;
}

// ArcGIS can also return a refusal in a successful JSON response.
export function checkAerialError(data: unknown) {
  if (!data || typeof data !== "object" || !("error" in data)) return;
  const error = data.error;
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  throw new UpstreamStatus(new Response(null, { status: failure(code) }));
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
  checkAerialStatus(response);
  const media = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  const json = media === "application/json";
  if (!json && (operation === "query" || media !== "image/tiff")) {
    void response.body?.cancel().catch(() => {});
    throw Error("Unexpected image service response.");
  }
  const body = await readBytes(response, json ? 512 * 1024 : 5 * 1024 * 1024, signal);
  if (!body?.length) throw Error("Missing or oversized response.");
  if (json) {
    const result: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    checkAerialError(result);
    if (operation === "query") return result;
  } else if (
    (body[0] === 73 && body[1] === 73 && body[2] === 42 && body[3] === 0) ||
    (body[0] === 77 && body[1] === 77 && body[2] === 0 && body[3] === 42)
  )
    return body;
  throw Error("Unexpected raster.");
}
