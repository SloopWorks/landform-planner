import type { LegendItem, LegendSection } from "./legend.ts";
import type { StudyDisplay } from "./legend-study.ts";
import type { GroundwaterScene } from "./types.ts";
import { displayedWells, wellIntervals } from "./groundwater-3d.ts";
import { displayedSection } from "./subsurface-3d.ts";
import type { ViewState } from "./view.ts";
import { groups } from "./model.ts";
import { unknownGroup } from "./paint.ts";
import { selectedReading, wellList } from "./groundwater.ts";
import { scales, textureClass, textureColors, unknown } from "./subsurface.ts";

export function soilLegend(v: ViewState): LegendSection {
  const present = new Set(v.data.soils.units.map((unit) => unit.hsg || ""));
  const regional = v.data.soils.sources.some((source) => source.label.startsWith("HiHydroSoil"));
  const runoff: Record<string, string> = {
    A: "Low",
    B: "Moderately low",
    C: "Moderately high",
    D: "High",
  };
  const items: LegendItem[] = Object.entries(runoff).flatMap(([id, label]) =>
    present.has(id) ? [{ label: id + " · " + label, color: groups[id] }] : [],
  );
  const dual = Object.keys(groups).filter((id) => id.includes("/") && present.has(id));
  if (dual.length) items.push({ label: dual.join(", "), color: groups[dual[0]] });
  if ([...present].some((id) => !Object.hasOwn(groups, id)))
    items.push({ label: "Unknown group", color: unknownGroup });
  return {
    id: "soil",
    title: "Soil drainage groups",
    items,
    note:
      (regional ? "Regional model of " : "Mapped ") +
      "runoff potential when thoroughly wet. Verify infiltration on site." +
      (dual.length ? " Dual groups give drained / undrained conditions." : ""),
  };
}

// colorAt() and greenness use exclusive upper bounds, unlike atlas grids.
export function bands(limits: number[], colors: string[], unit = ""): LegendItem[] {
  const suffix = unit && unit !== "%" ? " " + unit : unit;
  return colors.map((color, i) => ({
    color,
    label:
      (i === 0
        ? "<" + limits[0]
        : i === limits.length
          ? "≥" + limits[i - 1]
          : limits[i - 1] + "–<" + limits[i]) + suffix,
  }));
}

export function subsurfaceLegend(v: ViewState, flat: boolean, display: StudyDisplay): LegendSection[] {
  const { layer, mode, levelFt, depthCm, logs } = v.sub;
  const scale = scales[layer];
  const title = scale?.label ?? "Soil texture";
  const items = scale
    ? bands(scale.limits, scale.colors, scale.unit)
    : Object.entries(textureColors).map(([label, color]): LegendItem => ({
        label,
        color,
      }));
  items.push({
    label: "Unknown or outside layer",
    color: unknown,
    symbol: flat ? "area" : "gap",
  });
  const position =
    mode === "level"
      ? "Level " + v.u.format(levelFt, "ft", 2)
      : flat || mode === "depth"
        ? depthCm + " cm below ground"
        : "Cut faces";
  const note =
    layer === "storage"
      ? "Simulated on representative soil profiles."
      : layer === "hard" || layer === "weathered"
        ? "Estimated contact depth from logged intervals."
        : layer === "rock" || layer === "seasonal"
          ? "Reported depth for the map unit."
          : "Representative profiles. Conditions vary within soil units.";
  const fallback = !flat && display.slice === false;
  const visible = !flat && display.scene?.subsurface ? displayedSection(display.scene.subsurface) : undefined;
  const markers: LegendItem[] = [];
  if (flat || fallback || !visible || visible.trace)
    markers.push({
      label: "Section A–B",
      color: flat || fallback ? "#fbf9d8" : "#ffda79",
      symbol: flat || fallback ? "dash" : "line",
    });
  if (flat || fallback) {
    if (logs.length) markers.push({ label: "Field log", color: "#ffda57", symbol: "point" });
  } else {
    if (!visible || visible.probe)
      markers.push({ label: "Probe and selected depth", color: "#8bffff", symbol: "line" });
    if (visible?.flux) markers.push({ label: "Simulated downward flux", color: "#045297", symbol: "line" });
    for (const material of new Set(logs.map((log) => textureClass(log.material)))) {
      const color = material ? textureColors[material] : "#eaaf38";
      if (!visible || visible.logs.has(color))
        markers.push({ label: "Log · " + (material || "Unclassified"), color, symbol: "line" });
    }
  }
  const guides = markers.length ? [{ id: "section", title: "Section markers", items: markers }] : [];
  if (fallback) return guides;
  return [
    {
      id: "subsurface-" + layer,
      title,
      items,
      note:
        (mode !== "level" && ["hard", "weathered", "rock", "seasonal"].includes(layer)
          ? ""
          : position + " · ") + note,
    },
    ...guides,
  ];
}

export function groundwaterLegend(
  v: ViewState,
  flat: boolean,
  print = false,
  scene?: GroundwaterScene,
): LegendSection[] {
  const { gw } = v;
  const list = wellList(gw);
  const supported = !flat && scene ? displayedWells(scene) : undefined;
  const inside = supported ?? list.filter((w) => w.inside);

  const result: LegendSection[] = [];
  if (inside.length) {
    const items: LegendItem[] = [];
    if (inside.some((w) => w.id !== gw.selected))
      items.push({
        label: "Well",
        color: flat ? "#074865" : "#fffff7",
        symbol: "point",
      });
    if (inside.some((w) => w.id === gw.selected))
      items.push({
        label: "Selected well",
        color: flat ? "#f8b849" : "#ffbd3d",
        symbol: "point",
      });
    if (!flat && gw.xray) {
      const intervals =
        supported ??
        list
          .filter((w) => w.inside)
          .map((w) => wellIntervals(w.depthFt, w.casingFt, selectedReading(w, gw)?.depthFt ?? null));
      if (intervals.some((w) => w.depthFt != null))
        items.push({
          label: "Reported depth",
          color: "#4087ab",
          symbol: "line",
        });
      if (intervals.some((w) => w.casingFt != null))
        items.push({ label: "Casing", color: "#82abba", symbol: "line" });
      if (intervals.some((w) => w.waterFt != null))
        items.push({
          label: "Selected water reading",
          color: "#29e8ff",
          symbol: "line",
        });
    }
    result.push({
      id: "groundwater",
      title: "Wells in study",
      items,
      note:
        "Reported locations. Missing depths and water levels stay unknown." +
        (!flat && gw.xray ? " Shaft scale " + gw.depthScale + "×." : ""),
    });
  }
  if (!print && gw.vicinity && gw.tab === "wells" && list.length) {
    const inset: LegendItem[] = [{ label: "Study area", color: "#91cd99" }];
    if (list.some((w) => w.id !== gw.selected))
      inset.push({ label: "Reported well", color: "#145e7b", symbol: "point" });
    if (list.some((w) => w.id === gw.selected))
      inset.push(
        { label: "Selected well", color: "#ffbb48", symbol: "point" },
        { label: "From study center", color: "#63553b", symbol: "dash" },
      );
    result.push({
      id: "well-vicinity",
      title: "Well vicinity inset",
      items: inset,
    });
  }
  return result;
}
