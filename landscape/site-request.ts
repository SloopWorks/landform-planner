import { providerError, ProviderError, providerHeaders, refusalPriority, retryAfter, type ServiceAccess } from "../shared/evidence/transport.ts";

// Retry is shared by several layers. A refusal stops the affected provider
// until the study changes. Accept finite retry hints across bundle boundaries.
export function siteRetryAt(error: unknown): number | undefined {
  if (refusalPriority(error)) return Infinity;
  const value = (error as { retryAt?: unknown } | null)?.retryAt;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export type SiteAccess = ServiceAccess;

// Only these decisions outlive a change of outline. USDA Soil Data Access
// already shares its survey decision with Atlas through StudyServices.
export function siteAccess() {
  const supplier = (): SiteAccess => ({});
  return {
    worldCover: supplier(),
    canopy: supplier(),
    openFreeMap: supplier(),
    fema: supplier(),
    glofas: supplier(),
    hiHydro: supplier(),
    soilGrids: supplier(),
    macrostrat: supplier(),
    wells: supplier(),
    aquifers: supplier(),
  };
}

// A retry can replace a request signal. Provider stops still belong to
// this study, across dashboard retries and concurrent parts of a layer.
export function siteRetryGate(access: SiteAccess = {}) {
  function ready(deferred?: (until: number) => void) {
    const deadline = access.refusal ? Infinity : (access.retryAt ?? 0);
    if (Date.now() >= deadline) return true;
    deferred?.(deadline);
    return false;
  }
  function pause(error: unknown) {
    const next = siteRetryAt(error);
    if (next == null) return false;
    if (next === Infinity && error instanceof Error && refusalPriority(error) > refusalPriority(access.refusal))
      access.refusal = error;
    access.retryAt = Math.max(access.retryAt ?? 0, next);
    return true;
  }
  async function request(path: string, signal: AbortSignal, fetcher?: typeof fetch) {
    signal.throwIfAborted();
    if (!ready())
      throw access.refusal ?? new ProviderError("throttled", "Requests are temporarily limited.", access.retryAt);
    const response = await siteRequest(path, signal, fetcher);
    if (!response.ok) {
      const error = providerError(response);
      pause(error);
      void response.body?.cancel().catch(() => {});
      throw error;
    }
    // A partial result can carry a pause for the next part of the same layer.
    const retryAt = retryAfter(response.headers.get("Retry-After"));
    if (retryAt) pause({ retryAt });
    return response;
  }
  return { access, ready, pause, request };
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
