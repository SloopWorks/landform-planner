// Published, openly reusable map services shared by the explorer and both atlas views.
const census = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer";
export const countyLayers = "show:1,3,5,7,9,11,13";
const worldcover = "https://titiler.terrascope.be/wms";
const roads = "https://ows.terrestris.de/osm/service";
const names = "https://carto.nationalmap.gov/arcgis/rest/services/geonames/MapServer";

export function wmsMapUrl(source, bbox, width, height) {
  const url = new URL(source.link);
  const params = {
    SERVICE: "WMS",
    VERSION: "1.3.0",
    REQUEST: "GetMap",
    LAYERS: source.wms,
    CRS: "EPSG:3857",
    STYLES: "",
    WIDTH: width,
    HEIGHT: height,
    BBOX: bbox,
    FORMAT: "image/png",
    TRANSPARENT: "TRUE",
  };
  if (source.time) params.TIME = source.time;
  url.search = new URLSearchParams(params);
  return url;
}

// The WMS providers accept Web Mercator. Reproject the returned pixels into
// the actual field CRS before distributing the same bitmap to the 2D and 3D views.
async function decodeMap(response) {
  const bitmap = await createImageBitmap(await response.blob());
  const warp = response.headers.get("X-Landform-Warp");
  if (!warp) return bitmap;
  try {
    const grid = JSON.parse(warp);
    const side = Math.sqrt(grid.length);
    if (!Number.isInteger(side) || side < 2 || side > 12) throw new Error("Invalid reference map transform.");
    const { width, height } = bitmap;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    const source = ctx.getImageData(0, 0, width, height);
    const output = ctx.createImageData(width, height);
    for (let y = 0; y < height; y++) {
      const row = ((y + 0.5) / height) * (side - 1);
      const top = Math.floor(row),
        v = row - top;
      for (let block = 0; block < side - 1; block++) {
        const k = top * side + block;
        const ax = (1 - v) * grid[k][0] + v * grid[k + side][0],
          ay = (1 - v) * grid[k][1] + v * grid[k + side][1];
        const bx = (1 - v) * grid[k + 1][0] + v * grid[k + side + 1][0],
          by = (1 - v) * grid[k + 1][1] + v * grid[k + side + 1][1];
        const start = Math.max(0, Math.ceil((block * width) / (side - 1) - 0.5));
        const end = Math.min(width, Math.ceil(((block + 1) * width) / (side - 1) - 0.5));
        for (let x = start; x < end; x++) {
          const t = ((x + 0.5) / width) * (side - 1) - block;
          const px = Math.min(width - 1, Math.max(0, Math.floor((ax + (bx - ax) * t) * width)));
          const py = Math.min(height - 1, Math.max(0, Math.floor((ay + (by - ay) * t) * height)));
          const to = (y * width + x) * 4,
            from = (py * width + px) * 4;
          for (let c = 0; c < 4; c++) output.data[to + c] = source.data[from + c];
        }
      }
    }
    ctx.putImageData(output, 0, 0);
    return await createImageBitmap(canvas);
  } finally {
    bitmap.close();
  }
}

export const referenceLayers = [
  {
    id: "satellite",
    enabled: true,
    label: "Sentinel-2 imagery · 2021 annual median",
    link: worldcover,
    about: "https://doi.org/10.71570/79k4-x482",
    wms: "esa-worldcover-s2rgbnir-10m-2021-v2_tcc",
    time: "2021-01-01",
    credit:
      "© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium · " +
      "Clipped and reprojected from https://doi.org/10.71570/79k4-x482 · CC BY 4.0 https://creativecommons.org/licenses/by/4.0/",
  },
  {
    id: "roads",
    label: "Roads and labels",
    link: roads,
    wms: "OSM-Overlay-WMS",
    credit: "© OpenStreetMap contributors · terrestris",
  },
  {
    id: "places",
    label: "U.S. geographic names",
    link: names,
    layers: "show:1,2,3,5,6,7",
    credit: "USGS Geographic Names Information System",
  },
  { id: "counties", label: "U.S. county lines", link: census, layers: countyLayers, credit: "U.S. Census Bureau · TIGERweb" },
].map((source) => ({
  ...source,
  decode: source.wms ? decodeMap : undefined,
  tiles: [
    source.wms
      ? wmsMapUrl(source, "{bbox-epsg-3857}", 256, 256).href.replace("%7Bbbox-epsg-3857%7D", "{bbox-epsg-3857}")
      : source.link +
        "/export?f=image&format=png32&transparent=true&bboxSR=3857&imageSR=3857&size=256,256&layers=" +
        source.layers +
        "&bbox={bbox-epsg-3857}",
  ],
}));

