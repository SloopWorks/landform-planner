import { z } from "zod";

// Public product and transport identity only. The Worker owns permitted hosts,
// credential handling and authorization. A research row never registers a route.
export const annualYears = { first: 1985, last: 2025 } as const;
const key = z.string().regex(/^[a-z][a-z0-9-]{0,59}$/);
const destination = z.enum(["offline", "export", "summary"]);
const descriptor = z.strictObject({
  id: key,
  product: key,
  route: key,
  family: z.enum(["crops", "vectors", "climate"]),
  enabled: z.boolean(),
  region: z
    .tuple([z.number(), z.number(), z.number(), z.number()])
    .refine(([w, s, e, n]) => w >= -180 && s >= -90 && e <= 180 && n <= 90 && w < e && s < n),
  support: z.enum(["cell", "grid", "region"]),
  notice: z.string().trim().min(1).max(200),
  destinations: z.array(destination).max(3),
  policy: z.string().min(1).max(160),
  version: z.literal(1),
});
export type Definition = z.infer<typeof descriptor>;
export type Destination = z.infer<typeof destination>;
export function defineSources(inputs: readonly Definition[]) {
  const byId = new Map<string, Definition>();
  const routes = new Set<string>();
  for (const input of inputs) {
    const value = descriptor.parse(input);
    if (byId.has(value.id) || routes.has(value.route)) throw Error("Duplicate provider registration.");
    routes.add(value.route);
    Object.freeze(value.destinations);
    Object.freeze(value.region);
    byId.set(value.id, Object.freeze(value));
  }
  const lookup = (id: string) => byId.get(id);
  return {
    lookup,
    choose(id: string, point?: readonly [number, number]) {
      const source = lookup(id);
      if (!source?.enabled) return;
      const [w, s, e, n] = source.region;
      if (point && !(w <= point[0] && point[0] <= e && s <= point[1] && point[1] <= n)) return;
      return source;
    },
  };
}
export const atlasSources = defineSources([
  {
    id: "nlcd",
    product: "usgs-annual-nlcd",
    route: "esri-nlcd",
    family: "crops",
    enabled: true,
    region: [-126, 23, -65, 51],
    support: "grid",
    notice: "USGS Annual NLCD via Esri Living Atlas",
    destinations: [],
    policy: "Live map only. The image service has separate reuse terms.",
    version: 1,
  },
  {
    id: "gridmet",
    product: "gridmet",
    route: "thredds-precipitation",
    family: "climate",
    enabled: true,
    region: [-125, 24, -66, 50],
    support: "cell",
    notice: "gridMET · Abatzoglou, University of Idaho",
    destinations: ["offline", "export", "summary"],
    policy: "Include credit and the cell period with monthly summaries.",
    version: 1,
  },
  {
    id: "hydrobasins",
    product: "hydrobasins",
    route: "usgs-hydrobasins",
    family: "vectors",
    enabled: true,
    region: [-180, -90, 180, 90],
    support: "region",
    notice: "HydroSHEDS · Lehner & Grill (2013) via USGS",
    destinations: [],
    policy: "Live regional context only. Excluded from downloads and shared projects.",
    version: 1,
  },
  {
    id: "wbd",
    product: "wbd",
    route: "usgs-wbd",
    family: "vectors",
    enabled: true,
    region: [-180, -90, 180, 90],
    support: "region",
    notice: "USGS Watershed Boundary Dataset",
    destinations: [],
    policy: "US supplement only. Service copy excluded from downloads.",
    version: 1,
  },
]);
export const sourceFor = atlasSources.lookup;

// Legacy imports and bundled examples retain their existing, separate paths.
// These decisions apply to the named live delivery, never to an arbitrary file.
export function permissions(id: string, origin: "sample" | "local" | "live" | undefined, dest: Destination) {
  const source = atlasSources.choose(id);
  if (!source) return false;
  if (origin === "sample") return dest !== "summary";
  if (origin !== "live") return false;
  return source.destinations.includes(dest);
}

// Tombstones prevent removal from silently re-enabling an old transport or
// the more permissive legacy export rules. Keep retired IDs reserved.
const retiredOrMigrated = new Set(["gridmet", "nlcd", "hydrobasins", "wbd"]);
export function managedSource(id: string) {
  return retiredOrMigrated.has(id) || !!sourceFor(id);
}
