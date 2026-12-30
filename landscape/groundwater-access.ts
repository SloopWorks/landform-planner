import type { GroundState } from "./groundwater.ts";
import { siteAccess, siteRetryGate } from "./site-request.ts";

// An outline change replaces GroundState. Bind the new state to the survey's
// decisions without copying them into the saved groundwater observations.
const studies = new WeakMap<GroundState, ReturnType<typeof bindGroundAccess>>();

export function groundAccess(g: GroundState) {
  return studies.get(g) ?? bindGroundAccess(g);
}

export function bindGroundAccess(g: GroundState, direct = siteAccess()) {
  const access = { wells: siteRetryGate(direct.wells), aquifers: siteRetryGate(direct.aquifers) };
  studies.set(g, access);
  return access;
}
