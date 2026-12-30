import proj4 from "proj4";
import { centers, type ProjectionJob } from "./imagery-projection.ts";

// One fixed computation. Only WGS84 UTM frames arrive here. Match the
// longitude normalization in makeArea, including across the antimeridian.
self.onmessage = async ({ data }: MessageEvent<ProjectionJob>) => {
  const projection = proj4("EPSG:4326", "EPSG:" + data.epsg);
  const points = await centers(data, (x, y) => {
    const [lng, lat] = projection.inverse([x, y]);
    return [((lng + 180) % 360 + 360) % 360 - 180, lat];
  });
  self.postMessage(points, { transfer: [points.buffer] });
};
