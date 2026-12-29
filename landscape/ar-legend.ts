import symbols from "../shared/legend-symbols.json" with { type: "json" };
import type { ARLayer } from "../shared/ar-contract.ts";
import type { LegendItem, LegendSection } from "./legend.ts";

// The native lookup table is compiled from the same rules. Match the
// exact ink first and only then the shape's general meaning.
const meanings = new Map(
  Object.values(symbols).map(({ layer, symbol, color, label }) => [
    layer + "/" + symbol + "/" + color,
    label,
  ]),
);

// The layer default can be completely absent from the clipped geometry.
// Group by actual path and pin colors, avoiding one key per contour or well.
export function featureLegend(layer: ARLayer, designKey: readonly LegendItem[] = []): LegendItem[] {
  const entries = new Map<string, LegendItem>();
  function add(symbol: "point" | "line", color: string, name?: string) {
    const prefix = layer.id + "/" + symbol + "/";
    const meaning = meanings.get(prefix + color.toLowerCase()) ?? meanings.get(prefix + "*");
    const named =
      layer.id === "geology" ||
      layer.id === "edits" ||
      layer.id === "example" ||
      layer.id === "design" ||
      (layer.id.startsWith("atlas-") && layer.id !== "atlas-parcels");
    const label = meaning ?? ((named && name?.replace(/ · part \d+$/, "")) || layer.title);
    const key = color.toLowerCase() + symbol;
    const previous = entries.get(key);
    if (previous && previous.label !== label && !previous.label.startsWith("Example · "))
      previous.label = "Example · " + previous.label;
    else if (!previous) entries.set(key, { symbol, color, label });
  }
  for (const path of layer.paths) add("line", path.color ?? layer.color, path.label);
  for (const pin of layer.pins) add("point", pin.color ?? layer.color, pin.label);
  // Keep individual feature names on the geometry. A grouped design key
  // also carries the current contour interval and pipe or structure type.
  if (layer.id === "design") {
    for (const [key, item] of entries) {
      const matches = designKey.filter(
        (k) => k.color === item.color && (k.symbol === "point") === (item.symbol === "point"),
      );
      if (matches.length)
        entries.set(key, {
          ...item,
          label: [...new Set(matches.map((k) => k.label))].join(" / "),
        });
    }
  }
  return [...entries.values()];
}

// Both feature details and legends page long notes into readable headset rows.
export function panelLines(text: string) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line.length + word.length > 50 && line) {
      lines.push(line);
      line = "";
    }
    line += (line ? " " : "") + word;
  }
  if (line) lines.push(line);
  return lines;
}

export function legendRows(sections: LegendSection[], layers: ARLayer[], designKey?: readonly LegendItem[]) {
  const rows: {
    title: string;
    label: string;
    color?: string;
    symbol?: LegendItem["symbol"];
  }[] = [];
  // Preserve contour intervals, drainage thresholds and any thinning
  // notice on the headset even when the phone panel is out of sight.
  const groups = layers.map((layer): LegendSection => ({
    id: layer.id,
    title: layer.title,
    items: featureLegend(layer, designKey),
    note: layer.id === "contours" || layer.id === "flow" ? layer.note : undefined,
  }));
  for (const { title, items, ramp, note } of [...sections, ...groups]) {
    for (const stop of ramp ?? []) if (stop.label) rows.push({ title, label: stop.label, color: stop.color });
    for (const item of items ?? []) rows.push({ title, ...item });
    if (note) for (const label of panelLines(note)) rows.push({ title, label });
  }
  return rows;
}
