import { metresPerSurveyFoot } from "../shared/evidence/units.ts";
import { surveyAxes } from "../shared/survey-axes.cjs";
import type { Dataset, Transform } from "./model.ts";
import { mPerFt } from "./ar-math.ts";

type Triple = [number, number, number];
// Existing local imports normalize elevation and horizontal lengths to feet.
// EPSG:6543 in the packaged survey retains its original US survey feet.
export const metresPerFoot = (d?: Dataset) =>
  d?.units === "US survey foot" && !d.live && !d.localImport
    ? metresPerSurveyFoot
    : mPerFt;

export function propertyFrame(d?: Dataset) {
  // Proposed heights cannot establish or verify surveyed control.
  if (d?.proposedGrade) return;
  const box = d?.live ? d.referenceFrame : d?.extent;
  const datum = (d?.verticalDatum ?? d?.source?.verticalDatum)?.trim();
  if (
    !box ||
    box.length !== 4 ||
    !box.every(Number.isFinite) ||
    !d?.crs ||
    !/^EPSG:[1-9]\d{3,5}$/.test(d.crs) ||
    !datum
  )
    return;
  const [w, s, e, n] = box;
  if (!(e > w && n > s && d.width > 0 && d.height > 0)) return;
  const unit = [1, mPerFt, metresPerSurveyFoot].find(
    (u) =>
      Math.abs((e - w) * u - d.width * metresPerFoot(d)) < 1e-7 * d.width &&
      Math.abs((n - s) * u - d.height * metresPerFoot(d)) < 1e-7 * d.height,
  );
  if (!unit) return;
  // A plausible aspect ratio cannot override the native units of a known CRS.
  const gridUnit = unit === 1 ? "m" : unit === mPerFt ? "ft" : "us-ft";
  if (!surveyAxes(Number(d.crs.slice(5)), gridUnit, datum)) return;
  const label = [
    d.crs,
    "NW",
    w,
    n,
    gridUnit,
    "EUS metres",
    "absolute up",
    datum.trim(),
  ].join(" ");
  if (label.length > 200) return;
  const k = metresPerFoot(d);
  return {
    label,
    crs: d.crs,
    datum,
    west: w,
    north: n,
    projectedMetres: unit,
    localMetres: k,
    // Scene coordinates are NW-relative east, south and absolute up in planner
    // feet. Geographic XY in degree pairs is handled by the study transform.
    toProjected([x, y, z]: Triple): Triple {
      return [w + (x * k) / unit, n - (y * k) / unit, z * k];
    },
    fromProjected([x, y, heightM]: Triple): Triple {
      return [((x - w) * unit) / k, ((n - y) * unit) / k, heightM / k];
    },
    fromEUS([east, up, south]: Triple): Triple {
      return [east / k, south / k, up / k];
    },
    toEUS([x, y, z]: Triple): Triple {
      return [x * k, z * k, y * k];
    },
  };
}

export const surveyLabel = (dataset?: Dataset) => propertyFrame(dataset)?.label;

type RegisteredFrame = NonNullable<ReturnType<typeof propertyFrame>>;

// A horizontal operation must already be known for both CRSs. A round trip
// catches unusable transforms, it does not certify the alignment of a capture.
export function transferPoint(
  p: Triple,
  source: RegisteredFrame,
  target: RegisteredFrame,
  operations?: { source: Transform; target: Transform },
): Triple {
  if (!p.every(Number.isFinite) || source.datum !== target.datum)
    throw Error("Check the position and vertical reference before conversion.");
  const projected = source.toProjected(p);
  if (source.crs === target.crs) {
    if (source.projectedMetres !== target.projectedMetres)
      throw Error("Conflicting projection units.");
    return target.fromProjected(projected);
  }
  if (!operations)
    throw Error("A horizontal coordinate operation is required.");
  const geo = operations.source.toGeo(p[0], p[1]);
  if (!(Math.abs(geo[0]) <= 180 && Math.abs(geo[1]) <= 90))
    throw Error("Invalid geographic coordinates.");
  const [x, y] = operations.target.toLocal(...geo);
  const back = operations.source.toLocal(...operations.target.toGeo(x, y));
  if (
    ![x, y, ...back].every(Number.isFinite) ||
    Math.hypot(back[0] - p[0], back[1] - p[1]) * source.localMetres > 0.01
  )
    throw Error("The coordinate conversion did not round trip.");
  return [x, y, projected[2] / target.localMetres];
}
