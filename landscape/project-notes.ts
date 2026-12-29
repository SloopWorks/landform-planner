import type { ARLayer } from "../shared/ar-contract.ts";
import type { ViewState } from "./view.ts";

// Attach only representative profiles of map units with exported edges.
// Never substitute private field logs, nearby wells or a map-wide average.
export function enrichSceneNotes(view: ViewState, layers: ARLayer[]) {
  const soil = layers.find((l) => l.id === "soil");
  const soils = view.data?.soils;
  if (!soil || !soils) return;
  const clean = (s: string) =>
    s
      .replace(/[<>\x00-\x1f]/g, " ")
      .trim()
      .slice(0, 56);
  const lines = [soil.note || "Generalized soil boundaries."];
  const publisher = soils.sources?.[0]?.label;
  if (publisher) lines.push(clean(publisher) + " · Map unit profiles vary within each boundary.");
  const represented = new Set(soil.paths.map((p) => p.id.split(".")[0]));
  const seen = new Set<string>();
  for (const [index, unit] of soils.units.entries()) {
    if (!represented.has("soil-" + index) || !unit.symbol || seen.has(unit.symbol)) continue;
    const horizons = unit.horizons?.filter(
      (h) =>
        Number.isFinite(h.topCm) &&
        Number.isFinite(h.bottomCm) &&
        h.topCm >= 0 &&
        h.bottomCm > h.topCm &&
        !!h.texture,
    );
    if (!horizons?.length) continue;
    seen.add(unit.symbol);
    for (const horizon of horizons.slice(0, 8)) {
      const line = `${clean(unit.symbol)} · Representative · ${horizon.topCm}–${horizon.bottomCm} cm · ${clean(horizon.texture)}`;
      if (lines.join("\n").length + line.length >= 1980) {
        lines.push("Selected horizons only. See the web soil profile.");
        soil.note = lines.join("\n");
        return;
      }
      lines.push(line);
    }
  }
  soil.note = lines.join("\n");
}
