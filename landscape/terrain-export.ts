import { strToU8, Zip, ZipDeflate } from "fflate";
import { writeArrayBuffer } from "geotiff";
import { imageNames, type Dataset, type Evidence, type Site } from "./model.ts";
import { landforms } from "./terrain-model.ts";
import type { Grid } from "./types.ts";

type Survey = Dataset & {
  name?: string;
  elevationSource?: string;
  source?: { date?: string | null; link?: string };
};

function reference(d: Survey) {
  // Transou and ASCII grids retain native projected bounds. Live UTM and
  // polar frames store meters. The scene is always local feet east and south.
  const bounds = d.live ? d.referenceFrame : d.extent;
  const [west, south, east, north] = bounds ?? [0, 0, d.width, d.height];
  const sx = (east - west) / d.width,
    sy = (north - south) / d.height;
  if (![west, south, east, north, sx, sy].every(Number.isFinite) || sx <= 0 || sy <= 0)
    throw Error("Invalid source coordinates for GIS export.");
  const crs = bounds ? d.crs?.trim() || null : null;
  const code = Number(crs?.match(/^(?:EPSG\s*:\s*)?(\d{4,5})$/i)?.[1]);
  const epsg = code > 0 && code < 32767 && ![4326, 4269, 4258].includes(code) ? code : null;
  const units =
    d.units ||
    (Math.abs(sx - 0.3048) < 1e-8
      ? "m"
      : Math.abs(sx - 1) < 1e-8
        ? "ft"
        : Math.abs(sx - 0.999998) < 1e-8
          ? "US survey foot"
          : null);
  return { crs, epsg, units, west, north, sx, sy };
}

type Band = [string, Grid, string, string];
function bands(e: Evidence): Band[] {
  const t = e.terrain,
    image = e.online?.refined;
  const layers: Band[] = [];
  if (t)
    layers.push(
      ["slopePct", t.slopePct, "%", "3 × 3 fitted grade"],
      ["aspectDeg", t.aspectDeg, "degrees", "Downslope clockwise from grid north"],
      ["roughnessFt", t.roughnessFt, "ft", "Vertical RMS residual of the fitted plane"],
      ["nearTpiFt", t.nearTpiFt, "ft", "Elevation minus local neighbor mean"],
      ["farTpiFt", t.farTpiFt, "ft", "Elevation minus broad neighbor mean"],
      ["landform", t.landform, "code", "Heuristic from two relief scales and grade"],
      [
        "areaFt2",
        t.areaFt2,
        "ft²",
        "Fractional contributing area including the cell, downhill multiple-flow routing",
      ],
      ["partial", t.partial, "flag", "1 if the contributing area reaches an edge or gap, otherwise 0"],
      ["wetness", t.wetness, "index", "ln(specific area in meters / grade). Terrain screening only."],
    );
  if (image)
    layers.push(
      [
        "classes",
        image.classes,
        "code",
        "Suggested cover in the current image window. Zero includes abstentions.",
      ],
      [
        "agreement",
        image.agreement,
        "fraction",
        "Local forest vote share, including abstentions. Uncalibrated.",
      ],
    );
  return layers;
}

export async function terrainArchive(site: Site, e: Evidence): Promise<Blob> {
  const d: Survey | undefined = site.dataset;
  const layers = bands(e);
  if (!d || !layers.length) throw Error("No terrain or image analysis to export.");
  const ref = reference(d);
  const t = e.terrain,
    image = e.online;
  const files: Record<string, object> = {};
  const chunks: BlobPart[] = [];
  const zip = new Zip((error, bytes) => {
    if (error) throw error;
    chunks.push(bytes);
  });
  function add(filename: string, bytes: Uint8Array) {
    const stream = new ZipDeflate(filename, { level: 1 });
    zip.add(stream);
    stream.push(bytes, true);
  }
  for (const [name, grid, unit, description] of layers) {
    const { columns, rows, values, left, top, width, height } = grid;
    if (
      !Number.isInteger(columns) ||
      !Number.isInteger(rows) ||
      Math.min(columns, rows) < 1 ||
      Math.max(columns, rows) > 4096 ||
      columns * rows > 1_300_000 ||
      ![left, top, width, height].every(Number.isFinite) ||
      width <= 0 ||
      height <= 0 ||
      !(values instanceof Float32Array || values instanceof Uint8Array) ||
      values.length !== columns * rows
    )
      throw Error("Invalid or oversized grid for GIS export.");
    // Keep the original registration of every band, including non-square
    // image pixels. Tiepoints are pixel edges, never pixel centers.
    const x = ref.west + left * ref.sx,
      y = ref.north - top * ref.sy;
    const dx = (width * ref.sx) / columns,
      dy = (height * ref.sy) / rows;
    const nodata = values instanceof Uint8Array ? "0" : "nan";
    const filename = name + ".tif";
    files[filename] = { unit, description, columns, rows, nodata, geoTransform: [x, dx, 0, y, 0, -dy] };
    // Explicit unknown engineering coordinates prevent a default WGS84 tag.
    const keys = ref.epsg
      ? { GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: ref.epsg }
      : {
          GTModelTypeGeoKey: 32767,
          ProjectedCSTypeGeoKey: 32767,
          GTCitationGeoKey: "Local engineering coordinates",
        };
    const data = writeArrayBuffer(values, {
      width: columns,
      height: rows,
      GDAL_NODATA: nodata,
      ModelPixelScale: [dx, dy, 0],
      ModelTiepoint: [0, 0, 0, x, y, 0],
      GTRasterTypeGeoKey: 1,
      ...keys,
    });
    add(filename, new Uint8Array(data));
    // Compress one band at a time. Let the map repaint between files.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  const metadata = {
    format: "Landform Planner GIS grids v1",
    created: new Date().toISOString(),
    study: site.name,
    terrainBasis: d.proposedGrade ? "Proposed grade over source terrain" : "Source terrain",
    coordinates: {
      ...ref,
      registration: "PixelIsArea. GeoTransform starts at the northwest corner. Rows run south.",
      note: ref.epsg
        ? "Projected source coordinates."
        : "No EPSG tag. Confirm the source CRS before overlaying with other surveys.",
    },
    elevation: {
      name: d.source?.name || d.name || null,
      link: d.source?.link || d.elevationSource || null,
      date: d.source?.date || null,
      type: d.source?.class || null,
      verticalDatum: d.verticalDatum || d.source?.verticalDatum || null,
      gridSpacingFt: d.spacing,
    },
    terrain: t && {
      sourceSpacingFt: t.sourceSpacingFt,
      spacingFt: t.spacingFt,
      nearRadiusFt: t.nearRadiusFt,
      farRadiusFt: t.farRadiusFt,
      landforms,
      notes: t.notes,
    },
    image: image && {
      kind: image.kind,
      source: image.source,
      engine: image.report.engine,
      model: image.report.model,
      created: image.report.created,
      digest: image.report.digest,
      summary: image.refined.summary,
      coverNames: imageNames,
      trainingPixels: image.refined.trainingPixels,
      trainedCodes: image.refined.trainedCodes,
    },
    files,
  };
  add("metadata.json", strToU8(JSON.stringify(metadata, null, 2)));
  zip.end();
  return new Blob(chunks, { type: "application/zip" });
}

export async function exportTerrain(
  site: Site,
  e: Evidence,
  current: () => boolean = () => true,
): Promise<void> {
  const archive = await terrainArchive(site, e);
  if (!current()) return;
  const url = URL.createObjectURL(archive);
  const link = document.createElement("a");
  link.download = "landform-grids.zip";
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
