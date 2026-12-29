/// <reference types="node" />
// Server-only companion for a dedicated SWIP feedback gateway. Use a service
// binding. Never expose the gateway origin or keys to the site's assets.
import { timingSafeEqual } from "node:crypto";

type Row = Record<string, unknown>;
type Keys = Record<"ingest" | "list" | "review" | "bridgeAccess" | "reviewAccess", string>;
export interface FeedbackService {
  origin: string;
  product: string;
  channel: string;
  build: number;
  gateway?: { fetch(request: Request): Promise<Response> };
  keys?: string;
  session(): Promise<string | null>;
  admit(): Promise<boolean>;
}

const headers = {
  "Cache-Control": "private, no-store, no-transform",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};
const json = (status: number, data: unknown = {}) => Response.json(data, { status, headers });
const receipt = /^rpt_[0-9a-f]{32}$/;
const cursor = /^[a-zA-Z0-9_-]{1,256}$/;
const encoder = new TextEncoder();
function record(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected object");
  return value as Row;
}
function keysFor(raw?: string): Keys | null {
  if (!raw) return null;
  try {
    const keys = record(JSON.parse(raw));
    const values = ["ingest", "list", "review", "bridgeAccess", "reviewAccess"].map((k) => keys[k]);
    if (
      new Set(values).size === 5 &&
      values.every((v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v))
    ) {
      return keys as Keys;
    }
  } catch {
    /* Incomplete configuration disables delivery. */
  }
  return null;
}
function matches(value: string | null, key: string) {
  const a = encoder.encode(value ?? ""),
    b = encoder.encode(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function bytes(source: Request | Response, max: number) {
  const reader = source.body?.getReader();
  if (!reader) return null;
  const pieces: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    length += part.value.byteLength;
    if (length > max) {
      await reader.cancel();
      return null;
    }
    pieces.push(part.value);
  }
  const data = new Uint8Array(length);
  let offset = 0;
  for (const piece of pieces) {
    data.set(piece, offset);
    offset += piece.length;
  }
  return data;
}

async function object(source: Request | Response, max: number) {
  const data = await bytes(source, max);
  if (!data) throw new Error("Missing or oversized body");
  return record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)));
}

type PrivateRead = (suffix: string) => Promise<Response>;
function category(value: unknown) {
  if (typeof value !== "string" || !/^[a-z0-9_]{1,40}$/.test(value)) throw new Error("Invalid category");
  return value;
}
function entry(value: unknown, config: FeedbackService) {
  const row = record(value);
  const { report_id, received_at, type, trigger } = row;
  if (
    row.tenant_id !== "sloopworks" ||
    row.product_id !== config.product ||
    row.environment_id !== config.channel ||
    typeof report_id !== "string" ||
    !receipt.test(report_id) ||
    typeof received_at !== "string" ||
    new Date(received_at).toISOString() !== received_at ||
    !((type === "bug" && trigger === "feedback_ui") || (type === "feedback" && trigger === "change_request"))
  ) {
    throw new Error("Invalid scope");
  }
  return {
    report_id,
    received_at,
    type,
    trigger,
    tenant_id: "sloopworks",
    product_id: config.product,
    environment_id: config.channel,
  };
}
async function list(url: URL, get: PrivateRead, config: FeedbackService) {
  const q = url.searchParams,
    limit = q.get("limit") ?? "",
    after = q.get("cursor");
  if (
    !/^[1-9][0-9]{0,2}$/.test(limit) ||
    Number(limit) > 500 ||
    (after !== null && !cursor.test(after)) ||
    [...q].length !== (after === null ? 1 : 2)
  )
    return json(400);
  const response = await get("?" + q.toString());
  if (response.status !== 200) return json(response.status === 400 ? 400 : 502);
  const page = await object(response, 1024 * 1024);
  if (
    !Array.isArray(page.entries) ||
    page.entries.length > Number(limit) ||
    !(page.next_cursor === null || (typeof page.next_cursor === "string" && cursor.test(page.next_cursor)))
  )
    return json(502);
  const entries = page.entries.map((item: unknown) => {
    const row = record(item);
    return { ...entry(row, config), area: category(row.area), symptom: category(row.symptom) };
  });
  return json(200, { entries, next_cursor: page.next_cursor });
}

async function review(request: Request, get: PrivateRead, config: FeedbackService) {
  if (request.headers.get("Content-Type") !== "application/json") return json(400);
  const query = await object(request, 256).catch(() => null);
  if (
    !query ||
    Object.keys(query).length !== 2 ||
    typeof query.reportId !== "string" ||
    !receipt.test(query.reportId) ||
    (query.part !== "context" && query.part !== "screenshot")
  )
    return json(400);
  const { reportId, part } = query;
  const response = await get("/" + reportId);
  if (response.status !== 200) return json(response.status === 404 ? 404 : 502);
  const detail = await object(response, 32768);
  const data = record(detail.entry);
  const { report_id, received_at: receivedAt, type, trigger } = entry(data, config);
  const age = Date.now() - Date.parse(receivedAt);
  if (report_id !== reportId || age < -60000 || age >= 7 * 86400000) return json(404);
  const { description, context } = record(detail.manifest_excerpt);
  const { appVersion, channel, area, symptom } = record(context);
  if (
    typeof description !== "string" ||
    !description.trim() ||
    description.length > 2000 ||
    typeof appVersion !== "string" ||
    !/^[1-9][0-9]{0,15}$/.test(appVersion) ||
    channel !== config.channel ||
    !Array.isArray(data.parts)
  )
    return json(502);
  const hasScreenshot = data.parts.some((p: unknown) => record(p).kind === "screenshot");
  if (part === "context")
    return json(200, {
      reportId,
      description,
      hasScreenshot,
      appVersion,
      channel,
      area: category(area),
      symptom: category(symptom),
      receivedAt,
      type,
      trigger,
    });
  if (!hasScreenshot) return json(404);
  const image = await get("/" + reportId + "/parts/screenshot");
  if (image.status !== 200) return json(image.status === 404 ? 404 : 502);
  const png = await bytes(image, 2097152);
  if (!png || png.length < 57 || new DataView(png.buffer).getUint32(0) !== 0x89504e47) return json(502);
  return new Response(png, { headers: { ...headers, "Content-Type": "image/png" } });
}

