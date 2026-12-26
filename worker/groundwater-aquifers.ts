// Fixed USGS Principal Aquifer Viewer source and regional zoom. Tile indices
// keep property coordinates out of both the upstream URL and request headers.
const origin = "https://d1el80s3n6jq7s.cloudfront.net";
const maxBytes = 256 * 1024;

function error(message: string, status = 502, headers = {}) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export async function handleGroundAquifers(
  request: Request,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== "GET") return error("Use GET for aquifer data.", 405, { Allow: "GET" });
  const { pathname, searchParams: params } = new URL(request.url);
  if (pathname !== "/api/groundwater/aquifers") return error("Unknown aquifer layer.", 404);
  const x = Number(params.get("x")),
    y = Number(params.get("y"));
  // Includes a margin around the published extents for the regional view.
  if (
    params.size !== 2 ||
    !Number.isInteger(x) ||
    x < 1 ||
    x > 21 ||
    params.get("x") !== String(x) ||
    !Number.isInteger(y) ||
    y < 13 ||
    y > 29 ||
    params.get("y") !== String(y)
  )
    return error("Choose a valid regional aquifer tile.", 400);

  const key = "aquifer-tiles/6/" + x + "/" + y + ".pbf";
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
  try {
    signal.throwIfAborted();
    const response = await fetcher(origin + "/" + key, { signal, redirect: "manual" });
    const cap = response.status === 404 ? 2048 : maxBytes;
    if (
      ![200, 404].includes(response.status) ||
      !response.body ||
      Number(response.headers.get("Content-Length")) > cap
    ) {
      void response.body?.cancel().catch(() => {});
      throw new Error();
    }
    // Bound the decoded stream even when gzip or chunked transfer is used.
    const reader = response.body.getReader(),
      bytes = new Uint8Array(cap);
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > cap) {
        void reader.cancel().catch(() => {});
        throw new Error();
      }
      bytes.set(value, size);
      size += value.length;
    }
    signal.throwIfAborted();
    const body = bytes.subarray(0, size);
    const headers = {
      "Cache-Control": "public, max-age=86400",
      "X-Retrieved": new Date().toISOString().slice(0, 10),
      "X-Content-Type-Options": "nosniff",
    };
    // Sparse MVT sets omit tiles offshore and in unmapped regions. A generic
    // 404 or outage must never look like a valid gap in source coverage.
    if (response.status === 404) {
      const xml = new TextDecoder().decode(body);
      if (xml.includes("<Code>NoSuchKey</Code>") && xml.includes("<Key>" + key + "</Key>"))
        return new Response(null, { status: 204, headers });
      throw new Error();
    }
    if (body[0] !== 0x1a) throw new Error(); // protobuf Tile.layers field
    return new Response(body, {
      headers: { ...headers, "Content-Type": "application/vnd.mapbox-vector-tile" },
    });
  } catch {
    return error("USGS aquifer tile unavailable. Try again.");
  }
}
