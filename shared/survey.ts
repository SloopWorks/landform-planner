// Survey spacing is in planner feet. Native and effective source spacing are meters.
interface Survey {
  spacing: number;
  planningAllowed?: boolean;
  live?: boolean;
  localImport?: boolean;
  source?: { class?: string; nativeSpacing?: number | null; effectiveSpacing?: number | null };
}
export function fineSurvey(d: Survey) {
  if (!d.planningAllowed || d.spacing * 0.3048 > 3.0001) return false;
  if (d.localImport) return true;
  const native = d.source?.nativeSpacing ?? Infinity;
  return (
    !!d.live &&
    d.source?.class === "bare-earth" &&
    native > 0 &&
    native <= 3 &&
    (d.source.effectiveSpacing ?? native) <= 3.01
  );
}
export function drawable(z: (number | null)[], columns: number) {
  for (let i = columns + 1; i < z.length; i++) {
    if (
      i % columns &&
      z[i] != null &&
      z[i - 1] != null &&
      z[i - columns] != null &&
      z[i - columns - 1] != null
    )
      return true;
  }
  return false;
}
