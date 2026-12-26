"use strict";

window.LandformDEM = (() => {
  const sizeLimit = 20 * 1024 * 1024;
  const feetPerUnit = { m: 1 / .3048, ft: 1, "us-ft": (1200 / 3937) / .3048 };
  const headerKeys = new Set(["ncols", "nrows", "xllcorner", "yllcorner", "xllcenter", "yllcenter", "cellsize", "nodata_value"]);
  const numberToken = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  const noData = -32768;

  function parse(text, { horizontal, vertical, crs = "", datum = "", name }) {
    const horizontalScale = feetPerUnit[horizontal];
    const verticalScale = feetPerUnit[vertical];
    if (!horizontalScale || !verticalScale) throw new Error("Choose horizontal and elevation units.");
    if (text.length > sizeLimit) throw new Error("Use an elevation grid under 20 MB.");
    const tokens = text.trim().split(/\s+/);
    const header = new Map();
    let index = 0;
    while (index + 1 < tokens.length && headerKeys.has(tokens[index].toLowerCase())) {
      const key = tokens[index].toLowerCase();
      const token = tokens[index + 1];
      if (header.has(key) || !numberToken.test(token) || !Number.isFinite(Number(token))) {
        throw new Error("The ASCII grid header contains an invalid " + key + " value.");
      }
      header.set(key, Number(token));
      index += 2;
    }
    const columns = header.get("ncols");
    const rows = header.get("nrows");
    const cellSize = header.get("cellsize");
    const cornerX = header.get("xllcorner") ?? (header.get("xllcenter") - cellSize / 2);
    const cornerY = header.get("yllcorner") ?? (header.get("yllcenter") - cellSize / 2);
    const spacing = cellSize * horizontalScale;
    const width = columns * spacing;
    const height = rows * spacing;
    if (!Number.isInteger(columns) || !Number.isInteger(rows) || Math.min(columns, rows) < 2 || !Number.isFinite(spacing)
      || !Number.isFinite(cornerX) || !Number.isFinite(cornerY) || spacing <= 0) {
      throw new Error("The ASCII grid needs dimensions, square cells, and a lower-left origin.");
    }
    if (columns * rows > 1300000 || Math.max(width, height) > 25000 || Math.min(width, height) < 20) {
      throw new Error("Crop the grid to a property-sized area with up to 1.3 million cells and sides between 20 and 25,000 feet.");
    }
    if (tokens.length - index !== columns * rows) throw new Error("The elevation sample count does not match the grid dimensions.");
    if (/^(?:EPSG\s*:\s*)?(4326|4269|4258)$/i.test(crs.trim())) throw new Error("Reproject the grid to a local CRS with distance units first.");

    const elevations = new Float32Array(columns * rows);
    const missing = header.get("nodata_value") ?? -9999;
    let min = Infinity;
    let max = -Infinity;
    let count = 0;
    for (let cell = 0; cell < elevations.length; cell++) {
      const token = tokens[index + cell];
      const value = Number(token);
      if (!numberToken.test(token) || !Number.isFinite(value)) throw new Error("An elevation sample is invalid.");
      if (value === missing) {
        elevations[cell] = noData;
        continue;
      }
      const z = value * verticalScale;
      if (z < -2500 || z > 31000) throw new Error("An elevation is outside the supported land elevation range. Check elevation units and NoData.");
      elevations[cell] = z;
      min = Math.min(min, z);
      max = Math.max(max, z);
      count++;
    }
    if (count < 4) throw new Error("The grid needs at least four valid elevation cells.");
    const coverage = [[0, 0], [width, 0], [width, height], [0, height]];
    const margin = Math.min(15, .06 * Math.min(width, height));
    const studyArea = [[margin, margin], [width - margin, margin], [width - margin, height - margin], [margin, height - margin]];
    return {
      localImport: true,
      planningAllowed: spacing <= 3 / .3048,
      name,
      columns, rows, spacing, width, height, coverage, studyArea,
      crs: crs.trim(),
      verticalDatum: datum.trim(),
      extent: [cornerX, cornerY, cornerX + columns * cellSize, cornerY + rows * cellSize],
      noData, elevations, elevationOffset: 0, elevationScale: 1,
      minimumInterval: Math.max(5, (max - min) / 180),
      dataPercent: count / elevations.length * 100
    };
  }

  return { parse, sizeLimit };
})();
