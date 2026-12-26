import { forwardRasterRange } from "./global-media.mjs";

const worldCoverRoot = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map";
const canopyRoot =
  "https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3/chm";

function sourceFor(path: string): string | null {
  const canopy = /^\/api\/cover\/canopy\/([0-3]{10})$/.exec(path);
  if (canopy) return canopyRoot + "/" + canopy[1] + ".tif";

  const tile = /^\/api\/cover\/worldcover\/([NS])(\d{2})([EW])(\d{3})$/.exec(path);
  if (!tile) return null;
  const [, latSign, lat, lonSign, lon] = tile;
  // WorldCover's tile names identify the SW corner of each 3 × 3 degree block.
  if (
    +lat % 3 ||
    +lon % 3 ||
    +lat > (latSign === "S" ? 90 : 87) ||
    +lon > (lonSign === "W" ? 180 : 177) ||
    (latSign === "S" && +lat === 0) ||
    (lonSign === "W" && +lon === 0)
  )
    return null;
  return worldCoverRoot + "/ESA_WorldCover_10m_2021_v200_" + latSign + lat + lonSign + lon + "_Map.tif";
}

export async function handleCover(request: Request, fetcher = globalThis.fetch): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
  const url = new URL(request.url);
  const source = !url.search && sourceFor(url.pathname);
  if (!source) return new Response(null, { status: 404 });
  return forwardRasterRange(request, source, fetcher);
}