const usgs = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer";
for (const interval of [2, 5]) {
  const renderingRule = JSON.stringify({ rasterFunction: "Preset " + interval + "ft Contour Interval" });
  const tile =
    usgs +
    "/exportImage?f=image&format=png32&bboxSR=3857&imageSR=3857&size=256,256" +
    "&bbox={bbox-epsg-3857}&renderingRule=" +
    encodeURIComponent(renderingRule);
  referenceLayers.push({
    id: "us-contour-" + interval,
    label: "U.S. " + interval + " ft contours",
    credit: "USGS 3D Elevation Program",
    link: usgs,
    renderingRule,
    tiles: [tile],
  });
}

export function referenceImageUrl(id, dataset) {
  const layer = referenceLayers.find(l => l.id === id);
  if (!layer || !dataset || (id === "satellite" && !layer.enabled)) return null;
  const crs = /^EPSG\s*:\s*(\d+)$/i.exec(dataset.crs ?? "");
  const bbox = dataset.referenceFrame ?? dataset.extent;
  if (!crs || !Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite)) return null;
  const scale = 1024 / Math.max(dataset.width, dataset.height);
  const width = Math.max(1, Math.round(dataset.width * scale));
  const height = Math.max(1, Math.round(dataset.height * scale));
  return "/api/reference/" + id + "?" + new URLSearchParams({ epsg: crs[1], bbox: bbox.join(","), width, height });
}

