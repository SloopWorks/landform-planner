import type { LegendItem, LegendSection } from "./legend.ts";
import type { ViewState } from "./view.ts";
import type { Grid, Scene } from "./types.ts";
import { coverColors, coverNames, imageNames, labels, patchColors, type Patch } from "./model.ts";
import { canopy, canopyBands, canopyFloor, marks, mappedColors, otherReturn, returnColors } from "./paint.ts";
import { otherReturnTint, returnTints } from "./scene.ts";
import { landformColors, landforms, wetnessLegend } from "./terrain-model.ts";
import { vegetationLegend } from "./spectral.ts";
import { atlasLegend } from "./legend-study-atlas.ts";
import { bands, groundwaterLegend, soilLegend, subsurfaceLegend } from "./legend-study-ground.ts";

export interface StudyDisplay {
  xray?: boolean;
  slice?: boolean;
  empty?: boolean;
  scene?: Scene;
}

interface LegendOptions extends StudyDisplay {
  print?: boolean;
  showFlow?: boolean;
  imageHits?: boolean;
}

const categories = new WeakMap<Grid, Set<number>>();
function classes(grid: Grid, colors: Record<number, string>, names: Record<number, string>) {
  const seen = categories.get(grid) ?? new Set(grid.values);
  categories.set(grid, seen);
  return Object.entries(colors)
    .filter(([key]) => seen.has(+key))
    .map(([key, color]) => ({
      label: names[+key],
      color,
    }));
}

function lidar(v: ViewState, flat: boolean): LegendSection {
  // The supplied survey has its own class 13 and vegetation thresholds.
  // https://www.fisheries.noaa.gov/inport/item/62362
  const nc = v.data.cover.sources.some((s) => s.url === "https://www.fisheries.noaa.gov/inport/item/62362");
  const heights = (name: string, low: number, high: number) =>
    nc ? name + " · " + v.u.format(low, "ft", 2) + "–" + v.u.format(high, "ft", 2) : name;
  const names: Record<number, string> = {
    2: "Ground",
    3: heights("Low vegetation", 0.5, 3),
    4: heights("Medium vegetation", 3, 10),
    5: heights("High vegetation", 10, 220),
    6: "Building",
    13: nc ? "State road" : "Class 13",
  };
  const css = (tint: number[]) => "rgb(" + tint.map((n) => Math.round(n * 255)).join(",") + ")";
  const items = Object.entries(names).map(([id, label]): LegendItem => ({
    label,
    color: flat ? returnColors[+id] : css(returnTints[+id]),
    symbol: "point",
  }));
  items.push({
    label: "Other or unclassified",
    color: flat ? otherReturn : css(otherReturnTint),
    symbol: "point",
  });
  return {
    id: "cloud",
    title: "LiDAR returns",
    items,
    note: "Sampled points. Classes can overlap in plan view.",
  };
}

function primary(v: ViewState, flat: boolean, showProbe: boolean, options: LegendOptions): LegendSection[] {
  const { maps: l, data: e } = v;
  const xray = !flat && !!options.xray;
  switch (l.mode) {
    case "atlas":
      return atlasLegend(v, showProbe, xray);
    case "subsurface":
      return subsurfaceLegend(v, flat, options);
    case "groundwater":
      return groundwaterLegend(v, flat, options.print, options.scene?.groundwater);
    case "soil":
      return e.soils.units.length ? [soilLegend(v)] : [];
    case "cover":
      return e.cover.classes
        ? [
            {
              id: "cover",
              title: "Mapped land cover",
              items: classes(e.cover.classes, coverColors, coverNames),
              note: "ESA WorldCover 2021. Unclassified cells show through.",
            },
          ]
        : [];
    case "cloud":
      return !xray && e.points?.length ? [lidar(v, flat)] : [];
    case "index":
      return e.photo
        ? [
            {
              id: "index",
              title: "Relative greenness · uncalibrated",
              items: bands(
                vegetationLegend.slice(0, -1).map(([n]) => n),
                vegetationLegend.map(([, color]) => color),
              ),
              note: "Near-infrared and red image intensities. Missing or possibly clipped samples stay blank.",
            },
          ]
        : [];
    case "landforms":
      return e.terrain
        ? [
            {
              id: "landforms",
              title: "Landforms",
              items: classes(e.terrain.landform, landformColors, landforms),
              note: "Derived from relative relief. Missing terrain or neighbors can leave gaps.",
            },
          ]
        : [];
    case "wetness":
      return e.terrain
        ? [
            {
              id: "wetness",
              title: "Terrain wetness index",
              items: wetnessLegend,
              note: "Higher values suggest more accumulation. Soil moisture and water depth remain unknown.",
            },
          ]
        : [];
    case "geology": {
      if (!e.geology?.units.length) return [];
      const units = new Map<string, LegendItem>();
      for (const { color, name } of e.geology.units) units.set(color + name, { label: name, color });
      const items = [...units.values()];
      const repeats = new Set(items.map((unit) => unit.color)).size < items.length;
      return [
        {
          id: "geology",
          title: "Geologic units",
          items,
          note:
            "Mapped surface units. Contacts are approximate." +
            (repeats ? " Some colors repeat. Check the probe for the unit." : ""),
        },
      ];
    }
    case "online":
    case "ai": {
      const online = l.mode === "online" ? e.online : undefined;
      const prediction = l.mode === "ai" ? e.inference : online?.refined;
      if (!prediction) return [];
      const items: LegendItem[] =
        l.suggestions !== false ? classes(prediction.classes, coverColors, imageNames) : [];
      if (online) {
        items.push({
          label: "Review window",
          color: marks.review,
          symbol: "dash",
        });
        if (online.points.length && (flat || (!xray && options.scene?.onPick)))
          items.push({
            label: "Numbered field check",
            color: flat ? marks.reviewPoint : "#ffca57",
            symbol: "point",
          });
      }
      return items.length
        ? [
            {
              id: l.mode,
              title: online ? "Image review" : "Image AI",
              items,
              note:
                l.suggestions !== false
                  ? "Inferred cover. Untinted cells carry no suggestion."
                  : (l.analysisPhoto ? "Analysis image. " : "") + "Predicted cover is hidden.",
            },
          ]
        : [];
    }
    case "water":
    case "passes":
    case "land":
      return [];
  }
}

