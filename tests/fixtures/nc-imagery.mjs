import { writeArrayBuffer } from "geotiff";

// The GeoTIFF writer has no alias for CoordinateEpochGeoKey.
export function epochTags(epsg, epoch) {
  if (epoch == null) return {};
  return {
    GeoKeyDirectory: [1, 1, 1, 4, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg, 5120, 34736, 1, 0],
    GeoDoubleParams: [epoch],
  };
}

// Synthetic NC OneMap only. Both the discovery query and the pinned recheck
// use precisely the same geometry unless a test intentionally changes a tile.
export function ncProvider(options = {}) {
  const calls = [];
  const provider = async (input, init) => {
    const url = new URL(input);
    if (
      url.host !== "services.nconemap.gov" ||
      !/\/Orthoimagery_20242027_analysis\/ImageServer\/(query|exportImage)$/.test(url.pathname)
    )
      throw Error("Unexpected recipient");
    calls.push(url);
    if (options.reply) {
      const response = await options.reply(url, calls.length, init);
      if (response) return response;
    }
    const params = url.searchParams;
    if (url.pathname.endsWith("/query")) {
      const { xmin, ymin, xmax, ymax } = JSON.parse(params.get("geometry"));
      const mid = (xmin + xmax) / 2;
      const row = (id, left, right, day) => ({
        attributes: {
          objectid: id,
          category: 1,
          date: Date.UTC(2025, 0, 1),
          lowps: 0.5,
          name: "OF6i0_37_000_" + id + "_202502" + day + "_0010R0",
        },
        geometry: {
          rings: [
            [
              [left, ymin],
              [left, ymax],
              [right, ymax],
              [right, ymin],
              [left, ymin],
            ],
          ],
        },
      });
      const data = {
        spatialReference: { wkid: +params.get("outSR") },
        features: [row(301, xmin, mid, 28), row(302, mid + (options.gap ?? 0), xmax, options.day ?? 28)],
      };
      options.catalog?.(data, calls.length);
      return Response.json(data);
    }
    const [width, height] = params.get("size").split(",").map(Number);
    const [x, y, right, top] = params.get("bbox").split(",").map(Number);
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++)
      data.set(i % width < width / 2 ? [40, 55, 120, 160] : [120, 70, 30, 40], i * 4);
    options.pixels?.(data);
    return new Response(
      writeArrayBuffer(data, {
        width,
        height,
        BitsPerSample: [8, 8, 8, 8],
        SampleFormat: [1, 1, 1, 1],
        SamplesPerPixel: 4,
        PhotometricInterpretation: 2,
        GTModelTypeGeoKey: 1,
        GTRasterTypeGeoKey: 1,
        ProjectedCSTypeGeoKey: +params.get("imageSR"),
        ModelTiepoint: [0, 0, 0, x + (options.shift ?? 0), top, 0],
        ModelPixelScale: [(right - x) / width, (top - y) / height, 0],
        ...options.tags,
      }),
      { headers: { "content-type": "image/tiff" } },
    );
  };
  return { calls, provider };
}
