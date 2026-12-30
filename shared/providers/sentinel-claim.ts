import { sentinelFill } from "./sentinel-contract.ts";
import { sentinelInstant, sentinelPair, sentinelRoute } from "./sentinel-scene.ts";

type Fields = Record<string, unknown>;
const record = (value: unknown): value is Fields =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function epsgNumber(value: unknown) {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  return typeof value === "string" && /^(?:EPSG:)?\d{5}$/i.test(value) ? Number(value.slice(-5)) : NaN;
}

export function sameProjectedBounds(a: unknown, b: unknown) {
  const box = (v: unknown): v is number[] => Array.isArray(v) && v.length === 4 && v.every(Number.isFinite);
  return box(a) && box(b) && a.every((v, i) => Math.abs(v - b[i]) <= .001);
}

// A declared acquisition interval must contain the instant, including
// its submillisecond digits. The whole span must be on this UTC day.
function supportsInstant({ start_datetime, end_datetime }: Fields, instant: string, day: string) {
  if (start_datetime === undefined && end_datetime === undefined) return true;
  const start = sentinelInstant(start_datetime), end = sentinelInstant(end_datetime);
  return !!(start && end && start.slice(0, 10) === day && end.slice(0, 10) === day &&
    start <= instant && instant <= end);
}

type GridClaim = { bounds: unknown; shape: unknown; transform: unknown };

export function validSentinelGrid({ bounds, shape, transform }: GridClaim) {
  return (bounds === undefined || (Array.isArray(bounds) && bounds.length === 4 &&
      bounds.every(Number.isFinite) && bounds[0] < bounds[2] && bounds[1] < bounds[3])) &&
    (shape === undefined || (Array.isArray(shape) && shape.length === 2 &&
      shape.every(n => Number.isSafeInteger(n) && n > 0))) &&
    (transform === undefined || (Array.isArray(transform) &&
      (transform.length === 6 || (transform.length === 9 && transform[6] === 0 &&
        transform[7] === 0 && transform[8] === 1)) && transform.every(Number.isFinite)));
}

// Establish identity independently of the metadata that may contradict it.
// Neither an invalid path nor an unrelated collection can withdraw a scene.
export function sentinelClaim(feature: unknown, reviewed: boolean) {
  if (!record(feature) || ((reviewed || feature.collection !== undefined) &&
      feature.collection !== "sentinel-2-l2a")) return;
  const assets = feature.assets;
  if (!record(feature.properties) || !record(assets) || !record(assets.visual) || !record(assets.scl)) return;
  const fields = feature.properties;
  const instant = sentinelInstant(fields.datetime);
  const rgb = sentinelRoute(assets.visual.href), mask = sentinelRoute(assets.scl.href);
  const pair = sentinelPair(rgb, mask);
  if (!instant || !rgb || !mask || !pair || pair.id !== feature.id) return;
  const { id, date, epsg } = pair;
  const scene: {
    rgb:string; mask:string; date:string; epsg:number; instant:string; maskNoData?:number; rgbNoData?:number;
  } = { rgb, mask, date, epsg, instant };
  const platform = "sentinel-2" + id[2].toLowerCase();
  const differentPlatform = (value: unknown) => value !== undefined &&
    (typeof value !== "string" || value.toLowerCase() !== platform);
  // STAC permits null when an alternate CRS representation is unavailable.
  const differentGrid = (value: Fields) => !validSentinelGrid({
    bounds: value["proj:bbox"], shape: value["proj:shape"], transform: value["proj:transform"],
  }) || value["proj:epoch"] !== undefined ||
    value["proj:wkt2"] != null || value["proj:projjson"] != null ||
    ["proj:epsg", "proj:code"].some(k => value[k] !== undefined && epsgNumber(value[k]) !== epsg);
  let conflict = instant.slice(0, 10) !== date || !supportsInstant(fields, instant, date) ||
    differentPlatform(fields.platform) || differentGrid(fields);
  const grid = (asset: Fields, key: "scl" | "visual"): GridClaim => {
    if (!supportsInstant(asset, instant, date) ||
        (asset.datetime !== undefined && sentinelInstant(asset.datetime) !== instant) ||
        (asset.gsd !== undefined && asset.gsd !== (key === "scl" ? 20 : 10)) ||
        differentPlatform(asset.platform) || differentGrid(asset)) conflict = true;
    const fill = sentinelFill(fields, asset, key === "scl" ? 1 : 3);
    if (fill === null) conflict = true;
    else if (fill !== undefined) scene[key === "scl" ? "maskNoData" : "rgbNoData"] = fill;
    const itemBounds = fields["proj:bbox"], assetBounds = asset["proj:bbox"];
    if (itemBounds !== undefined && assetBounds !== undefined && !sameProjectedBounds(itemBounds, assetBounds))
      conflict = true;
    return {
      bounds: assetBounds ?? itemBounds,
      shape: asset["proj:shape"] ?? fields["proj:shape"],
      transform: asset["proj:transform"] ?? fields["proj:transform"],
    };
  };
  const grids = { visual:grid(assets.visual, "visual"), scl:grid(assets.scl, "scl") };
  if (!conflict && fields["proj:epsg"] === undefined && fields["proj:code"] === undefined) return;
  const cloud = fields["eo:cloud_cover"];
  return { id, scene, grids, conflict,
    cloud: typeof cloud === "number" && cloud >= 0 && cloud <= 100 ? cloud : 101 };
}

export type Claim = NonNullable<ReturnType<typeof sentinelClaim>>;

// Two conflicting registrations can never win by array order or cloud rank.
export function sameClaim(a: Claim, b: Claim) {
  function vector(x: unknown, y: unknown): boolean {
    if (x === y) return true;
    if (!Array.isArray(x) || !Array.isArray(y)) return false;
    if (x.length === 9 && y.length === 6) return vector(y, x);
    if (x.length !== y.length && !(x.length === 6 && y.length === 9 &&
        y[6] === 0 && y[7] === 0 && y[8] === 1)) return false;
    return x.every((n, i) => Number.isFinite(n) && n === y[i]);
  }
  return a.scene.instant === b.scene.instant && a.scene.mask === b.scene.mask && a.scene.rgb === b.scene.rgb &&
    a.scene.maskNoData === b.scene.maskNoData && a.scene.rgbNoData === b.scene.rgbNoData &&
    (["visual", "scl"] as const).every(key => {
      const x = a.grids[key], y = b.grids[key];
      return vector(x.shape, y.shape) && vector(x.transform, y.transform) && vector(x.bounds, y.bounds);
    });
}
