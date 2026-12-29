import { imagerySource } from "../sources/imagery.ts";

export type ImageryBudget = {
  remaining: number;
  requests: number;
  stopped?: Error;
  readonly cooldowns?: Map<string, number>;
};

// The terrain loader and the viewer can be separate bundles. Bind the map to
// the study's live budgets so both use it, without serializing supplier state.
export function shareImageryCooldowns(discovery?: ImageryBudget, zoom?: ImageryBudget) {
  const cooldowns = discovery?.cooldowns ?? zoom?.cooldowns ?? new Map<string, number>();
  for (const budget of [discovery, zoom]) {
    if (budget && !budget.cooldowns) Object.defineProperty(budget, "cooldowns", { value: cooldowns });
  }
}

// Group the routes of each reviewed recipient, including its other seasons
// and analysis windows. Never retain the request URL, pins or study geometry.
export function imagerySupplier(path: string) {
  if (path.startsWith("/api/global/sentinel/") || /^\/api\/remote\/earth(?:\?|$)/.test(path)) return "sentinel-2";
  if (/^\/api\/us\/imagery(?:\?|$)/.test(path)) {
    const ids = new URLSearchParams(path.split("?")[1]).get("sourceIds");
    return imagerySource(Number(ids?.split(",")[0]) > 2 ** 31 ? "fpac-naip" : "usgs-naip")?.recipient;
  }
  const match = /^\/api\/imagery\/([a-z0-9-]+)\/(?:catalog|image)(?:\?|$)/.exec(path);
  return match ? imagerySource(match[1])?.recipient : undefined;
}
