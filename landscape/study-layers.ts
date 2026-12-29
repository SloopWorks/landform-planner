import type { ARLayer } from "./ar-contract.ts";
import type { StudyCrop } from "./study-table.ts";

// arLayers already clips paths against survey gaps and the study boundary.
// Respect segment breaks and draw symbols at fixed preview-pixel size.
export function paintStudyLayer(ctx: CanvasRenderingContext2D, box: StudyCrop, layer: ARLayer) {
  const east = (x: number) => ((x - box.left) * box.columns) / box.width;
  const south = (y: number) => ((y - box.top) * box.rows) / box.height;
  ctx.save();
  ctx.resetTransform();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const path of layer.paths) {
    ctx.beginPath();
    for (const [i, [x, y]] of path.points.entries()) {
      if (!i) ctx.moveTo(east(x), south(y));
      else ctx.lineTo(east(x), south(y));
    }
    ctx.strokeStyle = "#102b33";
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = path.color ?? layer.color;
    ctx.stroke();
  }
  for (const pin of layer.pins) {
    ctx.beginPath();
    ctx.arc(east(pin.point[0]), south(pin.point[1]), 5, 0, Math.PI * 2);
    ctx.fillStyle = pin.color ?? layer.color;
    ctx.fill();
    ctx.strokeStyle = "#102b33";
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.restore();
}
