import { providerHeaders, refusalPriority } from "../shared/evidence/transport.ts";

// Retry is shared by several layers. A refusal stops the affected provider
// until the study changes. Accept finite retry hints across bundle boundaries.
export function siteRetryAt(error: unknown): number | undefined {
  if (refusalPriority(error)) return Infinity;
  const value = (error as { retryAt?: unknown } | null)?.retryAt;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

// A retry, a new study and a groundwater refresh each have their own
// cancellation signal. Only an active read may end the planner session.
const expiry = new WeakMap<AbortSignal, () => void>();
export function watchSiteSession(signal: AbortSignal, denied: () => void) {
  expiry.set(signal, denied);
}

export function siteDeadline(parent: AbortSignal, milliseconds: number) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(milliseconds)]);
  const denied = expiry.get(parent);
  if (denied) expiry.set(signal, denied);
  return signal;
}

export function expireSiteSession(signal: AbortSignal) {
  if (!signal.aborted) expiry.get(signal)?.();
}

export async function siteRequest(path: string, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  signal.throwIfAborted();
  const response = await fetcher(path, {
    signal,
    headers: providerHeaders(path),
    redirect: "error",
    credentials: "same-origin",
    referrerPolicy: "no-referrer",
    cache: "no-store",
  });
  if (response.status === 401) expireSiteSession(signal);
  if (signal.aborted) {
    void response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
  }
  return response;
}
