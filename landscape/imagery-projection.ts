import proj4 from "proj4";
import type { ImageryFrame } from "../shared/evidence/imagery-grid.ts";
import type { XY } from "./types.ts";
import { workSlice } from "./cover-work.ts";

type Locate = (x: number, y: number) => XY;
export type ProjectionJob = ImageryFrame & { target: number };

// Identity sampling never makes a geographic round trip. This also leaves
// samples on a half-open cell boundary on exactly the same side of the line.
export async function centers(grid: ProjectionJob, locate: Locate, signal?: AbortSignal) {
  const { west, north, east, south, target, columns, rows } = grid;
  const dx = (east - west) / columns, dy = (north - south) / rows;
  const points = new Float64Array(2 * columns * rows);
  const project = grid.epsg === target ? null : proj4("EPSG:4326", "EPSG:" + target);
  const pause = signal && workSlice(signal);
  for (let row = 0; row < rows; row++) {
    if (pause && row % 8 === 0) await pause();
    const y = north - (row + .5) * dy;
    for (let col = 0; col < columns; col++) {
      const x = west + (col + .5) * dx;
      const i = 2 * (row * columns + col);
      if (project) {
        const [u, v] = project.forward(locate(x, y));
        points[i] = u;
        points[i + 1] = v;
      } else {
        points[i] = x;
        points[i + 1] = y;
      }
    }
  }
  return points;
}

// Send only geometry to a short-lived same-origin worker. Release the
// projection and its scratch space as soon as the view is superseded.
async function background(grid: ProjectionJob, signal: AbortSignal) {
  const job = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
  const worker = new Worker("/imagery-projection.js");
  let cancel: (() => void) | undefined;
  try {
    return await new Promise<Float64Array>((resolve, reject) => {
      const failed = () => reject(Error("Projection interrupted."));
      cancel = failed;
      job.addEventListener("abort", failed, { once: true });
      worker.onerror = (event) => {
        event.preventDefault();
        failed();
      };
      worker.onmessageerror = failed;
      worker.onmessage = ({ data }) => {
        if (data instanceof Float64Array && data.length === grid.columns * grid.rows * 2) resolve(data);
        else failed();
      };
      worker.postMessage(grid);
    });
  } finally {
    if (cancel) job.removeEventListener("abort", cancel);
    worker.terminate();
  }
}

function utm(code: number) {
  return Number.isInteger(code) && ((code >= 32601 && code <= 32660) || (code >= 32701 && code <= 32760));
}

export async function projectedCenters(
  frame: ImageryFrame & { toGeographic: Locate }, target: number, columns: number, rows: number,
  signal = new AbortController().signal,
) {
  signal.throwIfAborted();
  const { west, north, east, south, epsg } = frame;
  const grid = { west, north, east, south, epsg, target, columns, rows };
  if (epsg !== target && columns * rows > 4096 && utm(epsg) && utm(target) && typeof Worker !== "undefined") {
    try {
      const points = await background(grid, signal);
      signal.throwIfAborted();
      return points;
    } catch {
      // A blocked or unavailable worker still permits cooperative local math.
      signal.throwIfAborted();
    }
  }
  return centers(grid, frame.toGeographic, signal);
}
