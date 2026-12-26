import { atlasPainter } from "./atlas-paint.ts";
import { frameFor, short, sources } from "./atlas.ts";
import { slicePainter } from "./subsurface-section.ts";
import { defaults, renderSurface, type Mode } from "./paint.ts";
import { emptyEdits, groups, coverColors, coverNames } from "./model.ts";
import { landformColors, landforms, wetnessLegend } from "./terrain-model.ts";
import type { ViewState } from "./view.ts";
import type { ARLayer } from "./ar-contract.ts";

type Key = { label: string; color: string };
export interface Surface {
  id: string;
  title: string;
  note: string;
  legend?: Key[];
  draw: () => HTMLCanvasElement;
}
export function imageAsset(v: ViewState, key: "aerial" | "hillshade" | "slope") {
  if (!v.site.dataset && key !== "aerial") return;
  const file = v.site.dataset?.aerial;
  if (key === "aerial" && file)
    return (
      (window as Window & { LandformAerialTextures?: Record<string, string> }).LandformAerialTextures?.[
        file
      ] ?? file
    );
  return document.querySelector('#map [data-layer="' + key + '"] image')?.getAttribute("href") ?? undefined;
}
export function readImage(src: string) {
  const img = new Image();
  img.src = src;
  return img.decode().then(() => img);
}
export function surfaceChoices(v: ViewState, design?: HTMLCanvasElement | null) {
  const { data: e, atlas: a } = v;
  const list: Surface[] = [];
  const add = (id: string, title: string, note: string, mode: Mode, legend?: Key[]) => {
    list.push({
      id,
      title,
      note,
      legend,
      draw() {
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
        const view = { ...v, maps, atlas };
        return renderSurface(
          v.site,
          e,
          maps,
          emptyEdits(),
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
      draw: () => design,
    });
  if (e.cover.classes)
    add(
      "cover",
      "Land cover",
      "WorldCover · mapped classification",
      "cover",
      Object.entries(coverColors).map(([id, color]) => ({ color, label: coverNames[+id] })),
    );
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
    add(
      "soil",
      "Soil drainage groups",
      "Mapped hydrologic group. Field conditions can vary.",
      "soil",
      Object.entries(groups).map(([label, color]) => ({ label, color })),
    );
    add(
      "subsurface",
      "Soil section footprint",
      "Current Subsurface selection, projected onto the surface. Section endpoints and logs are included.",
      "subsurface",
    );
  }
  if (e.soils.zones.length) add("flood", "Flood zones", "Mapped flood screening", "land");
  if (e.geology?.units.length)
    add(
      "geology",
      "Geologic units",
      "Generalized surface geology. Contacts are approximate.",
      "geology",
      e.geology.units.slice(0, 6).map((u) => ({ color: u.color, label: u.name })),
    );
  if (e.terrain) {
    add(
      "landforms",
      "Landforms",
      "Classified from local relief",
      "landforms",
      Object.entries(landformColors).map(([id, color]) => ({ color, label: landforms[+id] })),
    );
    add(
      "wetness",
      "Terrain wetness",
      "Relative accumulation from terrain. Rainfall and water depths are unknown.",
      "wetness",
      [...wetnessLegend],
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
      frame.grid.legend,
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
