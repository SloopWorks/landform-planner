import { half, type GaussianView } from "../shared/gaussian.ts";
import { coverNames, groundValue, inRing, type Site } from "./model.ts";
import type { Cover, Grid } from "./types.ts";
import { mPerFt, type Sample } from "./ar-math.ts";
import type { LocalView } from "./study-table.ts";
import { verifiedCenter } from "./study-table.ts";
import { toSurvey, insidePlacement, verifyPlacement, type Placement } from "./gaussian-placement.ts";
import { propertyFrame } from "./property-frame.ts";

// Columns belong to exactly one immutable order of samples. Keep the model
// out of the attribute buffer so a new property doesn't change GPU layouts.
export type SampleDomain = Readonly<{
  kind: "gaussian" | "point" | "ground";
  revision: string;
  count: number;
}>;
const columnUnits = {
  elevation: "m",
  heightDifference: "m",
  canopyHeight: "m",
  slope: "%",
  landCover: "code",
  opacity: "fraction",
} as const;
type ColumnQuantity = keyof typeof columnUnits;
export interface PropertyColumn {
  domain: SampleDomain;
  name: string;
  unit: (typeof columnUnits)[ColumnQuantity];
  quantity: ColumnQuantity;
  datum?: string;
  parents?: readonly string[];
  source: string;
  evidence: "observed" | "mapped" | "derived" | "appearance" | "proposed";
  values: Float32Array; // NaN is unknown. Zero is a valid sample.
}

const maxSamples = 1_300_000;
export function sampleColumn(
  domain: SampleDomain,
  field: Omit<PropertyColumn, "domain" | "values">,
  read: (i: number) => number | null | undefined,
): PropertyColumn {
  if (
    !domain.revision ||
    !Number.isInteger(domain.count) ||
    domain.count <= 0 ||
    domain.count > maxSamples ||
    !field.name ||
    !field.source ||
    !Object.hasOwn(columnUnits, field.quantity) ||
    columnUnits[field.quantity] !== field.unit
  )
    throw Error("Invalid property or sample budget.");
  const values = new Float32Array(domain.count);
  for (let i = 0; i < values.length; i++) {
    const value = read(i);
    values[i] = value != null && Number.isFinite(Math.fround(value)) ? value : NaN;
  }
  return { ...field, domain: { ...domain }, values };
}

// Compute from compatible source columns only. A result derived from a
// display property is still a display property, even if it has physical units.
export function combineColumns(
  left: PropertyColumn,
  right: PropertyColumn,
  name: string,
  operation: "elevationDifference" | "opacityProduct",
) {
  const d = left.domain;
  if (
    d.revision !== right.domain.revision ||
    d.kind !== right.domain.kind ||
    d.count !== right.domain.count ||
    left.values.length !== d.count ||
    right.values.length !== d.count
  )
    throw Error("Sample revisions or layouts differ.");
  const elevation = operation === "elevationDifference";
  if (
    elevation
      ? left.quantity !== "elevation" ||
        right.quantity !== "elevation" ||
        left.unit !== "m" ||
        right.unit !== "m" ||
        !left.datum?.trim() ||
        left.datum !== right.datum
      : operation !== "opacityProduct" ||
        left.quantity !== "opacity" ||
        right.quantity !== "opacity" ||
        left.unit !== "fraction" ||
        right.unit !== "fraction"
  )
    throw Error("The measurement types or references are incompatible.");
  const evidence = [left.evidence, right.evidence];
  return sampleColumn(
    d,
    {
      name,
      unit: elevation ? "m" : "fraction",
      quantity: elevation ? "heightDifference" : "opacity",
      parents: [left.source, right.source],
      source: [left.source, right.source].join(" + "),
      evidence: evidence.includes("appearance")
        ? "appearance"
        : evidence.includes("proposed")
          ? "proposed"
          : "derived",
    },
    (i) => {
      const a = left.values[i],
        b = right.values[i];
      return Number.isFinite(a) && Number.isFinite(b) ? (elevation ? a - b : a * b) : null;
    },
  );
}

export function differenceOfElevations(
  left: PropertyColumn,
  right: PropertyColumn,
  name = "Elevation change",
) {
  return combineColumns(left, right, name, "elevationDifference");
}

export function statistics(column: PropertyColumn) {
  let valid = 0,
    sum = 0,
    low = Infinity,
    high = -Infinity;
  for (const x of column.values) {
    if (!Number.isFinite(x)) continue;
    low = Math.min(low, x);
    high = Math.max(high, x);
    sum += x;
    valid++;
  }
  return {
    valid,
    missing: column.values.length - valid,
    mean: valid ? sum / valid : null,
    min: valid ? low : null,
    max: valid ? high : null,
  };
}

