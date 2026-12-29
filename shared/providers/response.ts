export class SourceTooLarge extends Error {}

// Content-Length may be missing or describe compressed data. Always count the
// decoded bytes delivered by fetch, including the chunk that crosses the cap.
async function* chunks(body: ReadableStream<Uint8Array>, limit: number) {
  const reader = body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw new SourceTooLarge("Source response too large.");
      }
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

export async function readText(body: ReadableStream<Uint8Array>, limit: number) {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of chunks(body, limit)) text += decoder.decode(chunk, { stream: true });
  return text + decoder.decode();
}

export async function readBytes(body: ReadableStream<Uint8Array>, limit: number) {
  // Regional rasters permit up to 14 MiB. Grow for large files instead of
  // reserving that entire budget on every small map request.
  let buffer = new Uint8Array(Math.min(limit, 64 * 1024));
  let size = 0;
  for await (const chunk of chunks(body, limit)) {
    const end = size + chunk.byteLength;
    if (end > buffer.length) {
      const larger = new Uint8Array(Math.min(limit, Math.max(end, buffer.length * 2)));
      larger.set(buffer);
      buffer = larger;
    }
    buffer.set(chunk, size);
    size = end;
  }
  return size === buffer.length ? buffer : buffer.slice(0, size);
}

/** Use for complete files. Providers accepting other statuses check those before reading. */
export async function boundedBytes(response: Response, limit: number, type?: string) {
  if (
    response.status !== 200 ||
    !response.body ||
    (type && response.headers.get("content-type")?.split(";")[0].trim() !== type) ||
    Number(response.headers.get("content-length")) > limit
  ) {
    void response.body?.cancel().catch(() => {});
    throw new Error("Invalid source response.");
  }
  return readBytes(response.body, limit);
}
