# Importing local property evidence

Select the source that matches your export. File reading, date parsing, map projection and clipping happen in the browser. Importing a file makes no network request. The source name reflects your selection, so check the product, period, license and extent before using the result. Keep the original export and citation.

| Source | Supported local files | Input meaning |
| --- | --- | --- |
| [Dynamic World](https://developers.google.com/earth-engine/datasets/catalog/GOOGLE_DYNAMICWORLD_V1) | GeoTIFF, GeoJSON, CSV | Export the single `label` band. Values 0–8 mean water, trees, grass, flooded vegetation, crops, shrub and scrub, built, bare, snow and ice. Keep clouds and invalid pixels masked. Check probabilities in the source. |
| [OpenET](https://openetdata.org/) | GeoTIFF, GeoJSON, CSV | Supply nonnegative raster depth in millimeters for the dated period. Check spatial coverage and any export scale factors. |
| [ESA WorldCereal](https://developers.google.com/earth-engine/datasets/catalog/ESA_WorldCereal_2021_MODELS_v100) | GeoTIFF, GeoJSON, CSV | Export one product and growing season. Use the classification band, with 0 for other and 100 for the target class. Consult the separate confidence band. |
| [NASA SMAP](https://nsidc.org/data/spl4smgp/versions/8) | Regional CSV | Supply a regional soil moisture series with its units and depth. |
| [USFS TreeMap](https://data.fs.usda.gov/geodata/rastergateway/treemap/) | GeoTIFF, GeoJSON, CSV | Integer plot codes, up to 64 in the sampled study. Check the matched inventory table for stand information. Colors may repeat. |
| [USGS GAP](https://www.usgs.gov/programs/gap-analysis-project/science/species-data-download) | GeoTIFF, GeoJSON, CSV | Prepare a binary habitat band. Use 1 for modeled habitat, 0 outside the class and a different NoData value. Avoid locations of sensitive observations. |
| [eBird Status and Trends](https://ebird.github.io/ebirdst/articles/status.html) | Regional CSV | Export regional relative abundance by species and date. Follow Cornell's access terms. Omit observation coordinates and site names. |
| [USGS StreamStats](https://www.usgs.gov/streamstats/streamstats-fundamentals) | GeoJSON, CSV | Use a verified outlet and a basin export or dated basin statistics. Displayed area covers only the part inside the study. |

## Dated CSV

Use UTF-8 with a header. The required columns are `date` and `value`. Add `label` to distinguish series and `unit` to specify measurement units. Keep one unit and one value per date in each series. Dates may be a year, month or day in ISO format. Keep a missing value blank. A zero is data.

This example illustrates the format with fictional regional values.

```csv
date,value,label,unit
2025-03,0.26,Regional surface moisture,m³/m³
2025-04,,Regional surface moisture,m³/m³
2025-05,0.30,Regional surface moisture,m³/m³
```

Only those four columns are accepted. Quote labels containing commas. Keep labels on one line. CSVs are limited to 1 MiB, 4,096 rows, 730 distinct dates and 12 series. CSVs carry no geometry. Verify their geographic scope manually.

## Dated GeoJSON

Use WGS84 longitude then latitude. Export a Feature or FeatureCollection without a custom CRS. Points, lines, multilines, polygons with holes and multipolygons are supported. Close every polygon ring. Dates on individual features take precedence over the top-level `date` and then the filename. Features are grouped by date for comparison. An optional top-level `credit` records attribution.

The optional properties `label` (or `name`), numeric `value`, `unit` and six-digit hexadecimal `color` control the probe and legend. Use a consistent color for each label across dates. The following example shows the schema with a fictional outline near the Transou study.

```json
{
  "type": "FeatureCollection",
  "date": "2025-05-20",
  "features": [
    {
      "type": "Feature",
      "properties": { "label": "Example basin", "color": "#247F78" },
      "geometry": {
        "type": "Polygon",
        "coordinates": [[[-80.362,36.169],[-80.362,36.168],[-80.361,36.168],[-80.361,36.169],[-80.362,36.169]]]
      }
    }
  ]
}
```

GeoJSON is limited to 1 MiB, 200 features, 8,000 vertices, 64 dates and 400 clipped shapes. A large or complex catchment may need a smaller upstream export. Only the listed attributes enter the atlas.

## GeoTIFF

Include the data date in the filename, for example `dynamic_2025-04-18.tif` or `maize_2021.tiff`. Export one north-up, 8-, 16- or 32-bit band with a valid geotransform. Apply any scale factor, offset and quality masks before export and tag missing values with GDAL NoData. Keep valid zero values, especially water in Dynamic World.

Supported coordinate systems are WGS84 (EPSG:4326), Web Mercator (3857), WGS84 UTM north or south, NAD83 Conus Albers (5070) and two NAD83(2011) state plane systems in US survey feet, North Carolina (6543) and Washington North (6597). Each file is limited to 8 MiB and four million pixels, with up to 8,192 pixels per side and 4,096 strips or tiles.

The atlas reads the overlapping window into a map of at most 160 × 160 samples using nearest-neighbor selection. Sample centers outside the study, beyond the raster or on NoData stay blank. The reported percentage refers to valid samples inside the outline. Use the original data for quantitative area analysis.
