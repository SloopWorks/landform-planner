import { modelImage } from "./imagery-regions.ts";
import { atlasPainter } from "./atlas-paint.ts";
import { frameFor, short, sources } from "./atlas.ts";
import { slicePainter } from "./subsurface-section.ts";
import { defaults, renderSurface, type Mode } from "./paint.ts";
import { emptyEdits } from "./model.ts";
import type { LegendSection } from "./legend.ts";
import { studyLegend } from "./legend-study.ts";
import type { ViewState } from "./view.ts";
import type { ARLayer } from "../shared/ar-contract.ts";

export interface Surface {
  id: string;
  title: string;
  note: string;
  legend: () => LegendSection[];
  draw: () => HTMLCanvasElement;
}
export function imageAsset(v: ViewState, key: "aerial" | "hillshade" | "slope") {
  const { dataset } = v.site;
  if (key === "aerial") {
    // The map can be showing a temporary preview even when there is no
    // registered original. Only the simulated field has a fixed backdrop.
    const file = dataset ? modelImage(dataset) : "assets/forsyth-aerial.jpg";
    if (!file) return;
    return (
      (window as Window & { LandformAerialTextures?: Record<string, string> }).LandformAerialTextures?.[
        file
      ] ?? file
    );
  }
  if (!dataset) return;
  return document.querySelector('#map [data-layer="' + key + '"] image')?.getAttribute("href") ?? undefined;
}
export function readImage(src: string) {
  const img = new Image();
  img.src = src;
  return img.decode().then(() => img);
}
export function surfaceChoices(
  v: ViewState,
  design?: HTMLCanvasElement | null,
  designLegend: LegendSection[] = [],
) {
  const { data: e, atlas: a } = v;
  const list: Surface[] = [];
  const add = (id: string, title: string, note: string, mode: Mode) => {
    const maps = {
      ...defaults(),
      mode,
      roofs: false,
      trees: id === "canopy",
      surfaces: id === "surfaces",
      flood: id === "flood",
      suggestions: true,
    };
    const atlas =
      mode === "atlas"
        ? {
            ...a,
            id,
            index: id === a.id ? a.index : (a.layers[id].frames?.length ?? 1) - 1,
            pin: -1,
            visible: [id],
            opacity: 100,
            lens: "field" as const,
          }
        : a;
    // Use exactly the isolated state the tabletop paints, independent of
    // toggles and any pinned comparison left open on the main map.
    const view = { ...v, maps, atlas, edits: emptyEdits() };
    list.push({
      id,
      title,
      note,
      legend: () => studyLegend(view, true, false),
      draw() {
        return renderSurface(
          v.site,
          e,
          maps,
          view.edits,
          v.water,
          v.checks,
          v.probe,
          true,
          false,
          mode === "subsurface"
            ? slicePainter(view)
            : mode === "atlas"
              ? atlasPainter(view, false)
              : undefined,
        );
      },
    });
  };
  if (design)
    list.push({
      id: "design",
      title: "Map overlays",
      note: "Map references, relief and any visible design raster",
      legend: () => designLegend,
      draw: () => design,
    });
  if (e.cover.classes) add("cover", "Land cover", "WorldCover · mapped classification", "cover");
  if (e.cover.water?.length || e.cover.roads.length || e.cover.parking?.length)
    add(
      "surfaces",
      "Mapped surfaces",
      "Roads, water and parking. The example study also includes annotated features.",
      "land",
    );
  if (e.cover.canopy || e.lidar)
    add("canopy", "Tree canopy", e.lidar ? "LiDAR height above ground" : "Mapped canopy height", "land");
  if (e.soils.units.length) {
    add("soil", "Soil drainage groups", "Mapped hydrologic group. Field conditions can vary.", "soil");
    add(
      "subsurface",
      "Soil section footprint",
      "Current Subsurface selection, projected onto the surface. Section endpoints and logs are included.",
      "subsurface",
    );
  }
  if (e.soils.zones.length) add("flood", "Flood zones", "Flood screening. Confirm local coverage.", "land");
  if (e.geology?.units.length)
    add("geology", "Geologic units", "Generalized surface geology. Contacts are approximate.", "geology");
  if (e.terrain) {
    add("landforms", "Landforms", "Classified from local relief", "landforms");
    add(
      "wetness",
      "Terrain wetness",
      "Derived from slope and upslope contributing area.",
      "wetness",
    );
  }
  if (e.points) add("cloud", "LiDAR returns", "Point classes flattened to the ground", "cloud");
  if (e.photo) add("index", "Vegetation index", "Near-infrared and red image comparison", "index");
  if (e.inference) add("ai", "Image AI", "Local model · inferred classes", "ai");
  if (e.online) add("online", "Image review", "Selected review window · model interpretation", "online");
  for (const layer of Object.values(a.layers)) {
    const frame = frameFor(a, layer.id);
    if (layer.scope !== "study" || !frame?.grid) continue;
    add(
      layer.id,
      "Atlas · " + (short[layer.id] || sources[layer.id]?.name || layer.id),
      frame.date + " · " + layer.evidence + " · " + layer.credit,
      "atlas",
    );
  }
  return list;
}
export function chooseLayers(layers: ARLayer[], enabled: Set<string>, selected: string) {
  return layers
    .filter((l) => enabled.has(l.id))
    .map((l) =>
      l.paths.some((p) => p.id === selected)
        ? {
            ...l,
            paths: l.paths.slice().sort((a, b) => Number(b.id === selected) - Number(a.id === selected)),
          }
        : l,
    );
}