function patchItems(patches: Patch[]) {
  return [...new Set(patches.map((p) => p.kind))].map((kind) => ({
    label: labels[kind],
    color: patchColors[kind],
  }));
}

function overlays(v: ViewState, flat: boolean, xray = false): LegendSection[] {
  const { data: e, maps: l, edits, u } = v;
  const { cover } = e;
  const result: LegendSection[] = [];
  const trees = canopy(e, l);
  const objects = flat || (!xray && !["cloud", "subsurface", "groundwater"].includes(l.mode));
  if (objects && l.trees && trees) {
    const limit = u.format(canopyBands.splitFt, "ft", 2);
    result.push({
      id: "canopy",
      title: trees === e.lidar ? "LiDAR canopy" : "Modeled canopy",
      items: flat
        ? [
            {
              color: canopyBands.lower,
              label: u.format(canopyFloor(e, l), "ft", 2) + "–" + limit,
            },
            { color: canopyBands.upper, label: ">" + limit },
          ]
        : [
            {
              color: "#537240",
              label: "Representative crown",
              symbol: "point",
            },
          ],
      note:
        (flat
          ? "Height above ground. Lower values and gaps show through."
          : "Crown size reflects height. Green shades vary for display.") +
        (l.match && (l.mode === "ai" ? e.inference : l.mode === "online" && e.online)
          ? " Image-supported crowns only."
          : ""),
    });
  }
  const features: LegendItem[] = [];
  if (objects && l.roofs && cover.buildings.length) {
    if (flat) features.push({ label: "Building footprint", color: marks.roof });
    else {
      const model = cover.buildings.filter((b) => b.heightFt != null && b.heightFt > 0);
      if (model.some((b) => b.estimated))
        features.push({
          label: "Building · estimated height",
          color: "#d4dbdb",
        });
      if (model.some((b) => !b.estimated))
        features.push({
          label: "Building · reported height",
          color: "#fff2c9",
        });
    }
  }
  if (l.surfaces) {
    if (cover.roads.length)
      features.push({
        label: "Road axis",
        color: mappedColors.road,
        symbol: "dash",
      });
    if (cover.parking?.length) features.push({ label: "Parking", color: mappedColors.parking });
    if (cover.water?.length) features.push({ label: "Water", color: mappedColors.water });
  }
  if (features.length) result.push({ id: "surfaces", title: "Mapped features", items: features });
  if (l.flood && e.soils.zones.length) {
    const model = e.soils.zones.some((z) => z.zone === "Modeled river flood");
    result.push({
      id: "flood",
      title: "Flood screening",
      items: [
        {
          label: model ? "Modeled river flood" : "Mapped flood zones",
          color: mappedColors.flood,
        },
      ],
      note: "Verify local flood maps. An uncolored area may lack coverage.",
    });
  }
  const examples = patchItems(
    e.examples.filter((p) => l.surfaces || ((l.checks || l.flow) && p.kind === "water")),
  );
  if (examples.length)
    result.push({
      id: "examples",
      title: "Photo interpretations",
      items: examples,
    });
  const annotations: LegendItem[] = patchItems(edits.patches);
  if (edits.field)
    annotations.push({
      label: "Working field",
      symbol: "line",
      color: marks.field,
    });
  if (edits.marks.length)
    annotations.push({
      label: "Field observation",
      symbol: "point",
      color: marks.mark,
    });
  if (annotations.length) result.push({ id: "edits", title: "User annotations", items: annotations });
  return result;
}

// Supply the cached image-crossing result rather than rerunning the model on
// every redraw. AR paints an isolated surface without the atlas probe.
export function studyLegend(
  v: ViewState,
  flat = true,
  showProbe = true,
  options: LegendOptions = {},
): LegendSection[] {
  const slice = !flat && v.maps.mode === "subsurface" && options.slice !== false;
  if (slice && options.empty) return [];
  const result = primary(v, flat, showProbe, options);
  // A depth cap replaces the ground texture. A level cap retains the
  // uncut terrain below the plane, and surface mode retains the entire top.
  if (slice && v.sub.mode === "depth") return result;
  result.push(...overlays(v, flat, options.xray));
  const { maps: l, checks, data: e, u } = v;
  const items: LegendItem[] = [];
  if (l.checks && checks.results.some((r) => r.issues.length))
    items.push({ label: "Blocked section", color: marks.issue, symbol: "line" });
  if ((l.flow ? options.showFlow && !slice : l.checks) && checks.checks.length)
    items.push({
      label: "Modeled crossing to check",
      color: !l.flow || options.print ? marks.staticCheck : marks.check,
      symbol: "point",
    });
  if (!slice && l.flow && options.showFlow && options.imageHits)
    items.push({
      label: "Inferred built-up crossing",
      color: options.print ? marks.staticHit : marks.imageHit,
      symbol: "point",
    });
  if (l.reference && e.reference)
    items.push({
      label: u.format(924, "ft", 2) + " field contour",
      color: marks.reference,
      symbol: "line",
    });
  if (l.trace) items.push({ label: "Profile transect", color: marks.trace, symbol: "dash" });
  if (items.length)
    result.push({
      id: "line-checks",
      title: "Field checks and profiles",
      items,
    });
  return result;
}
