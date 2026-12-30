import type { AtlasFeature, AtlasFrame, AtlasGrid } from "../shared/providers/atlas-contract.ts";
import { classify, frameFor, frames, proposed, type AtlasState } from "./atlas.ts";
import type { ViewState } from "./view.ts";
import { bounds } from "./model.ts";
import { paintCanopy } from "./atlas-canopy.ts";
import type { SlicePainter } from "./paint.ts";
import { atlasImagery, imageReview } from "./atlas-imagery.ts";
import { paintArea, paintImagery } from "./atlas-imagery-paint.ts";

const images = new WeakMap<AtlasGrid, HTMLCanvasElement>();
export const atlasInk = (c: string) => (/^#[0-9a-f]{6}$/i.test(c) ? c : "#328378");
// Both the canvas and its key need the stroke actually drawn over the dark casing.
export function featureInk(id: string, f: AtlasFeature) {
  return f.kind === "line" && id === "usgs3dhp" ? (f.dashed ? "#c6b0ff" : "#65ebff") : atlasInk(f.color);
}

interface AtlasPass {
  id: string;
  frame?: AtlasFrame;
  side?: "Left" | "Right";
}
export function atlasPasses(a: AtlasState, showProbe = true) {
  const imagery = showProbe && atlasImagery(a);
  const comparison = !imagery && a.visible.includes(a.id) ? frames(a)[a.pin] : undefined;
  const rank = (id: string) =>
    frameFor(a, id)?.grid
      ? 0
      : id === "usgs3dhp" || id === "ncstreams"
        ? 2
        : id === "barriers" || id === "crossings"
          ? 3
          : 1;
  const passes: AtlasPass[] = [];
  for (const id of [...a.visible].sort((x, y) => rank(x) - rank(y))) {
    if (imagery && frameFor(a, id)?.grid) continue;
    if (comparison && id === a.id) {
      if (a.split > 0) passes.push({ id, frame: comparison, side: "Left" });
      if (a.split < 100) passes.push({ id, frame: frameFor(a, id), side: "Right" });
    } else passes.push({ id, frame: frameFor(a, id) });
  }
  return { comparison, passes };
}

function raster(g: AtlasGrid) {
  const saved = images.get(g);
  if (saved) return saved;
  const image = document.createElement("canvas");
  image.width = g.columns;
  image.height = g.rows;
  const ctx = image.getContext("2d")!,
    data = ctx.createImageData(g.columns, g.rows);
  for (let i = 0; i < g.values.length; i++) {
    const key = classify(g, g.values[i]);
    if (!key) continue;
    const hex = parseInt(atlasInk(key.color).slice(1), 16);
    data.data.set([hex >> 16, (hex >> 8) & 255, hex & 255, 255], i * 4);
  }
  ctx.putImageData(data, 0, 0);
  images.set(g, image);
  return image;
}
export function atlasPainter(v: ViewState, showProbe = true): SlicePainter {
  const a = v.atlas,
    b = bounds(v.site.boundary),
    plan = proposed(v);
  return (c, flat, k) => {
    const opacity = a.opacity / 100;
    const draw = (f: AtlasFeature, id: string) => {
      c.save();
      c.globalAlpha = opacity;
      c.beginPath();
      for (const path of f.paths) {
        if (!path.length) continue;
        if (f.kind === "point") {
          c.moveTo(path[0][0] + 14 * k, path[0][1]);
          c.arc(...path[0], 14 * k, 0, 2 * Math.PI);
          continue;
        }
        c.moveTo(...path[0]);
        for (let i = 1; i < path.length; i++) c.lineTo(...path[i]);
        if (f.kind === "polygon") c.closePath();
      }
      const ink = atlasInk(f.color);
      if (f.kind !== "line") {
        c.fillStyle =
          ink +
          (f.kind === "point" ? "ff" : id === "parcels" || id === "csb" ? "19" : id === "nwi" ? "c6" : "77");
        c.fill("evenodd");
      }
      if (f.dashed) c.setLineDash([k * 17, k * 10]);
      const w = f.kind === "point" ? 6 : f.kind === "line" ? 7 : id === "nwi" ? 4 : 3;
      c.strokeStyle = "#112d32a8";
      c.lineWidth = (w + 4) * k;
      c.stroke();
      c.strokeStyle = f.kind === "point" ? "#fff5d2" : featureInk(id, f);
      c.lineWidth = w * k;
      c.stroke();
      c.restore();
    };
    const review = showProbe ? imageReview(a) : undefined;
    const split = b.left + (b.width * (review?.split ?? a.split)) / 100;
    function layer(id: string, frame?: AtlasFrame) {
      const g = frame?.grid;
      if (g) {
        c.save();
        c.imageSmoothingEnabled = false;
        c.globalAlpha = opacity;
        c.drawImage(raster(g), g.left, g.top, g.width, g.height);
        c.restore();
      }
      for (const f of frame?.features ?? a.layers[id]?.features ?? []) draw(f, id);
    }
    const { comparison, passes } = atlasPasses(a, showProbe);
    if (review) paintImagery(c, v, k);
    for (const { id, frame, side } of passes) {
      if (side) {
        c.save();
        c.beginPath();
        if (side === "Left") c.rect(b.left, b.top, split - b.left, b.height);
        else c.rect(split, b.top, b.width + b.left - split, b.height);
        c.clip();
      }
      layer(id, frame);
      if (side) c.restore();
    }
    c.save();
    if (showProbe && (review?.opacity ?? opacity)) paintArea(c, v, k);
    if (comparison || (review?.opacity && review.pin >= 0 && review.split > 0 && review.split < 100)) {
      c.lineWidth = 8 * k;
      c.strokeStyle = "#13332dcc";
      c.beginPath();
      c.moveTo(split, b.top);
      c.lineTo(split, b.top + b.height);
      c.stroke();
      c.lineWidth = 4 * k;
      c.strokeStyle = "#fffde9";
      c.stroke();
    }
    if (plan) paintCanopy(c, plan, k, flat);
    if (a.anchor && a.visible.includes("alphaearth")) {
      c.strokeStyle = "#401b68";
      c.lineWidth = 10 * k;
      c.strokeRect(a.anchor[0] - 17 * k, a.anchor[1] - 17 * k, 34 * k, 34 * k);
      c.strokeStyle = "#f8de57";
      c.lineWidth = 5 * k;
      c.strokeRect(a.anchor[0] - 17 * k, a.anchor[1] - 17 * k, 34 * k, 34 * k);
    }
    if (!showProbe) {
      c.restore();
      return;
    }
    c.beginPath();
    c.arc(...v.probe, k * 13, 0, Math.PI * 2);
    c.strokeStyle = "#113931";
    c.lineWidth = k * 10;
    c.stroke();
    c.strokeStyle = "#fffdf0";
    c.lineWidth = k * 5;
    c.stroke();
    c.restore();
  };
}
