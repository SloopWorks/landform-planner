import type { D1Database, DurableObjectNamespace, R2Bucket, SendEmail } from "@cloudflare/workers-types";
import type { Profile } from "../../shared/project.ts";
import type { ZodType } from "zod";

type Limiter = {
  limit(params: { key: string }): Promise<{ success: boolean }>;
};
export interface Bindings {
  DB: D1Database;
  LIVE?: DurableObjectNamespace;
  MEDIA?: R2Bucket;
  IDENTITY_RATE?: Limiter;
  WRITE_RATE?: Limiter;
  SWIP_FEEDBACK?: { fetch(request: Request): Promise<Response> };
  SWIP_FEEDBACK_KEYS?: string;
  FEEDBACK_RATE?: Limiter;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  APPLE_CLIENT_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  LANDFORM_INVITES?: string;
  LOCAL_TERRAIN?: string;
  EMAIL_SECRET?: string;
  EMAIL_FROM?: string;
  EMAIL?: SendEmail;
}
export interface Session extends Profile {
  digest: string;
  kind: "web" | "quest";
}
export const base64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
export async function digest(value: string) {
  return base64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}
export class Problem extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export function check(
  test: unknown,
  status = 400,
  message = "Check the submitted information.",
): asserts test {
  if (!test) throw new Problem(status, message);
}
export const headers = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cross-origin-resource-policy": "same-origin",
};
export function reply(data: unknown, status = 200, ...cookies: string[]) {
  const h = new Headers(headers);
  for (const cookie of cookies) h.append("Set-Cookie", cookie);
  return Response.json(data, { headers: h, status });
}
export function redirect(to: string, ...cookies: string[]) {
  const h = new Headers({ ...headers, location: to });
  for (const c of cookies) h.append("Set-Cookie", c);
  return new Response(null, { status: 303, headers: h });
}
export async function throttle(limiter: Limiter | undefined, key: string) {
  if (limiter) check((await limiter.limit({ key })).success, 429, "Please wait a minute and try again.");
}
export function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  check(result.success, 400, "Check the data and its size. Reload if your planner is out of date.");
  return result.data;
}
export async function readText(
  req: Request | Response,
  max: number,
  big = "Message too large.",
): Promise<string> {
  check(Number(req.headers.get("content-length") || 0) <= max, 413, big);
  const reader = req.body?.getReader();
  if (!reader) return "";
  let size = 0,
    body = "";
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new Problem(413, big);
    }
    body += decoder.decode(value, { stream: true });
  }
  return body + decoder.decode();
}
export async function read(req: Request, max = 65536): Promise<unknown> {
  const body = await readText(req, max, "The study is too large. Try a smaller boundary.");
  if (!req.body) return {};
  try {
    return JSON.parse(body);
  } catch {
    throw new Problem(400, "Expected JSON.");
  }
}
export const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const colorPattern = /^#[0-9a-f]{6}$/i;
export const handlePattern = /^[a-z0-9-]{1,39}$/i;
