import type { LegendItem, LegendSection } from "./legend.ts";
import type { AtlasGrid, AtlasFeature, AtlasLayer } from "../shared/providers/atlas-contract.ts";
import { proposed, short, sources, type AtlasState } from "./atlas.ts";
import { atlasInk, atlasPasses, featureInk } from "./atlas-paint.ts";
import type { ViewState } from "./view.ts";

// Atlas grids are immutable, like the raster cached by atlasPainter. Avoid
// counting cells every time a probe moves or a comparison divider is dragged.
const gridKeys = new WeakMap<AtlasGrid, LegendItem[]>();
function gridItems(g: AtlasGrid) {
  const saved = gridKeys.get(g);
  if (saved) return saved;
  const items: LegendItem[] = [];
  // classify() uses the first inclusive upper bound. These are distinct
  // bands, even when their source calls this a ramp.
  if (g.ramp) {
    const unit = g.unit ? (g.unit === "%" ? "%" : " " + g.unit) : "";
    const format = (n: number) => String(+n.toPrecision(6));
    g.legend.forEach(({ value, color }, i) => {
      const previous = g.legend[i - 1];
      const lower = previous ? ">" + format(previous.value) + " to " : "";
      const label =
        !i && g.unit === "%" && value === 0 ? "0% · No detections" : lower + "≤" + format(value) + unit;
      items.push({ label, color: atlasInk(color) });
    });
  } else {
    const values = new Set(g.values);
    for (const { value, label, color } of g.legend)
      if (values.has(value)) items.push({ label, color: atlasInk(color) });
  }
  gridKeys.set(g, items);
  return items;
}

// Official overlays group named features under one symbol (e.g. parcels).
// Imported frame keys can contain more classes than the metadata preview.
const grouped = new Set(["parcels", "csb", "ncstreams", "padus"]);
function vectorItems(layer: AtlasLayer, features: AtlasFeature[]) {
  const keys = new Map<string, LegendItem>();
  for (const f of features) {
    const color = featureInk(layer.id, f);
    const label = (grouped.has(layer.id) && layer.legend?.[0]?.label) || f.label;
    const symbol =
      f.kind === "point"
        ? "point"
        : f.dashed
          ? "dash"
          : f.kind === "line" || layer.id === "parcels"
            ? "line"
            : "area";
    keys.set(JSON.stringify([label, color, symbol]), { label, color, symbol });
  }
  return [...keys.values()];
}

export function atlasSections(a: AtlasState, { passes } = atlasPasses(a), showOpacity = true) {
  const result: LegendSection[] = [];
  if (a.opacity === 0) return result;
  for (const { id, frame, side } of passes) {
    const layer = a.layers[id];
    if (!layer) continue;
    const items = [
      ...(frame?.grid ? gridItems(frame.grid) : []),
      ...vectorItems(layer, frame?.features ?? layer.features ?? []),
    ];
    if (!items.length) continue;
    const title = [side, short[id] || sources[id]?.name || id, frame?.date].filter(Boolean).join(" · ");
    const evidence = layer.evidence[0].toUpperCase() + layer.evidence.slice(1);
    const scope = layer.scope === "study" ? "" : layer.scope;
    const notes = [
      [evidence, scope, frame ? "" : layer.date, showOpacity ? a.opacity + "% opacity" : ""]
        .filter(Boolean)
        .join(" · ") + ".",
    ];
    if (new Set(items.map((i) => i.color.toLowerCase())).size < items.length)
      notes.push("Colors repeat. Check the probe or source for the class.");
    if (frame?.grid) notes.push("Missing samples show through.");
    if (id === "alphaearth")
      notes.push(a.anchor ? "Higher means more like the reference." : "Higher means greater pattern change.");
    result.push({
      id: "atlas-" + id + (side ? "-" + side.toLowerCase() : ""),
      title,
      items,
      note: notes.join(" "),
    });
  }
  return result;
}

export function atlasLegend(v: ViewState, showProbe: boolean, xray: boolean) {
  const a = v.atlas;
  const stack = atlasPasses(a);
  const result = atlasSections(a, stack, showProbe);
  const plan = proposed(v);
  if (plan) {
    const items: LegendItem[] = [{ label: "Planting line", symbol: "dash", color: "#ffebae" }];
    if (plan.trees.length && !xray)
      items.push({
        label: plan.stage === 1 ? "Proposed sapling" : "Proposed canopy",
        symbol: "point",
        color: "#5cdccc",
      });
    if (plan.stage && plan.conflicts.length)
      items.push({
        label: "Skipped position (×)",
        symbol: "point",
        color: "#ffbc7a",
      });
    result.push({ id: "atlas-planting", title: "Planting proposal", items });
  }
  const markers: LegendItem[] = [];
  if (stack.comparison)
    markers.push({
      label: "Comparison divider",
      symbol: "line",
      color: "#fffde9",
    });
  if (a.anchor && a.visible.includes("alphaearth"))
    markers.push({ label: "Satellite reference", color: "#f8de57" });
  if (showProbe) markers.push({ label: "Probe", symbol: "point", color: "#fffdf0" });
  if (markers.length)
    result.push({
      id: "atlas-markers",
      title: "Atlas markers",
      items: markers,
    });
  return result;
}
