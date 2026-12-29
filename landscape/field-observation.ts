import type { FieldDetails } from "../shared/mark-media.ts";
import type { Point } from "../shared/project.ts";
import { fieldSurvey, gridCorrection, locate, wrap, type Sample } from "./ar-math.ts";
import type { PhoneFix } from "./ar-phone.ts";
import type { Dataset, Transform } from "./model.ts";
import type { FieldShot } from "./field-camera.ts";

// Only sampled local geometry leaves this projection boundary. The observed
// accuracy is in metres, independent of property and display units.
export function fieldPosition(
  dataset: Dataset | undefined,
  transform: Transform | null,
  sample: Sample,
  fix: PhoneFix,
  now = Date.now(),
) {
  if (!fieldSurvey(dataset) || fix.timestamp > now || Math.abs(fix.lat) > 90 || Math.abs(fix.lon) > 180)
    return;
  const { ground, correction } = locate(transform, sample, fix, now);
  if (ground && ground.every(Number.isFinite) && Number.isFinite(correction))
    return { point: ground, correction };
  return undefined;
}

export function fieldAngle(transform: Transform | null, point: Point, degrees: number) {
  if (!transform) return;
  try {
    const result = wrap(degrees + gridCorrection(transform, [point[0], point[1]]));
    return Number.isFinite(result) ? result : undefined;
  } catch {
    return;
  }
}

export function fieldDetails(shot: FieldShot, existing: boolean): FieldDetails {
  const position = existing
    ? { placement: "mark" as const }
    : shot.point && shot.accuracyM
      ? { placement: "gps" as const, accuracyM: Math.ceil(shot.accuracyM * 10) / 10 }
      : { placement: "map" as const };
  return {
    ...position,
    ...(shot.capturedAt ? { capturedAt: shot.capturedAt } : {}),
    ...(shot.bearing !== undefined && shot.source
      ? { bearing: { degrees: shot.bearing, source: shot.source } }
      : {}),
  };
}

export function fieldSummary(details: FieldDetails) {
  const bearing = details.bearing;
  const compass = bearing
    ? ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(bearing.degrees / 45) % 8]
    : "";
  return [
    details.placement === "gps"
      ? "GPS ±" + details.accuracyM + " m"
      : details.placement === "mark"
        ? "Attached to mark"
        : "Placed on map",
    bearing &&
      compass + " " + bearing.degrees + "° (" + (bearing.source === "manual" ? "manual" : "compass") + ")",
    details.capturedAt &&
      new Date(details.capturedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
  ]
    .filter(Boolean)
    .join(" · ");
}
