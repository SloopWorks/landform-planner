import { writeArrayBuffer } from "geotiff";

/** Tiny, uncompressed, north-up PixelIsArea tile for a synthetic study. */
export function syntheticOrtho(
  site,
  {
    width = 32,
    height = 32,
    channels = 3,
    extent = site.dataset.live ? site.dataset.referenceFrame : site.dataset.extent,
    pixel = (x, y) => (((x >> 3) + (y >> 3)) % 2 ? [30, 90, 220] : [230, 50, 30]),
    tags = {},
  } = {},
) {
  const [west, south, east, north] = extent;
  const bytes = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) bytes.set(pixel(x, y), (x + width * y) * channels);
  return Buffer.from(
    writeArrayBuffer(bytes, {
      width,
      height,
      BitsPerSample: Array(channels).fill(8),
      SampleFormat: Array(channels).fill(1),
      SamplesPerPixel: channels,
      ExtraSamples: channels === 4 ? [2] : [],
      PhotometricInterpretation: 2,
      ModelPixelScale: [(east - west) / width, (north - south) / height, 0],
      ModelTiepoint: [0, 0, 0, west, north, 0],
      GTModelTypeGeoKey: 1,
      GTRasterTypeGeoKey: 1,
      ProjectedCSTypeGeoKey: Number(site.dataset.crs.slice(5)),
      ...tags,
    }),
  );
}
