import type { ViewState } from "./view.ts";
import type { XY, Ring } from "./types.ts";
import { imageCrossings } from "./review.ts";
import { terrainProbe } from "./terrain-model.ts";
import { geologyAt, geologySummary } from "./geology.ts";
import { inRing } from "./model.ts";

export function exportReview(v: ViewState) {
  const { data, site, checks, plan, edits, transform } = v;
  const features: object[] = [];
  const move = (p: XY) => (transform ? transform.toGeo(...p) : p);
  const add = (type: string, coordinates: unknown, properties: object) =>
    features.push({ type: "Feature", geometry: { type, coordinates }, properties });
  const polygon = (ring: Ring, properties: object) =>
    add("Polygon", [[...ring, ring[0]].map(move)], properties);
  polygon(site.boundary, { layer: "Study area", name: site.name });
  if (edits.field) polygon(edits.field, { layer: "Working field" });
  for (const patch of edits.patches)
    polygon(patch.ring, { layer: "User outline", name: patch.name, kind: patch.kind });
  for (const m of edits.marks)
    add("Point", move(m.point), { layer: "Field observation", date: m.date, note: m.label });
  const online = data.online;
  if (online)
    online.points.forEach((point, i) =>
      add("Point", move(point), {
        layer: "Online review",
        verified: false,
        origin: online.kind,
        model: online.report.model,
        ...online.report.prediction.checks[i],
      }),
    );
  if (data.terrain) {
    const unit = data.geology && geologyAt(data.geology, v.probe);
    add("Point", move(v.probe), {
      layer: "Terrain probe",
      ...terrainProbe(data.terrain, ...v.probe),
      geology: unit ? geologySummary(unit) : null,
      source_scale: unit?.scale ?? null,
    });
  }
  for (const h of checks.checks)
    add("Point", move(h.point), {
      layer: "Check crossing",
      line: h.name,
      upstream_ac: h.acres,
      partial: h.partial,
    });
  for (const r of checks.results) {
    const meta = {
      id: r.id,
      canopy_ft: r.observed > 0 ? r.canopy : null,
      canopy_observed_ft: r.observed,
      blocked_ft: r.blocked,
      water_ft: r.water,
      review_ft: r.review,
      reversals: r.reversals,
      turns: r.turns,
      max_grade_pct: r.maxGrade,
      flags: r.reasons.join(", "),
    };
    for (const p of r.issues) add("LineString", p.map(move), { layer: "Blocked", ...meta });
    for (const p of r.clear) add("LineString", p.map(move), { layer: "Unverified pass", ...meta });
  }
  for (const mode of ["ai", "online"])
    for (const h of imageCrossings(data, v.water, mode))
      add("Point", move(h.point), {
        layer: "AI suggestion · check drainage connection",
        origin: mode === "online" ? online?.kind : "on device",
        upstream_ac: h.acres,
        partial: h.partial,
        classification: "Possible built-up",
        verified: false,
      });
  for (const f of v.water.links)
    add("LineString", [move(f.a), move(f.b)], {
      layer: "Modeled path",
      upstream_ac: f.acres,
      partial: f.partial,
    });
  if (data.reference?.every((p) => inRing(p, site.boundary)))
    add("LineString", data.reference.map(move), { layer: "Contour reference", elev_ft: 924 });
  const json = JSON.stringify({
    type: transform ? "FeatureCollection" : "LocalFieldReview",
    coordinates: transform ? "WGS84 lon/lat" : "Atlas feet east/south",
    created: new Date().toISOString(),
    image_model: data.inference?.summary,
    online: online
      ? {
          source: online.source,
          origin: online.kind,
          model: online.report.model,
          summary: online.report.prediction.summary,
          limits: online.report.prediction.limits,
          refinement: online.refined.summary,
        }
      : undefined,
    sources: [...data.cover.sources, ...data.soils.sources, ...(data.geology?.sources ?? [])],
    limits: [
      ...data.cover.notes,
      ...data.soils.notes,
      ...(data.geology?.notes ?? []),
      ...(data.terrain?.notes ?? []),
      "Field screening only. Repeated line attributes are totals by ID. Upstream areas overlap.",
    ],
    plan: plan.settings,
    controls: edits.controls,
    flow_threshold_ac: v.water.threshold,
    features,
  });
  const url = URL.createObjectURL(
    new Blob([json], { type: transform ? "application/geo+json" : "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = transform ? "landform-checks.geojson" : "landform-checks-local.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
