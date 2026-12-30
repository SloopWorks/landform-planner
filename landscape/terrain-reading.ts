import { surveyDataset } from "./grade.ts";
import { rows } from "./markup.ts";
import { sampling } from "./terrain-section.ts";
import type { ViewState } from "./view.ts";

// Describe only the grid that supplies the reading. The camera window, photo
// dates and nearby returns do not supply survey evidence.
export function terrainReading(v: ViewState, z: number) {
  const {
    site,
    probe: [x, y],
    u,
    bundledSurvey,
  } = v;
  const working = site.dataset,
    d = surveyDataset(working);
  if (!d || !working)
    return `<p id="ls-height">Simulated terrain · ${Number.isFinite(z) ? "No survey" : "No elevation here"}</p>`;
  const source = d.source;
  const label = bundledSurvey
    ? "NC LiDAR DEM"
    : d.localImport
      ? "Imported grid"
      : source?.name || "Saved elevation grid";
  const edition = source?.name === "swissALTI3D";
  const model =
    bundledSurvey || source?.class === "bare-earth"
      ? "Bare earth"
      : source?.class === "surface"
        ? "Surface model"
        : d.localImport
          ? "Model unverified"
          : source?.name?.startsWith("Google GEM-15")
            ? "Modeled ground"
            : "Overview · model unverified";
  const format = (ft: number) => u.format(ft, "ft", 3);
  const support = Number.isFinite(z) ? sampling(working, x, y) : "No elevation here";
  const native = source?.nativeSpacing;
  const effective =
    native && native > 0 ? Math.max(working.spacing * 0.3048, native, source?.effectiveSpacing ?? 0) : null;
  const pitch = bundledSurvey ? "3.125 US survey ft" : native && native > 0 ? native + " m" : "Unknown";
  const facts: [string, string][] = [
    ["Survey / product", label],
    [
      edition ? "Tile editions" : "Source date",
      bundledSurvey ? "County window · Dec 2016 – Feb 2017" : source?.date || "Unknown",
    ],
    [
      "Height units",
      bundledSurvey
        ? "US survey ft"
        : d.live && !d.localImport
          ? "Metres at delivery · feet in grid"
          : "Source unknown · feet in grid",
    ],
    [
      "Source spacing",
      source?.name?.includes("GLO-30 / GLO-90") ? "Mixed 30 / 90 m · local pitch unknown" : pitch,
    ],
    ["Working grid", format(working.spacing)],
    ["Coarsest known pitch", bundledSurvey ? pitch : effective ? format(effective / 0.3048) : "Unknown"],
    ["Working CRS", d.crs || "Unknown"],
    [
      "Vertical",
      bundledSurvey
        ? "NAVD88 · GEOID12B · US survey ft"
        : source?.verticalDatum || d.verticalDatum || "Unknown",
    ],
  ];
  if (v.data.terrain) facts.push(["Analysis grid", format(v.data.terrain.spacingFt)]);
  if (working.proposedGrade) {
    const original = v.ground(x, y, d);
    facts.unshift(["Original height", Number.isFinite(original) ? u.format(original, "ft", 2) : "Missing"]);
  }
  return `<p id="ls-height">${working.proposedGrade ? "Proposed grade · " : ""}${model} · ${support} · ${format(working.spacing)} grid</p>
    <details data-section="elevation"><summary>Elevation source &amp; limits</summary>
    ${rows(facts)}
    <p>Accuracy here unknown. ${d.localImport ? "Verify source units and reference." : "Individual tile at this point unknown."}
    Slope is derived. Canopy is height above ground. Zoom changes display detail only.</p>
    <p>${
      bundledSurvey
        ? "The flight day at this point is unknown."
        : "A loaded grid center may already be resampled. Acquisition here unconfirmed. See Info → Terrain & data quality."
    }</p></details>`;
}
