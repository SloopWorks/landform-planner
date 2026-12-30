// The visual and SCL readers accept only unsigned byte samples. Support
// both the STAC raster extension and the core 1.1 band spelling. Each
// product can carry one common fill value, separate from the other's.
export function isByteFill(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

type Fields = Record<string, unknown>;

// undefined means undeclared. null means an unsupported or conflicting
// claim. Do not silently turn the latter into ordinary image samples.
export function sentinelFill(fields: Fields, asset: Fields, channels: 1 | 3) {
  let fill: number | undefined;
  function accept(source: Fields) {
    for (const key of ["data_type", "raster:data_type"]) {
      if (source[key] !== undefined && source[key] !== "uint8") return false;
    }
    for (const key of ["nodata", "raster:nodata"]) {
      const value = source[key];
      if (value === undefined) continue;
      if (!isByteFill(value) || (fill !== undefined && fill !== value)) return false;
      fill = value;
    }
    return true;
  }
  for (const source of [fields, asset]) {
    if (!accept(source)) return null;
    for (const key of ["raster:bands", "bands"]) {
      const bands = source[key];
      if (bands === undefined) continue;
      if (!Array.isArray(bands) || (bands.length !== 1 && bands.length !== channels)) return null;
      for (const band of bands) {
        if (!band || typeof band !== "object" || Array.isArray(band) || !accept(band)) return null;
      }
    }
  }
  return fill;
}
