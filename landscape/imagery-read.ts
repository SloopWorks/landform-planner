import { hostedAerial } from "../shared/sources/imagery.ts";
import { rasterRequest } from "../global-terrain.mjs";
import {
  imagePins,
  imageryPath,
  readImageryCatalog,
  readImageryConflicts,
  readImageryLimits,
  type ImageryCatalog,
  type ImageryFrame,
  type ImageryPin,
} from "../shared/providers/imagery-contract.ts";
import { readNaipRecords } from "../shared/providers/naip-record.ts";
import type { ImageryBudget } from "./imagery-types.ts";

export const catalogByteLimit = 256 * 1024;
export const imageByteLimit = 5 * 1024 * 1024;

// Filter the review menu before any lookup. The Worker separately checks
// the invitation or opt-in loopback preview and each delivery registration.
export function availableAerial(id: string) {
  const page = globalThis.location;
  return !page || (page.protocol === "https:" && hostedAerial(id)) ||
    (page.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(page.hostname));
}

function focusedSignal(parent: AbortSignal, ms: number) {
  parent.throwIfAborted();
  return AbortSignal.any([parent, AbortSignal.timeout(ms)]);
}
function unexpected(response: Response) {
  void response.body?.cancel().catch(() => {});
  throw Error("Unexpected imagery response.");
}

export type AerialCatalog = ImageryCatalog & {
  records?: ReadonlyMap<number, string>;
  limits?: ReturnType<typeof readImageryLimits>;
  conflicts?: ReadonlySet<number>;
};

export async function readCatalog(
  id: string,
  frame: ImageryFrame,
  parent: AbortSignal,
  budget: ImageryBudget,
): Promise<AerialCatalog | null> {
  const signal = focusedSignal(parent, 14_000);
  const response = await rasterRequest(
    imageryPath(id, frame),
    signal,
    budget,
    catalogByteLimit,
  );
  if (!response) return null;
  if (
    response.status !== 200 ||
    !/^application\/json(?:;|$)/i.test(
      response.headers.get("Content-Type") ?? "",
    )
  )
    unexpected(response);
  const value: unknown = await response.json();
  signal.throwIfAborted();
  const catalog = readImageryCatalog(value, id, frame);
  const records = id === "usgs-naip" || id === "fpac-naip"
    ? readNaipRecords(response.headers.get("X-Imagery-Records"), catalog.items.map(i => i.id))
    : undefined;
  const limits = readImageryLimits(response.headers.get("X-Imagery-Limits"), catalog);
  const conflicts = readImageryConflicts(response.headers.get("X-Imagery-Conflicts"), catalog);
  return { ...catalog, ...(records && { records }), ...(limits && { limits }), ...(conflicts && { conflicts }) };
}

// Reauthorize every crop. A provider-supplied URL or cached object ID by
// itself can never select a destination or become the source of the pixels.
export async function readPinnedImage(
  id: string,
  frame: ImageryFrame,
  pins: ImageryPin[],
  parent: AbortSignal,
  budget: ImageryBudget,
) {
  const signal = focusedSignal(parent, 22_000);
  const response = await rasterRequest(
    imageryPath(id, frame, pins),
    signal,
    budget,
    imageByteLimit,
  );
  if (!response) return null;
  if (
    response.status !== 200 ||
    !/^image\/tiff(?:;|$)/i.test(response.headers.get("Content-Type") ?? "") ||
    response.headers.get("X-Imagery-Delivery") !== id ||
    response.headers.get("X-Imagery-Pins") !== imagePins(pins)
  )
    unexpected(response);
  const bytes = await response.arrayBuffer();
  signal.throwIfAborted();
  return bytes;
}
