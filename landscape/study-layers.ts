import type { ARLayer } from "../shared/ar-contract.ts";
import type { StudyCrop } from "./study-table.ts";

// arLayers already clips paths against survey gaps and the study boundary.
// Respect segment breaks and draw symbols at fixed preview-pixel size.
export function paintStudyLayer(ctx: CanvasRenderingContext2D, box: StudyCrop, layer: ARLayer) {
  const east = (x: number) => ((x - box.left) * box.columns) / box.width;
  const south = (y: number) => ((y - box.top) * box.rows) / box.height;
  // A shared note can use any profile color against any aerial texture.
  // A dark edge and light separator keep it legible when viewed obliquely.
  const shared = layer.id === "shared-marks";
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
    ctx.lineWidth = shared ? 10 : 4;
    ctx.stroke();
    if (shared) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 8;
      ctx.stroke();
    }
    ctx.lineWidth = shared ? 4 : 2;
    ctx.strokeStyle = path.color ?? layer.color;
    ctx.stroke();
  }
  for (const pin of layer.pins) {
    ctx.beginPath();
    ctx.arc(east(pin.point[0]), south(pin.point[1]), shared ? 10 : 5, 0, Math.PI * 2);
    ctx.fillStyle = pin.color ?? layer.color;
    ctx.fill();
    ctx.strokeStyle = "#102b33";
    ctx.lineWidth = shared ? 6 : 2;
    ctx.stroke();
    if (shared) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(east(pin.point[0]), south(pin.point[1]), 2.5, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
    }
  }
  ctx.restore();
}
