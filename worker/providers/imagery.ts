import { hostedAerial, imagerySource } from "../../shared/sources/imagery.ts";
import { coversImageryFrame } from "../../shared/evidence/imagery-grid.ts";
import {
  parseImageryRequest,
  parseImagePins,
  type ImageryCatalog,
  type ImageryPin,
} from "../../shared/providers/imagery-contract.ts";
import { naipRegistration, parseRasterSourceIds } from "../usgs.mjs";
import { UpstreamStatus } from "./atlas-response.ts";
import { aerialBytes } from "./imagery-http.ts";
import { encodeCatalog, imageryBinding, loadImageryCatalog } from "./imagery-catalog.ts";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const reject = (status: number) => new Response(null, { status, headers });

function aerialId(path: string) {
  return /^\/api\/imagery\/([a-z0-9-]{1,40})\/(catalog|image)$/.exec(path)?.[1];
}

function registeredBinding(id: string) {
  return imagerySource(id) && imageryBinding(id);
}

// The original US overview and legacy pins share the preview delivery's
// permission and fixed destination. Malformed pins still fail grid validation.
export function aerialRetirement(url: URL, local: boolean) {
  if (url.pathname === "/api/us/imagery") {
    const pins = url.searchParams.get("sourceIds");
    const ids = pins === null ? undefined : parseRasterSourceIds(pins);
    if (ids === null) return;
    const registration = naipRegistration(ids);
    return registration instanceof Response ? registration : undefined;
  }
  const id = aerialId(url.pathname);
  return id && (!registeredBinding(id) || (!local && !hostedAerial(id))) ? reject(410) : undefined;
}

function verified(catalog: ImageryCatalog, pins: ImageryPin[], analysis: boolean) {
  const { items, frame } = catalog;
  const spacing = Math.min(
    (frame.east - frame.west) / frame.columns,
    (frame.north - frame.south) / frame.rows,
  );
  return (
    pins.length === items.length &&
    pins.every((pin) =>
      items.some((i) => i.id === pin.id && i.revision === pin.revision && i.native <= spacing + 1e-6),
    ) &&
    (!analysis ||
      coversImageryFrame(
        frame,
        items.map((i) => i.rings),
      ))
  );
}

export async function handleImagery(request: Request, fetcher = globalThis.fetch) {
  if (request.method !== "GET") return reject(405);
  const url = new URL(request.url);
  const id = aerialId(url.pathname);
  if (!id) return reject(404);
  const binding = registeredBinding(id);
  if (!binding) return reject(410);
  const parsed = parseImageryRequest(url);
  if (!parsed || request.headers.has("Range")) return reject(400);
  const { delivery, frame, pins } = parsed;
  const selected = pins ? parseImagePins(pins) : undefined;
  const analysis = delivery.operation === "analysis";
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(pins ? 20000 : 12000)]);
  const transport = { signal, fetch: fetcher };
  try {
    const result = await loadImageryCatalog(delivery, binding, frame, transport, selected);
    signal.throwIfAborted();
    if (!result) return reject(409);
    const { catalog, identities, limits, conflicts } = result;
    if (!pins)
      return new Response(encodeCatalog(catalog), {
        headers: {
          ...headers,
          "Content-Type": "application/json",
          ...(identities && { "X-Imagery-Records": identities }),
          ...(limits && { "X-Imagery-Limits": limits }),
          ...(conflicts && { "X-Imagery-Conflicts": conflicts }),
        },
      });
    if (!selected || !verified(catalog, selected, analysis)) return reject(409);
    const bytes = await aerialBytes(
      binding.service,
      "exportImage",
      {
        f: "image",
        format: "tiff",
        pixelType: "U8",
        compression: "LZ77",
        bbox: [frame.west, frame.south, frame.east, frame.north].join(","),
        bboxSR: String(frame.epsg),
        imageSR: String(frame.epsg),
        size: [frame.columns, frame.rows].join(","),
        adjustAspectRatio: "false",
        validateExtent: "true",
        interpolation: "RSP_NearestNeighbor",
        bandIds: analysis ? "0,1,2,3" : "0,1,2",
        renderingRule: JSON.stringify({ rasterFunction: id === "usgs-naip" ? "NaturalColor" : "None" }),
        mosaicRule: JSON.stringify({
          mosaicMethod: "esriMosaicLockRaster",
          lockRasterIds: selected.map((p) => p.id),
          mosaicOperation: "MT_FIRST",
        }),
      },
      transport,
    );
    return new Response(bytes, {
      headers: { ...headers, "Content-Type": "image/tiff", "X-Imagery-Delivery": id, "X-Imagery-Pins": pins },
    });
  } catch (error) {
    if (error instanceof UpstreamStatus) return error.reply();
    return reject(signal.aborted ? 504 : 502);
  }
}