// Coverage envelopes dispatch a query. Valid numeric samples and their file georeference
// determine actual coverage, including at national or state boundaries.
/** @type {Array<[string, string, number[], number, string, string, string, string, number?]>} */
const regionalCatalog = [
  [
    "ca",
    "NRCan CanElevation HRDEM",
    [-141, 41.6, -52, 84],
    2,
    "wcs11",
    "https://datacube.services.geo.ca/wrapper/ogc/elevation-hrdem-mosaic",
    "dtm",
    "Natural Resources Canada · Open Government Licence – Canada",
  ],
  [
    "fr",
    "IGN LiDAR HD",
    [-5.3, 41.2, 9.7, 51.2],
    0.5,
    "bil",
    "https://data.geopf.fr/wms-r",
    "IGNF_LIDAR-HD_MNT_ELEVATION.MIXED.WGS84G",
    "IGN · Licence Ouverte 2.0",
    2154,
  ],
  [
    "en",
    "Environment Agency Composite DTM",
    [-6.5, 49.8, 2, 56],
    1,
    "arcgis",
    "https://utility.arcgis.com/usrsvcs/servers/f9c4694d7d5140638536c4afe4119e6d/rest/services/LIDAR/LIDAR_Composite_1m_DTM/ImageServer",
    "",
    "© Environment Agency copyright and/or database right 2022 · OGL v3",
  ],
  [
    "ch",
    "swissALTI3D",
    [5.94, 45.8, 10.53, 47.82],
    2,
    "stac",
    "https://data.geo.admin.ch/api/stac/v0.9/search",
    "ch.swisstopo.swissalti3d",
    "© swisstopo",
    2056,
  ],
  [
    "nl",
    "AHN terrain",
    [3.2, 50.7, 7.3, 53.7],
    0.5,
    "wcs2",
    "https://service.pdok.nl/rws/ahn/wcs/v1_0",
    "dtm_05m",
    "Rijkswaterstaat · AHN (CC0)",
  ],
  [
    "be",
    "DHMV II terrain",
    [2.52, 50.68, 5.94, 51.52],
    1,
    "wcs1",
    "https://geo.api.vlaanderen.be/el-dtm/wcs",
    "EL.GridCoverage.DTM",
    "Digitaal Vlaanderen · DHMV II",
  ],
  [
    "no",
    "Kartverket national terrain model",
    [4.3, 57.8, 31.2, 71.3],
    1,
    "wcs1",
    "https://wcs.geonorge.no/skwms1/wcs.hoyde-dtm-nhm-25833",
    "nhm_dtm_topo_25833",
    "© Kartverket · CC BY 4.0",
  ],
  [
    "fi",
    "NLS Finland elevation model",
    [19, 59.7, 31.7, 70.2],
    2,
    "wcs1",
    "https://paituli.csc.fi/geoserver/paituli/wcs",
    "paituli:mml_dem_2m_2018",
    "National Land Survey of Finland · Elevation Model 2 m (2018) · CC BY 4.0 · CSC Paituli",
  ],
  [
    "cz",
    "ČÚZK DMR 5G",
    [12, 48.5, 18.9, 51.1],
    2,
    "arcgis",
    "https://ags.cuzk.cz/arcgis2/rest/services/dmr5g/ImageServer",
    "",
    "ČÚZK · DMR 5G",
  ],
  [
    "at-st",
    "Styria ALS DGM",
    [13.5, 46.58, 16.2, 47.83],
    0.5,
    "arcgis",
    "https://gis.stmk.gv.at/image/rest/services/OGD_Hoehen/ALS_Hoehen_aktuell_DGM_UTM33N_32633/ImageServer",
    "",
    "Land Steiermark · GIS Steiermark · CC BY 4.0 AT",
  ],
  [
    "ee",
    "Estonian Land Board DTM",
    [21.7, 57.47, 28.3, 59.85],
    1,
    "wcs2",
    "https://teenus.maaamet.ee/ows/wcs-dtm",
    "dtm-1",
    "Kõrgusandmed, Maa- ja Ruumiamet · open data licence",
  ],
  [
    "de-nw",
    "Geobasis NRW DGM1",
    [5.85, 50.31, 9.48, 52.54],
    1,
    "wcs2",
    "https://www.wcs.nrw.de/geobasis/wcs_nw_dgm",
    "nw_dgm",
    "Geobasis NRW · dl-de/zero-2-0",
  ],
  [
    "de-he",
    "HVBG Hessen DGM1",
    [7.75, 49.39, 10.25, 51.68],
    1,
    "wcsFactor",
    "https://inspire-hessen.de/raster/dgm1/ows",
    "he_dgm1",
    "HVBG Hessen · dl-de/zero-2-0",
  ],
  [
    "de-mv",
    "Mecklenburg-Western Pomerania DGM1",
    [10.58, 53.1, 14.45, 54.69],
    1,
    "wcs2",
    "https://www.geodaten-mv.de/dienste/dgm_wcs",
    "mv_dgm",
    "© GeoBasis-DE/M-V · dl-de/by-2-0",
  ],
  [
    "de-bb",
    "Brandenburg DGM1",
    [11.25, 51.35, 14.77, 53.58],
    1,
    "wcs2",
    "https://isk.geobasis-bb.de/ows/dgm_wcs",
    "bb_dgm",
    "© GeoBasis-DE/LGB and Geoportal Berlin · dl-de/by-2-0 · Daten geändert",
  ],
  [
    "de-st",
    "Saxony-Anhalt DGM1",
    [10.55, 50.93, 13.2, 53.05],
    1,
    "wcs2",
    "https://www.geodatenportal.sachsen-anhalt.de/ows_WCS_ST_DGM1",
    "ST_DGM1",
    "© GeoBasis-DE / LVermGeo ST · dl-de/by-2-0 · Daten geändert",
  ],
  [
    "it-bz",
    "South Tyrol DTM",
    [10.37, 46.21, 12.5, 47.1],
    0.5,
    "wcsIJ",
    "https://geoservices9.civis.bz.it/geoserver/p_bz-Elevation/wcs",
    "p_bz-Elevation__DigitalTerrainModel-0.5m",
    "Autonome Provinz Bozen – Südtirol · CC0",
  ],
  [
    "es-na",
    "Navarra MDT 2 m",
    [-2.51, 41.9, -0.71, 43.33],
    2,
    "wcsIJ",
    "https://idena.navarra.es/ogc/wcs",
    "IDENA.WCS__ELEVAC_Ras_MDT_2M",
    "Gobierno de Navarra · CC BY 4.0",
  ],
];
export const regionalSources = regionalCatalog.map(([id, name, bounds, nativeSpacing, protocol, link, coverage, credit, epsg = 3857]) => ({
  id,
  name,
  bounds,
  nativeSpacing,
  protocol,
  link,
  coverage,
  credit,
  epsg,
}));

export function regionalCandidates({ lon, lat }) {
  return regionalSources.filter(({ bounds: [w, s, e, n] }) => lon >= w && lon <= e && lat >= s && lat <= n);
}