// Preserve the reviewed multipart bytes. The private gateway owns canonical
// bundle, category, image and replay validation. This adapter binds the web
// session, installed release and receipt before anything crosses that boundary.
async function submit(
  request: Request,
  config: FeedbackService,
  ingest: (body: Uint8Array<ArrayBuffer>, type: string) => Promise<Response>,
) {
  const contentType = request.headers.get("Content-Type") ?? "";
  const session = request.headers.get("X-Feedback-Session");
  const active = async () => !!session && !request.signal.aborted && session === (await config.session());
  if (
    request.headers.get("Origin") !== config.origin ||
    request.headers.get("X-Feedback-Action") !== "submit" ||
    !/^multipart\/form-data;\s*boundary=/i.test(contentType) ||
    contentType.length > 160 ||
    !(await active())
  )
    return json(403);
  if (!(await config.admit())) return json(429);
  const body = await bytes(request, 2200000);
  if (!body) return json(413);
  let id: string;
  try {
    const form = await new Response(body, { headers: { "Content-Type": contentType } }).formData();
    const file = form.get("manifest"),
      bundle = form.get("bundle");
    if (
      !file ||
      typeof file === "string" ||
      file.size > 16384 ||
      typeof bundle !== "string" ||
      bundle.length > 16384 ||
      form.getAll("manifest").length !== 1 ||
      form.getAll("bundle").length !== 1
    )
      return json(400);
    const manifest = record(JSON.parse(await file.text()));
    const context = record(manifest.context);
    if (
      typeof manifest.reportId !== "string" ||
      !receipt.test(manifest.reportId) ||
      manifest.reportId !== record(JSON.parse(bundle)).report_id ||
      context.appVersion !== String(config.build) ||
      context.channel !== config.channel
    )
      return json(400);
    id = manifest.reportId;
  } catch {
    return json(400);
  }
  if (!(await active())) return json(403);
  const response = await ingest(body, contentType);
  if (response.status !== 200 && response.status !== 201 && response.status !== 202) {
    return json([400, 409, 413, 429].includes(response.status) ? response.status : 502);
  }
  const ack = await object(response, 4096);
  if (ack.report_id !== id || (ack.status !== "duplicate" && ack.status !== "accepted")) return json(502);
  if (!(await active())) return json(403);
  return json(200, { status: ack.status, report_id: id });
}

// Workerd rejects redirect: "error" without an optional compatibility flag.
// Use manual for every service request. The status checks above reject all 3xx.
export async function handleWebFeedback(request: Request, config: FeedbackService): Promise<Response> {
  try {
    const url = new URL(request.url);
    const h = request.headers;
    if (url.protocol !== "https:" || url.origin !== config.origin || h.has("Content-Encoding"))
      return json(403);
    const keys = keysFor(config.keys),
      gateway = config.gateway;
    if (h.has("Authorization")) {
      if (url.pathname === "/feedback/report" || url.pathname === "/feedback/session") return json(403);
      if (!keys || !gateway || h.has("Origin") || h.has("Cookie")) return json(404);
      const bridge =
        url.pathname === "/feedback/swip/v1/bugreports" &&
        request.method === "GET" &&
        h.get("X-SWIP-Bridge-Version") === "2" &&
        matches(h.get("Authorization"), "Bearer " + keys.bridgeAccess);
      const reviewer =
        url.pathname === "/feedback/review" &&
        !url.search &&
        request.method === "POST" &&
        matches(h.get("Authorization"), "Bearer " + keys.reviewAccess);
      if (!bridge && !reviewer) return json(404);
      const get: PrivateRead = (suffix) =>
        gateway.fetch(
          new Request("https://swip.internal/v1/bugreports" + suffix, {
            redirect: "manual",
            headers: {
              Authorization: "Bearer " + (bridge ? keys.list : keys.review),
              ...(bridge ? { "X-SWIP-Bridge-Version": "2" } : {}),
            },
          }),
        );
      return await (bridge ? list(url, get, config) : review(request, get, config));
    }
    if (
      url.search ||
      (h.has("Origin") && h.get("Origin") !== config.origin) ||
      (h.has("Sec-Fetch-Site") && h.get("Sec-Fetch-Site") !== "same-origin")
    )
      return json(403);
    if (url.pathname === "/feedback/session" && request.method === "GET") {
      const session = keys && gateway && (await config.session());
      return json(200, session ? { enabled: true, session, build: config.build } : { enabled: false });
    }
    if (url.pathname !== "/feedback/report" || request.method !== "POST") return json(404);
    if (!keys || !gateway) return json(403);
    return await submit(request, config, (body, type) =>
      gateway.fetch(
        new Request("https://swip.internal/v1/bugreports", {
          method: "POST",
          redirect: "manual",
          signal: request.signal,
          body,
          headers: { "Content-Type": type, Authorization: "Bearer " + keys.ingest },
        }),
      ),
    );
  } catch {
    return json(502);
  }
}
