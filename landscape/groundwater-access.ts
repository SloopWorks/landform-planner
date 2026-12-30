import type { GroundState } from "./groundwater.ts";
import { siteRetryGate } from "./site-request.ts";

// Refresh and session suspension replace the signal, but only a new study
// replaces GroundState. Keep service decisions out of saved studies.
const services = () => ({ wells: siteRetryGate(), aquifers: siteRetryGate() });
const studies = new WeakMap<GroundState, ReturnType<typeof services>>();

export function groundAccess(g: GroundState) {
  const existing = studies.get(g);
  if (existing) return existing;
  const access = services();
  studies.set(g, access);
  return access;
}
