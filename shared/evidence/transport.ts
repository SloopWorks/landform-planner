import { atlasRouteId } from "../sources/atlas.ts";

// The hosted planner reloads on account change. A late tab keeps the
// profile it started with, even if another tab has replaced its cookie.
// The optional header can only narrow an already authenticated request.
let pageProfile = "";
export function bindProviderProfile(id: string) {
  if (!pageProfile && id) pageProfile = id;
}
export function providerHeaders(path: string, headers?: HeadersInit) {
  if (!pageProfile || !path.startsWith("/api/")) return headers;
  const bound = new Headers(headers);
  bound.set("X-Landform-Profile", pageProfile);
  return bound;
}

// A scope is one authorized study generation. Keep precise URLs in flight only.
export type Reason = "throttled" | "denied" | "oversize" | "invalid" | "unavailable" | "retired";
export class ProviderError extends Error {
  reason: Reason;
  retryAt?: number;
  readonly sessionExpired: boolean;
  constructor(reason: Reason, message: string, retryAt?: number, sessionExpired = false) {
    super(message);
    this.reason = reason;
    this.retryAt = retryAt;
    this.sessionExpired = sessionExpired;
  }
}

// A session expiry applies across services, even when a sibling request
// for one of them has just failed. Recognize errors from both bundles.
export function refusalPriority(error: unknown) {
  const e = error as { status?: number; reason?: string; sessionExpired?: boolean } | null;
  if (e?.sessionExpired || e?.status === 401) return 3;
  if (e?.reason === "denied" || e?.status === 403) return 2;
  return e?.reason === "retired" || e?.status === 410 ? 1 : 0;
}

export function retryAfter(value: string | null, now = Date.now()) {
  if (!value) return;
  const raw = value.trim();
  const time = /^\d+$/.test(raw)
    ? now + Number(raw) * 1000
    : /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT$/.test(raw)
      ? Date.parse(raw)
      : NaN;
  if (Number.isSafeInteger(time) && time <= 8640000000000000) return Math.max(now, time);
  return undefined;
}
export function providerError(response: Response) {
  const retry = retryAfter(response.headers.get("Retry-After"));
  switch (response.status) {
    case 401:
      return new ProviderError("denied", "Live access changed. Sign in again.", undefined, true);
    case 403:
      return new ProviderError("denied", "This provider declined access. Requests to it have stopped for this study.");
    case 429:
      return new ProviderError(
        "throttled",
        "Requests are temporarily limited. Try again later.",
        Math.max(Date.now() + 1000, retry ?? Date.now() + 60000),
      );
    case 413:
      return new ProviderError("oversize", "Choose a smaller study for this source.");
    case 400:
    case 422:
      return new ProviderError("invalid", "Check the study extent and selected period.");
    case 410:
      return new ProviderError("retired", "This source is no longer available.");
    default:
      return new ProviderError("unavailable", "The data service is unavailable. Try again later.", retry);
  }
}

// A supplier can serve several independent controls in one study. Share
// access decisions only, never registrations, pixels, locations or grants.
export interface ServiceAccess {
  refusal?: Error;
  retryAt?: number;
}
export interface StudyServices {
  sda: ServiceAccess;
  terrascope: ServiceAccess;
  elevation: ServiceAccess;
}

export function stopService(access: ServiceAccess, error: ProviderError) {
  if (refusalPriority(error) > refusalPriority(access.refusal)) access.refusal = error;
  if (error.retryAt != null) access.retryAt = Math.max(access.retryAt ?? 0, error.retryAt);
}

const occurrenceService = "life/gbif";
function atlasService(family: string, endpoint: string) {
  // These are separate registrations, all sent to one occurrence search.
  if (family === "life" && (endpoint === "inat" || endpoint === "bees")) return occurrenceService;
  return family + "/" + atlasRouteId(family, endpoint);
}

