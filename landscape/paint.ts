import { reviewTexture } from "./vision-inspect.ts";
import { landformColors, wetnessColor } from "./terrain-model.ts";
import { greenness, vegetationLegend } from "./spectral.ts";
import { matchingCrowns, imageCrossings } from "./review.ts";
import { coverColors, groups, patchColors } from "./model.ts";
import type { Site, Evidence, Edits } from "./model.ts";
import type { Grid, XY, Ring } from "./types.ts";
import type { Water, Assessment } from "./analysis.ts";
export type Mode =
  | "land"
  | "cover"
  | "soil"
  | "groundwater"
  | "subsurface"
  | "atlas"
  | "water"
  | "cloud"
  | "passes"
  | "ai"
  | "index"
  | "landforms"
  | "wetness"
  | "geology"
  | "online";
export interface Layers {
  mode: Mode;
  match: boolean;
  suggestions: boolean;
  analysisPhoto: boolean;
  trees: boolean;
  roofs: boolean;
  surfaces: boolean;
  flood: boolean;
  flow: boolean;
  trace: boolean;
  checks: boolean;
  chm: boolean;
  reference: boolean;
}
export const defaults = (): Layers => ({
  mode: "land",
  match: false,
  suggestions: true,
  analysisPhoto: false,
  trees: true,
  roofs: true,
  surfaces: false,
  flood: false,
  flow: false,
  trace: false,
  checks: false,
  chm: false,
  reference: false,
});
export const returnColors: Record<number, string> = {
  2: "#dda878",
  6: "#ffbd58",
  5: "#80e896",
  4: "#72c79e",
  3: "#b8da7f",
  13: "#bba9f4",
};
export const otherReturn = "#e6efe9";
export const canopyBands = { lower: "#477848", upper: "#204639", splitFt: 60 };
export const unknownGroup = "#8f9593";
export const mappedColors = {
  parking: "#b194c8",
  water: "#4487d8",
  road: "#344252",
  flood: "#7650bd",
};
export const marks = {
  field: "#fff88d",
  mark: "#fc9f3d",
  reference: "#94ffcb",
  trace: "#fff9dc",
  issue: "#ff503c",
  check: "#ffb51e",
  imageHit: "#ff62e0",
  staticCheck: "#ffce64",
  staticHit: "#ff8be9",
  review: "#fff9d3",
  reviewPoint: "#ffcc61",
  roof: "#ffefca",
};
export const canopyFloor = (e: Evidence, l: Layers) => (canopy(e, l) === e.lidar ? 10 : 5 / 0.3048);
export function canopy(e: Evidence, l: Layers) {
  return l.chm ? e.cover.canopy : (e.lidar ?? e.cover.canopy);
}
export function displayCanopy(e: Evidence, l: Layers) {
  const heights = canopy(e, l);
  const prediction = l.mode === "online" ? e.online?.refined : l.mode === "ai" ? e.inference : undefined;
  return heights && l.match && prediction ? matchingCrowns(heights, prediction.classes) : heights;
}
type Context = CanvasRenderingContext2D;
export type SlicePainter = (c: Context, flat: boolean, step: number) => void;
function path(ctx: Context, points: Ring, close = false) {
  if (points.length < 2) return;
  ctx.moveTo(...points[0]);
  for (let j = 1; j < points.length; j++) ctx.lineTo(...points[j]);
  if (close) ctx.closePath();
}
function polygon(ctx: Context, rings: Ring[], fill: string, line: string, w: number) {
  ctx.beginPath();
  for (const r of rings) path(ctx, r, true);
  ctx.fillStyle = fill;
  ctx.fill("evenodd");
  ctx.strokeStyle = line;
  ctx.lineWidth = w;
  ctx.stroke();
}
function fillGrid(ctx: Context, g: Grid, color: (v: number) => string | undefined) {
  const canvas = document.createElement("canvas");
  canvas.width = g.columns;
  canvas.height = g.rows;
  const c = canvas.getContext("2d")!;
  const image = c.createImageData(g.columns, g.rows);
  const pixels = new Uint32Array(image.data.buffer, image.data.byteOffset, g.columns * g.rows);
  // All grid ramps use #RRGGBB or #RRGGBBAA. Write the CSS bytes in order,
  // then read the same native word that will be copied into ImageData.
  const word = new Uint32Array(1);
  const bytes = new DataView(word.buffer);
  function pack(code: string | undefined) {
    if (!code) return 0;
    bytes.setUint32(0, Number.parseInt(code.slice(1) + (code.length === 7 ? "ff" : ""), 16));
    return word[0];
  }
  const { values } = g;
  if (values instanceof Uint8Array) {
    // A full-resolution cover map needs just one lookup per pixel.
    const palette = Uint32Array.from({ length: 256 }, (_, value) => pack(color(value)));
    for (let i = 0; i < values.length; i++) pixels[i] = palette[values[i]];
  } else {
    // Continuous grids have many distinct measurements but very few shades.
    const palette = new Map<string, number>();
    for (let i = 0; i < values.length; i++) {
      if (!Number.isFinite(values[i])) continue;
      const code = color(values[i]);
      if (!code) continue;
      let pixel = palette.get(code);
      if (pixel === undefined) {
        pixel = pack(code);
        palette.set(code, pixel);
      }
      pixels[i] = pixel;
    }
  }
  c.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(canvas, g.left, g.top, g.width, g.height);
  ctx.imageSmoothingEnabled = true;
}
function stroke(ctx: Context, r: Ring, c: string, w: number) {
  ctx.beginPath();
  path(ctx, r);
  ctx.strokeStyle = c;
  ctx.lineWidth = w;
  ctx.stroke();
}
function spot(ctx: Context, p: XY, c: string, w: number) {
  ctx.beginPath();
  ctx.arc(...p, w, 0, Math.PI * 2);
  ctx.fillStyle = c;
  ctx.fill();
  ctx.lineWidth = w / 3;
  ctx.strokeStyle = "#17392b";
  ctx.stroke();
}
export function renderSurface(
  site: Site,
  e: Evidence,
  l: Layers,
  edits: Edits,
  water: Water,
  assessment: Assessment,
  point: XY,
  flat: boolean,
  staticFlow = true,
  slice?: SlicePainter,
) {
  const width = site.dataset?.width ?? 1200,
    height = site.dataset?.height ?? 720;
  const size = 1750,
    step = Math.max(width, height) / size;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width / step));
  canvas.height = Math.max(1, Math.round(height / step));
  const c = canvas.getContext("2d")!;
  c.scale(canvas.width / width, canvas.height / height);
  c.lineJoin = "round";
  c.lineCap = "round";
  c.beginPath();
  path(c, site.boundary, true);
  c.clip();
  const { cover, soils } = e;
  if (l.mode === "cover" && cover.classes)
    fillGrid(c, cover.classes, (v) => (coverColors[v] ? coverColors[v] + "c2" : undefined));
  if (l.mode === "index" && e.photo)
    fillGrid(c, greenness(e.photo), (v) => {
      const color = vegetationLegend.find(([limit]) => v < limit)?.[1];
      return color ? color + "dc" : undefined;
    });
  if (l.mode === "landforms" && e.terrain)
    fillGrid(c, e.terrain.landform, (v) => (landformColors[v] ? landformColors[v] + "c0" : undefined));
  if (l.mode === "wetness" && e.terrain)
    fillGrid(c, e.terrain.wetness, (v) => {
      const color = wetnessColor(v);
      return color ? color + "d0" : undefined;
    });
  if (l.mode === "geology" && e.geology)
    for (const unit of e.geology.units) polygon(c, unit.rings, unit.color + "b0", "#513628", step * 1.6);
  const prediction = l.mode === "online" ? e.online?.refined : l.mode === "ai" ? e.inference : undefined;
  if (l.mode === "online" && e.online?.rgba) {
    // WebGL samples this same window separately at its full resolution.
    if (flat) {
      const tile = reviewTexture(e.online, l.analysisPhoto, l.suggestions);
      if (tile) {
        const { grid: g, pixels } = tile;
        const stamp = document.createElement("canvas");
        stamp.width = g.columns;
        stamp.height = g.rows;
        const raster = stamp.getContext("2d")!;
        const image = raster.createImageData(g.columns, g.rows);
        image.data.set(pixels);
        raster.putImageData(image, 0, 0);
        c.imageSmoothingEnabled = false;
        c.drawImage(stamp, g.left, g.top, g.width, g.height);
        c.imageSmoothingEnabled = true;
      }
    }
  } else if (prediction && l.suggestions !== false)
    fillGrid(c, prediction.classes, (v) => (coverColors[v] ? coverColors[v] + "d0" : undefined));
  if (l.mode === "soil")
    for (const u of soils.units)
      polygon(c, u.rings, (groups[u.hsg || ""] || unknownGroup) + "c0", "#493e2f9c", 1.6 * step);
  if (l.flood)
    for (const z of soils.zones) polygon(c, z.rings, mappedColors.flood + "69", "#673796", step * 2);
  if (l.surfaces) {
    for (const b of cover.parking || []) polygon(c, b, mappedColors.parking + "94", "#694569", 1.7 * step);
    for (const b of cover.water || []) polygon(c, b, mappedColors.water + "9e", "#cfecff", 2 * step);
    for (const road of cover.roads) {
      stroke(c, road.points, mappedColors.road, 4 * step);
      c.setLineDash([7 * step, 4 * step]);
      stroke(c, road.points, "#ffefe1", 1.7 * step);
      c.setLineDash([]);
    }
  }
  if (l.surfaces || l.checks || l.flow)
    for (const b of e.examples)
      if (l.surfaces || b.kind === "water")
        polygon(c, [b.ring], patchColors[b.kind] + "98", "#fff0b6", 2 * step);
  const trees = displayCanopy(e, l);
  if (flat && l.trees && trees) {
    // Matching creates a masked grid. Keep the threshold of its original source.
    const minHeight = canopyFloor(e, l);
    fillGrid(c, trees, (v) =>
      v >= minHeight
        ? v > canopyBands.splitFt
          ? canopyBands.upper + "c9"
          : canopyBands.lower + "a6"
        : undefined,
    );
  }
  if (l.roofs && flat)
    for (const b of cover.buildings) polygon(c, b.rings, marks.roof + "e6", "#674824", step * 1.6);
  if (l.mode === "cloud" && flat && e.points) {
    c.fillStyle = "#0d263ad9";
    c.fillRect(0, 0, width, height);
    for (let i = 0; i < e.points.length; i += 4) {
      c.fillStyle = returnColors[e.points[i + 3]] || otherReturn;
      c.fillRect(e.points[i], e.points[i + 1], step * 3, step * 3);
    }
  }
  if (l.flow && staticFlow) {
    c.beginPath();
    for (const f of water.links) {
      c.moveTo(...f.a);
      c.lineTo(...f.b);
    }
    c.strokeStyle = "#134275c4";
    c.lineWidth = step * 6;
    c.stroke();
    c.strokeStyle = "#62dcff";
    c.lineWidth = step * 3.4;
    c.stroke();
  }
  if (edits.field) polygon(c, [edits.field], "#9cd67927", marks.field, step * 5);
  for (const p of edits.patches) polygon(c, [p.ring], patchColors[p.kind] + "a6", "#fff6d7", step * 2.5);
  if (l.checks) {
    for (const r of assessment.results) for (const issue of r.issues) stroke(c, issue, marks.issue, step * 9);
  }
  if (l.flow ? staticFlow : l.checks)
    for (const hit of assessment.checks) spot(c, hit.point, marks.staticCheck, step * 6);
  if (l.flow && staticFlow && (l.mode === "ai" || l.mode === "online" || l.mode === "water"))
    for (const hit of imageCrossings(e, water, l.mode)) spot(c, hit.point, marks.staticHit, step * 9);
  if (l.reference && e.reference) {
    stroke(c, e.reference, "#164432", step * 10);
    stroke(c, e.reference, marks.reference, step * 6);
  }
  if (l.mode === "online" && e.online) {
    const g = e.online.refined.classes;
    c.strokeStyle = marks.review;
    c.lineWidth = step * 2;
    c.setLineDash([step * 7, step * 4]);
    c.strokeRect(g.left, g.top, g.width, g.height);
    c.setLineDash([]);
    if (flat)
      e.online.points.forEach((p, i) => {
        spot(c, p, marks.reviewPoint, step * 16);
        c.fillStyle = "#142d22";
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.font = "bold " + step * 21 + "px sans-serif";
        c.fillText(String(i + 1), ...p);
      });
  }
  if (l.mode === "subsurface" || l.mode === "atlas" || l.mode === "groundwater") slice?.(c, flat, step);
  if (l.trace) {
    c.setLineDash([12 * step, 6 * step]);
    stroke(
      c,
      [
        [0, point[1]],
        [width, point[1]],
      ],
      marks.trace,
      step * 3,
    );
    c.setLineDash([]);
  }
  for (const m of edits.marks) spot(c, m.point, marks.mark, step * 8);
  return canvas;
}
export function surfaceLayer(
  site: Site,
  e: Evidence,
  l: Layers,
  edits: Edits,
  water: Water,
  assessment: Assessment,
  point: XY,
  slice?: SlicePainter,
  preview = false,
) {
  // Animated water is a separate screen-space pass. Keep a static copy on the print sheet.
  let terrain: HTMLCanvasElement | undefined;
  const flat = (staticFlow: boolean) =>
    renderSurface(site, e, l, edits, water, assessment, point, true, staticFlow, slice);
  // Draw check points after the live water, in the map and scene's shared coordinates.
  const crossings = [];
  let imageHits = false;
  if (l.flow) {
    crossings.push({
      marker: true,
      points: assessment.checks.map((h) => h.point),
      width: 6,
      color: marks.check,
    });
    if (l.mode === "ai" || l.mode === "online" || l.mode === "water") {
      const points = imageCrossings(e, water, l.mode).map((h) => h.point);
      imageHits = points.length > 0;
      crossings.push({ marker: true, points, width: 9, color: marks.imageHit });
    }
  }
  let previewCanvas: HTMLCanvasElement | undefined;
  let print: string | undefined;
  let png: string | undefined, prev: HTMLCanvasElement | undefined, combined: HTMLCanvasElement;
  return {
    crossings,
    imageHits,
    map(svg: SVGElement, printFlow: boolean) {
      // During a drag keep the pixels in a canvas. The final image and the
      // independent print surface still work in an exported, script-free SVG.
      const live = preview && svg.id === "map" && !printFlow;
      const tag = live ? "foreignObject" : "image";
      let image = svg.querySelector<SVGElement>("[data-landscape]");
      if (image?.localName !== tag) {
        image?.remove();
        image = document.createElementNS("http://www.w3.org/2000/svg", tag);
        image.setAttribute("data-landscape", "");
        image.setAttribute("preserveAspectRatio", "none");
        image.setAttribute("pointer-events", "none");
        svg.insertBefore(
          image,
          svg.querySelector(
            '[data-layer="landmarks"],[data-layer="slope"],[data-layer="noData"],[data-layer="contours"],[data-plan-marks]',
          ),
        );
      }
      image.setAttribute("width", String(site.dataset?.width ?? 1200));
      image.setAttribute("height", String(site.dataset?.height ?? 720));
      if (live) {
        const canvas = (previewCanvas ??= flat(false));
        canvas.style.width = canvas.style.height = "100%";
        canvas.style.display = "block";
        if (image.firstChild !== canvas) image.replaceChildren(canvas);
        return;
      }
      const src =
        l.flow && printFlow ? (print ??= flat(true).toDataURL()) : (png ??= flat(false).toDataURL());
      if (image.getAttribute("href") !== src) image.setAttribute("href", src);
    },
    texture(base?: HTMLCanvasElement) {
      terrain ??= renderSurface(site, e, l, edits, water, assessment, point, false, false, slice);
      if (!base) return terrain;
      if (prev !== base) {
        prev = base;
        combined = document.createElement("canvas");
        combined.width = terrain.width;
        combined.height = terrain.height;
        const c = combined.getContext("2d")!;
        c.drawImage(base, 0, 0, terrain.width, terrain.height);
        c.drawImage(terrain, 0, 0);
      }
      return combined;
    },
  };
}