// Ephemeral identity is scoped to the decoded object. Durable external maps
// must additionally match the model digest, encoding and sample count.
const ids = new WeakMap<object, string>();
let serial = 0;
function domain(model: { count: number }, kind: SampleDomain["kind"]): SampleDomain {
  if (!ids.has(model)) ids.set(model, "local-" + ++serial);
  return { kind, count: model.count, revision: ids.get(model)! };
}

export function opacityColumn(model: GaussianView) {
  const data = new DataView(model.gaussian.buffer, model.gaussian.byteOffset, model.gaussian.byteLength);
  return sampleColumn(
    domain(model, "gaussian"),
    {
      name: "Opacity",
      quantity: "opacity",
      unit: "fraction",
      source: "Gaussian fit",
      evidence: "appearance",
    },
    (i) => 1 / (1 + Math.exp(-half(data.getUint16(12 * model.count + i * 24, true)))),
  );
}

// Optional spatial join after explicit comparison. Each row describes the
// ground footprint of one center. Summaries weight centers, not surface area.
type MappedCover = Pick<Cover, "classes" | "canopy">;
export function comparePointFields(
  site: Site,
  sample: Sample,
  local: LocalView,
  slope?: Grid,
  cover?: MappedCover,
) {
  verifiedCenter(site, sample, local);
  const [east, up, south] = local.origin!.centerEUSm;
  return compareWithTerrain(
    site,
    sample,
    local.model,
    ([x, y, z]) => [east + x, up + y, south + z],
    slope,
    cover,
  );
}

export function compareGaussianFields(
  site: Site,
  sample: Sample,
  model: GaussianView,
  placement: Placement,
  slope?: Grid,
  cover?: MappedCover,
) {
  verifyPlacement(site, sample, placement);
  return compareWithTerrain(
    site,
    sample,
    model,
    (p) => {
      const world = toSurvey(placement, p);
      return insidePlacement(placement, world[0], world[2]) ? world : undefined;
    },
    slope,
    cover,
  );
}

type Triple = [number, number, number];
function compareWithTerrain(
  site: Site,
  sample: Sample,
  model: GaussianView | LocalView["model"],
  project: (p: Triple) => Triple | undefined,
  slope?: Grid,
  cover?: MappedCover,
) {
  const frame = propertyFrame(site.dataset)!;
  const d = domain(model, "gaussian" in model ? "gaussian" : "point");
  const xyz = new DataView(model.bytes.buffer, model.bytes.byteOffset, 12 * model.count);
  const ground = sampleColumn(
    d,
    {
      name: "Ground height",
      quantity: "elevation",
      datum: frame.datum,
      unit: "m",
      source: frame.label,
      evidence: "mapped",
    },
    () => null,
  );
  const grade =
    slope &&
    sampleColumn(
      d,
      {
        name: "Ground slope",
        quantity: "slope",
        unit: "%",
        source: "Terrain fit",
        evidence: "derived",
      },
      () => null,
    );
  const classes = cover?.classes,
    heightsFt = cover?.canopy;
  const landCover =
    classes &&
    sampleColumn(
      d,
      {
        name: "Mapped land cover",
        quantity: "landCover",
        unit: "code",
        source: "ESA WorldCover",
        evidence: "mapped",
      },
      () => null,
    );
  const canopy =
    heightsFt &&
    sampleColumn(
      d,
      {
        name: "Canopy height",
        quantity: "canopyHeight",
        unit: "m",
        source: "Mapped canopy height",
        evidence: "mapped",
      },
      () => null,
    );
  const heights = sampleColumn(
    d,
    {
      name: "Reconstructed height",
      quantity: "elevation",
      datum: frame.datum,
      unit: "m",
      source: "Local capture",
      evidence: "appearance",
    },
    (i) => {
      const p = project([
        xyz.getFloat32(i * 12, true),
        xyz.getFloat32(i * 12 + 4, true),
        xyz.getFloat32(i * 12 + 8, true),
      ]);
      if (!p) return null;
      const x = p[0] / frame.localMetres,
        y = p[2] / frame.localMetres;
      const h = sample(x, y)?.[2];
      if (h == null || !Number.isFinite(h) || !inRing([x, y], site.boundary)) return null;
      ground.values[i] = h * frame.localMetres;
      if (grade && slope) grade.values[i] = groundValue(slope, x, y) ?? NaN;
      if (landCover && classes) {
        const code = groundValue(classes, x, y);
        if (code != null && code !== 0 && Object.hasOwn(coverNames, code)) landCover.values[i] = code;
      }
      if (canopy && heightsFt) {
        const height = groundValue(heightsFt, x, y);
        // Both cover readers normalize canopy to international feet even
        // when the survey uses US feet for terrain and local positions.
        if (height != null && height >= 0) canopy.values[i] = height * mPerFt;
      }
      return p[1];
    },
  );
  const delta = differenceOfElevations(heights, ground, "Height over terrain");
  return { delta, grade, landCover, canopy };
}