const responseBytes = 2 * 1024 * 1024;
const studyBytesPerMinute = 32 * 1024 * 1024;
const basinService = "vectors/hydrobasins";
interface Work {
  path: string;
  service: string;
  controller: AbortController;
  init: RequestInit;
  visible: boolean;
  waiting: Set<{ accept: (response: Response) => void; fail: (reason: unknown) => void }>;
}
class Queue {
  active = new Map<string, number>();
  pending = new Map<string, Work>();
  private services = new Map<string, ServiceAccess>();
  constructor(shared?: StudyServices) {
    if (shared) {
      this.services.set("life/edit", shared.sda);
      this.services.set("crops/worldcereal", shared.terrascope);
    }
  }
  access(service: string) {
    let current = this.services.get(service);
    if (!current) {
      current = {};
      this.services.set(service, current);
    }
    return current;
  }
  private expired?: ProviderError;
  keyUntil = 0;
  operations = 0;
  bytes = 0;

  schedule() {
    const now = Date.now();
    for (const job of [...this.pending.values()].sort((a, b) => Number(b.visible) - Number(a.visible))) {
      const { service, path } = job;
      if (this.running.has(job)) continue;
      const access = this.access(service);
      const after = access.retryAt ?? 0;
      const refusal = this.expired ?? access.refusal;
      if (refusal) {
        this.finish(job, undefined, refusal);
        continue;
      }
      if (after > now) {
        this.finish(
          job,
          undefined,
          new ProviderError("throttled", "Requests are temporarily limited. Try again later.", after),
        );
        continue;
      }
      if (this.pending.get(path) !== job || !job.waiting.size || job.controller.signal.aborted) continue;
      const count = this.active.get(service) ?? 0;
      if (count >= 2 || this.running.size >= 4) continue;
      if (now >= this.keyUntil) {
        this.keyUntil = now + 60000;
        this.operations = 0;
        this.bytes = 0;
      }
      if (++this.operations > 80 || this.bytes >= studyBytesPerMinute) {
        this.finish(
          job,
          undefined,
          new ProviderError("throttled", "Study request limit reached. Retry later.", this.keyUntil),
        );
        continue;
      }
      this.active.set(service, count + 1);
      this.running.add(job);
      void this.run(job)
        .then(
          (result) => this.finish(job, result),
          (error) => this.finish(job, undefined, error),
        )
        .finally(() => {
          this.running.delete(job);
          this.active.set(service, (this.active.get(service) ?? 1) - 1);
          this.schedule();
        });
    }
  }
  running = new Set<Work>();

  finish(job: Work, result?: Response, error?: unknown) {
    if (this.pending.get(job.path) === job) this.pending.delete(job.path);
    for (const subscriber of job.waiting) {
      if (result) subscriber.accept(job.waiting.size === 1 ? result : result.clone());
      else subscriber.fail(error);
    }
    job.waiting.clear();
  }

  async run(job: Work) {
    const { controller, path, service } = job;
    const response = await fetch(path, {
      ...job.init,
      headers: providerHeaders(path),
      signal: controller.signal,
      redirect: "error",
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
      cache: "no-store",
    });
    controller.signal.throwIfAborted();
    // The v1 basin can remain usable even after WBD refused the study.
    // Stop both ways to reach WBD as soon as headers arrive.
    const wbd = service === basinService && response.ok && response.headers.get("X-WBD-Status");
    const failure = wbd === "403" || wbd === "410"
      ? providerError(new Response(null, { status: Number(wbd) }))
      : response.ok ? undefined : providerError(response);
    const access = this.access(service);
    if (failure) stopService(access, failure);
    if (failure && (failure.reason === "denied" || failure.reason === "retired")) {
      if (failure.sessionExpired) this.expired = failure;
      if (!response.ok) void response.body?.cancel().catch(() => {});
      // Block starts immediately. Let already resolved headers update the
      // refusal before aborting siblings. Never await an outstanding fetch.
      await Promise.resolve();
      controller.signal.throwIfAborted();
      const reason = this.expired ?? access.refusal ?? failure;
      for (const other of this.pending.values()) {
        if (other === job || (!this.expired && other.service !== service)) continue;
        this.finish(other, undefined, reason);
        other.controller.abort(reason);
      }
      if (reason !== failure) throw reason;
      if (!response.ok) return new Response(null, { status: response.status, headers: response.headers });
    }
    // GBIF calendars and basins can retain a usable primary result.
    // Apply an optional row's cooldown before the caller can cancel its body.
    if (!failure && (service === basinService || service === occurrenceService)) {
      // Successful partial replies with zero seconds use the same minimum pause as a 429.
      const after = retryAfter(response.headers.get("Retry-After"));
      if (after != null) access.retryAt = Math.max(Date.now() + 1000, after, access.retryAt ?? 0);
    }
    if (!failure && access.refusal) {
      void response.body?.cancel().catch(() => {});
      throw access.refusal;
    }
    if (response.status === 304) throw new ProviderError("invalid", "No retained copy for this response.");
    const reader = response.body?.getReader();
    if (!reader) return response;
    const body: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        this.bytes += value.length;
        if (size > responseBytes || this.bytes > studyBytesPerMinute)
          throw providerError(new Response(null, { status: 413 }));
        body.push(value.slice());
      }
    } catch (error) {
      void reader.cancel().catch(() => {});
      throw error;
    }
    if (!failure && access.refusal) throw access.refusal;
    return new Response(new Blob(body), { status: response.status, headers: response.headers });
  }
}
const scopes = new WeakMap<AbortSignal, Queue>();
function queue(signal: AbortSignal, shared?: StudyServices) {
  const scope = scopes.get(signal) ?? new Queue(shared);
  scopes.set(signal, scope);
  return scope;
}
// WBD can refuse or rate limit inside a successful primary response. Both
// the combined query and the focused retry would contact that same service.
export function watershedRefusal(signal: AbortSignal) {
  const error = scopes.get(signal)?.access(basinService).refusal;
  return error instanceof ProviderError ? error : undefined;
}
export function watershedCooldown(signal: AbortSignal, until: number) {
  const access = queue(signal).access(basinService);
  access.retryAt = Math.max(until, access.retryAt ?? 0);
}
export function requestScope(parent: AbortSignal, shared?: StudyServices) {
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  scopes.set(signal, queue(parent, shared));
  return { signal, abort: () => controller.abort() };
}

