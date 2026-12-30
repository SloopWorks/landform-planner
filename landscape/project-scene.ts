import { permitted } from "./evidence.ts";
import { drawable } from "../shared/survey.ts";
import { originalCredit } from "./imagery-credit.ts";
import { hasGrid } from "./survey-grid.ts";
import { enrichSceneNotes } from "./project-notes.ts";
import { buildCover } from "./project-cover.ts";
import type { Dataset } from "./model.ts";
import type { Scene } from "../shared/project.ts";
import type { ARLayer, ARPoint } from "../shared/ar-contract.ts";
import { arLayers, type ARExtras } from "./ar-layers.ts";
import { defaultLayers, distance, fieldSurvey, initialView, mPerFt, surveyFrame } from "./ar-math.ts";
import { bounds } from "./model.ts";
import type { ViewState } from "./view.ts";

// Store complete layers. Never join segments across data gaps or silently
// simplify an alignment to fit additional context in the headset's budget.
function prioritize(layers: ARLayer[], preferred: string[]) {
  const order = new Set([
    "manual",
    "design",
    "edits",
    "marks",
    "boundary",
    "keylines",
    // A dense scan grid can displace the entire soil overlay in a default
    // project. Prefer complete mapped evidence over the exploratory transects.
    ...preferred.filter((id) => id !== "transects"),
    "guides",
    "contours",
    "flow",
    "soil",
    "geology",
    "wells",
    "graded",
    "checks",
    "roads",
    "buildings",
    "atlas-usgs3dhp",
    "atlas-nwi",
    "atlas-parcels",
    "transects",
    ...layers.map((l) => l.id),
  ]);
  const kept: ARLayer[] = [];
  let segments = 0,
    pins = 0;
  for (const id of order) {
    const layer = layers.find((l) => l.id === id);
    if (!layer) continue;
    const count = layer.paths.reduce((n, path) => n + path.points.length - 1, 0);
    if (count + segments > 30000 || pins + layer.pins.length > 300) continue;
    kept.push(layer);
    segments += count;
    pins += layer.pins.length;
    if (kept.length === 64) break;
  }
  return kept;
}

// Millifeet avoid sending long interpolation tails. This is a transport
// precision only, independent of the survey's actual resolution or accuracy.
const rounded = (n: number) => Math.round(n * 1000) / 1000;
const point = ([x, y, z]: ARPoint): ARPoint => [rounded(x), rounded(y), rounded(z)];

/** Mask the closest display vertices to every missing source cell. Include the
 * one-cell interpolation footprint even if a small hole fell between samples. */
function retainGaps(d: Dataset | undefined, z: Scene["elevations"], cols: number, rows: number) {
  if (!d || d.elevations === undefined) return;
  if (!hasGrid(d)) throw Error("The elevation grid is incomplete or misaligned.");
  const sx = ((cols - 1) * d.spacing) / d.width,
    sy = ((rows - 1) * d.spacing) / d.height;
  for (let n = 0; n < d.elevations.length; n++) {
    const h = d.elevations[n];
    if (Number.isFinite(h) && h !== (d.noData ?? -32768)) continue;
    const x = (n % d.columns) + 0.5,
      y = Math.floor(n / d.columns) + 0.5;
    const x1 = Math.min(cols - 1, Math.round((x + 1) * sx)),
      y1 = Math.min(rows - 1, Math.round((y + 1) * sy));
    for (let j = Math.max(0, Math.round((y - 1) * sy)); j <= y1; j++)
      for (let i = Math.max(0, Math.round((x - 1) * sx)); i <= x1; i++) z[j * cols + i] = null;
  }
}

/** Produce the same portable view for web projects and the public offline demo. */
export function buildScene(
  view: ViewState,
  extras: ARExtras,
  image?: string,
  preferred = defaultLayers,
): Scene {
  const { boundary, name } = view.site;
  const { width, height, sample } = surveyFrame(view, extras);
  // Row-major, NW first. Sample both endpoints so UVs land on the same
  // projected bounds as the aerial. Keep a missing DEM value as null.
  const size = (n: number) => Math.max(2, Math.round((192 * n) / Math.max(width, height)) + 1);
  const cols = size(width),
    rows = size(height);
  const elevations: Scene["elevations"] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const p = sample(width * (i / (cols - 1)), height * (j / (rows - 1)));
      elevations.push(p ? rounded(p[2]) : null);
    }
  }
  const d = view.site.dataset;
  retainGaps(d, elevations, cols, rows);
  if (!drawable(elevations, cols))
    throw Error("This study has no usable terrain quads. Try a smaller survey.");
  const bundled = !!d && !d.live && !d.localImport && d.crs === "EPSG:6543" && d.planningAllowed !== false;
  const fieldEligible = fieldSurvey(d);
  const grade = d?.proposedGrade ? "Proposed grade · base " : "";
  const credit = image && originalCredit(d);
  const suffix = (d && !bundled ? " · " + Number(d.spacing.toFixed(2)) + " ft grid" : "") +
    (credit ? " · " + credit : "");
  const source = !d ? "Simulated terrain" : bundled ? "NC LiDAR · 3.125 ft grid" :
    d.localImport ? "Imported grid · unverified" : d.source?.name || "Elevation overview";
  // Reserve room for the warning, spacing and full credit in the v1 field.
  const room = Math.min(150, 240 - grade.length - suffix.length);
  const terrainNote = grade + source.slice(0, room).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + suffix;
  // Exclude device-only evidence before extracting any layer, including derived proposals.
  // Hiding a layer is insufficient because the headset can enable it independently.
  const atlas = view.atlas;
  const published = Object.fromEntries(
    Object.entries(atlas.layers).filter(([id]) => permitted(atlas, id, "scene")),
  );
  const all = arLayers(
    {
      ...view,
      sub: { ...view.sub, logs: [] },
      gw: { ...view.gw, local: [], located: (view.gw?.located ?? []).filter((w) => w.source !== "local") },
      atlas: { ...atlas, layers: published },
    },
    extras,
  );
  const box = bounds(boundary);
  const initial = initialView(all, extras.selected, sample, Math.max(box.width, box.height));
  const layers = prioritize(all, preferred);
  enrichSceneNotes(view, layers);
  for (const layer of layers) {
    for (const path of layer.paths) path.points = path.points.map(point);
    for (const pin of layer.pins) pin.point = point(pin.point);
  }
  const scene: Scene = {
    schemaVersion: 1,
    fieldEligible,
    proposedGrade: !!d?.proposedGrade,
    terrainNote,
    name,
    width,
    height,
    boundary,
    cols,
    rows,
    elevations,
    layers,
    defaultLayers: layers.filter((l) => preferred.includes(l.id)).map((l) => l.id),
  };
  if (initial && fieldEligible) {
    const a = point(initial.a),
      b = point(initial.b);
    if (distance(a, b) * mPerFt >= 3) scene.flags = [a, b];
  }
  const cover = buildCover(view, scene);
  if (cover) scene.cover = cover;
  if (image) scene.image = image;
  return scene;
}
