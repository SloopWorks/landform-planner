// @ts-check
// Static assets can return the complete MP4 even for a Range request. Support
// the single byte ranges used by media players without buffering the file.
/** @param {Request} request @param {import("./runtime").Env["ASSETS"]} assets @param {number} fileSize */
export async function tourVideo(request, assets, fileSize) {
  const response = await assets.fetch(request);
  if (response.status !== 200 || response.headers.has("Content-Encoding")) return response;
  const size = Number(response.headers.get("Content-Length") ?? fileSize);
  if (!Number.isSafeInteger(size) || size <= 0) return response;

  const headers = new Headers(response.headers);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Length", String(size));
  const range = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get("Range") || "");
  const validator = request.headers.get("If-Range");
  if (request.method !== "GET" || !range || !(range[1] || range[2]) ||
      (validator && validator !== headers.get("ETag"))) {
    return new Response(response.body, { headers });
  }

  const first = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const last = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
  if (first > last) {
    await response.body?.cancel();
    return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
  }

  headers.set("Content-Range", `bytes ${first}-${last}/${size}`);
  const length = last - first + 1;
  headers.set("Content-Length", String(length));
  if (!response.body || length === size) return new Response(response.body, { status: 206, headers });

  // Workers derives Content-Length from the body. Stop reading as soon as
  // the requested interval is complete, including two-byte playback probes.
  const { readable, writable } = new FixedLengthStream(length);
  let offset = 0;
  const slice = new TransformStream({
    transform(chunk, controller) {
      const next = offset + chunk.byteLength;
      if (next > first) {
        controller.enqueue(chunk.subarray(Math.max(0, first - offset), last + 1 - offset));
      }
      offset = next;
      if (offset > last) controller.terminate();
    }
  });
  // A cancelled seek aborts the pipe. Other errors propagate to the body.
  response.body.pipeThrough(slice).pipeTo(writable).catch(() => {});
  return new Response(readable, { status: 206, headers });
}