// Only idempotent bounded Atlas GETs. A subscriber's deadline includes queueing.
// A limit applies to the service, including work already waiting for a slot.
export async function controlledFetch(
  path: string,
  init: RequestInit & { signal: AbortSignal },
  timeout = 24000,
  options: { priority?: "visible" | "background" } = {},
): Promise<Response> {
  const match = /^\/api\/atlas\/(crops|vectors|climate|life)\/([a-z0-9-]+)(?:[/?]|$)/.exec(path);
  if (
    !match ||
    path.length > 4096 ||
    path.includes("..") ||
    path.includes("\\") ||
    (init.method && init.method !== "GET") ||
    init.headers ||
    init.body
  )
    throw new Error("Invalid Atlas request.");
  const signal = AbortSignal.any([init.signal, AbortSignal.timeout(timeout)]);
  signal.throwIfAborted();
  const scope = queue(init.signal);
  const visible = options.priority !== "background";
  const job: Work = scope.pending.get(path) ?? {
    path,
    service: atlasService(match[1], match[2]),
    controller: new AbortController(),
    init,
    visible,
    waiting: new Set(),
  };
  job.visible ||= visible;
  scope.pending.set(path, job);
  return new Promise<Response>((resolve, reject) => {
    const subscriber = {
      accept: (response: Response) => {
        signal.removeEventListener("abort", stop);
        resolve(response);
      },
      fail: (error: unknown) => {
        signal.removeEventListener("abort", stop);
        reject(error);
      },
    };
    function stop() {
      job.waiting.delete(subscriber);
      if (!job.waiting.size) {
        if (scope.pending.get(path) === job) scope.pending.delete(path);
        job.controller.abort();
      }
      reject(signal.reason);
    }
    signal.addEventListener("abort", stop, { once: true });
    job.waiting.add(subscriber);
    scope.schedule();
  });
}

// A single bounded retry is appropriate for the one-cell weather read.
// Never multiply historical fan-out, retry a denied request or ignore an
// upstream Retry-After. Each start passes through the same study queue.
export async function readCell(path: string, signal: AbortSignal) {
  const end = Date.now() + 24000;
  let response: Response;
  try {
    response = await controlledFetch(path, { signal });
    if (![502, 503, 504].includes(response.status) || response.headers.has("Retry-After")) return response;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  signal.throwIfAborted();
  const pause = 200 + Math.floor(Math.random() * 200);
  const expired = () => new DOMException("Weather request timed out.", "TimeoutError");
  if (Date.now() + pause >= end) throw expired();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, pause);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
  const remaining = end - Date.now();
  if (remaining <= 0) throw expired();
  return controlledFetch(path, { signal }, remaining);
}
