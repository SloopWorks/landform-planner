# Terrain evidence for soil and surface review

Use the landform layer to find a contrast within a mapped soil unit. Compare a hollow, an open slope and a ridge. Check their **relative elevation**, **contributing area** and **wetness index**, then look for drainage structures, changes in vegetation or pavement in the photograph. A downstream crossing, a high index or an unexpected disagreement between layers is a place to inspect in the field.

Keep the original survey scale and date with each observation. A fine elevation grid can show small depressions within a broad survey polygon. The soil attributes still apply at their published scale. [USDA NRCS describes how digital soil mapping](https://www.nrcs.usda.gov/conservation-basics/soil/digital-soil-mapping-focus-team) relates environmental data to measured soil observations. This terrain analysis has no site-specific soil calibration. It never assigns a soil type, hydraulic conductivity, depth to rock, water-table depth or flood probability from terrain or imagery.

## Read a section

1. In **Layers** choose **Hillshade**. Open **Landscape**, then tap the feature in Map or 3D. Compare **Elevation source & limits** with **Info → Terrain & data quality**. Check the model, units, vertical reference and acquisition window. A surface model can include roofs or trees. A product edition may postdate the flight.
2. Focus **West–east section**. Left and Right step across loaded column centers at the same northing. Home and End go to the outer stations. Tap to read between columns. The chart fits its height range automatically. A steeper-looking line on the chart does not establish a steeper grade.
3. **Grid center** means the loaded sample at both center coordinates. Upstream resampling can precede delivery. **Interpolated** uses contributing heights between centers. At **Grid edge** sampling stops at the outermost center. A clipped span without a center uses its midpoint or the probe. Missing elevation breaks the trace. Narrow gaps can be smaller than one pixel, so check the count and the keyboard reading.
4. Look for the trough on neighboring sections. Return dots come from a 50 ft strip and can include objects above ground. Green heights, when available, are relative to the original ground. **Proposed grade** includes reviewed edits. Read the original height in the disclosure, or undo to restore it. **Plan → Line profile** follows a selected path and has its own scrubber.

**Legend & sources** separates working pitch from shading or mesh pitch. The 3D target is approximate and varies within a window. An eligible closer view can show a temporary terrain preview while photography loads. The working survey still supplies measurements, proposals and water routes. Zoom out to the study grid to save a permitted 3D image or recording. A preview interrupts recording. Survey gaps, local vertical accuracy and uncertainty about drainage remain even when the image looks smooth.

US 3DEP terrain previews share a provider with the 2 ft and 5 ft reference contours. If that provider denies access or retires the service, 3D returns to the study grid even when Map is open. A temporary request limit or the removal of one local contour layer leaves an existing terrain preview available.

## Opening live terrain

After **Load property terrain**, use the map, zoom or inspect a point as soon as the elevation grid appears. **Imagery loading** means the overhead view is still pending. Hillshade remains available. An image that arrives later keeps the current viewpoint and layer choices. Switching studies cancels the old request. In **Terrain & data quality**, check the source, spacing, acquisition dates when known, and any report of an unavailable survey. An outage leaves coverage unknown. Coarse and surface models remain suitable only for orientation.

The browser requests imagery for the final projected grid, including when the planner has selected a coarser model. Clear satellite pixels retain their contribution dates. Masked pixels leave the underlying hillshade visible. The image never repairs missing elevations.

Live catalog and tile requests use authenticated Worker routes. The Earth Search and Swiss catalogs receive the extent rounded outward to six decimal places. The Canadian catalog receives the field center to six decimals. Swiss elevation requests select a catalog tile ID. GEM requests select integer degree cells. The Worker chooses the upstream host and collection for each route. Access denial or a service cooldown stops alternate requests. The bundled example and offline studies need none of these lookups.

To exercise the timing and registration checks with synthetic data, run `npm run build`, then `node --test tests/{live-terrain,global-terrain,field-data}.test.mjs tests/browser/terrain-progress.test.mjs`.

## When adjacent US surveys can help

If only a coarse or seamless USGS DEM covers the padded request, the planner can test two to four intersecting 1 m project rasters. They must have a common survey identifier, known acquisition day and matching vertical reference. The delivery must be in metres on exactly the requested projected grid. The working grid stays at its requested spacing, at most 3 m for fine planning.

The fine mosaic must support the whole original outline by cell center, with at least four comparable cells from each contributor. Each tile must connect to the group through joins supported by at least four neighboring pairs. The planner checks diagonal neighbors as well as rows and columns. Area pixel registration and both near and far grid edges must agree. No coarse samples are copied into it. Overlap disagreement and jumps between neighboring tiles after subtracting covering heights are screened at 0.5 m. A field difference above 3 m also stops the switch. These conservative review thresholds can reject real terrain detail. They do not certify the survey. A covering DEM may share its source data with the tiles.

Read **Info → Terrain & data quality → Survey comparison** for the selected IDs, counts and differences or a reason for retaining the cover. The US service can return one group of up to four adjacent projects. An absent group can also mean the optional search failed. Without a covering reference, a partial USGS result stays a single raster at overview quality. Missing ground breaks a drainage route. Walk both ends of a suspect crossing after rain and check an independent point before planning earthwork. See [the comparison guide](geographic-comparison.md).

## What the probe measures

| Quantity | How to read it |
| --- | --- |
| Slope | Grade in percent, from a least-squares plane through a complete 3 × 3 neighborhood. A 10% grade means 1 unit of rise per 10 horizontal units. |
| Aspect | Direction of steepest descent on that plane, clockwise from grid north. True north can differ. Flat ground has no aspect. |
| Roughness | Root mean square of the nine vertical residuals from the fitted plane. A steep, uniform slope has zero roughness. Elevation noise and survey artifacts can increase it. |
| Near and far relative elevation | Topographic position index (TPI) in elevation units. A positive value puts the center above the mean of the surrounding cells. A negative value puts it below. Each scale requires a complete square neighborhood. |
| Landform | A description of the two relative elevations and the local grade. Small features can sit within a different broad landform. |
| Contributing area | Sum of fractional upslope contributions plus the cell's own horizontal area. An edge warning means that flow can arrive from a grid edge or gap. Areas along a path overlap. |
| Wetness | A topographic wetness index (TWI). High values indicate more modeled contributing area per unit width, a gentler grade or both. Blank cells have insufficient support, zero slope or no lower neighbor. |

### Interpreting the landform colors

The method follows the two-scale concept in [Weiss, *Topographic Position and Landforms Analysis*](https://www.jennessent.com/downloads/TPI-poster-TNC_18x22.pdf). Each index subtracts the mean of all other centers in the square from the central elevation. The two reported radii are the distances to the outermost centers along a grid axis.

Landform Planner uses its own screening thresholds. A height difference greater than 1% of the window radius counts as high and a difference below −1% as low. Intermediate values count as neutral. Both scales must be available.

| Near position | Far low | Far neutral | Far high |
| --- | --- | --- | --- |
| Low | Valley bottom | Local hollow | Local hollow |
| Neutral | Lower slope | Nearly level below 2% grade, otherwise open slope | Upper slope |
| High | Local rise | Local rise | Ridge |

The targets are 10 m and 40 m, rounded to cells. The broad radius aims for at least six cells and is limited to one eighth of the shorter grid dimension, with a minimum of two. The local radius aims for at least two cells, limited to half the broad radius with a minimum of one. Small grids can lack a complete broad window anywhere. These settings and cutoffs are heuristics. They can change the class when the source resolution changes.

### Reading the wetness index

Each cell distributes its accumulated area to strictly lower neighbors using [Freeman's multiple-flow approach](https://doi.org/10.1016/0098-3004(91)90048-I). The weights are proportional to downhill grade raised to 1.1. Diagonals use the longer center distance. A diagonal across a missing corner is excluded. A cell touching missing data or the edge marks all downstream recipients as potentially partial.

For accumulated horizontal area `A` in ft², cell width `s` in ft and fitted grade `g` as rise over run, the displayed value is `ln((0.3048 × A / s) / g)`. This expresses specific area in meters for a consistent logarithm across display units. Grades below `1e-10` count as zero to suppress roundoff. The map uses breaks at 4, 6, 8 and 10 to show variation. They have no universal wet/dry interpretation.

Flow stops at pits and flat cells without a lower exit. This preserves local depressions and can break paths at survey artifacts. The separate Water view routes on filled terrain and can show different areas. Neither method observes buried drains, culvert capacity, antecedent moisture or actual discharge. Compare points on the same grid. [Sørensen et al.](https://hess.copernicus.org/articles/10/101/2006/) and [Buchanan et al.](https://hess.copernicus.org/articles/18/3279/2014/) found that terrain method, site conditions and elevation resolution affect comparisons with field observations.

## Grid support and reproducibility

- The calculation uses the site's loaded elevation grid, including padding outside the study. It reads cell centers in local feet from the northwest corner using the existing elevation sampler. East is positive x and south is positive y. It makes no network requests and needs no image or soil layer. Zoom imagery and temporary terrain detail tiles do not change the analysis.
- The source spacing is the largest of the loaded grid pitch and any reported native or effective terrain spacing. Complete square blocks are averaged when needed to respect that spacing or the 4,096 cell side limit. One missing elevation invalidates a block. Incomplete strips at the east and south edges are dropped. The input limit is 1.3 million cells. A coarse or surface elevation model can include canopy and structures.
- The study mask counts cells by their centers. The probe reads the cell containing the selected point. An exact point elevation elsewhere in the planner can use interpolation. A missing neighborhood leaves its derivative blank. A missing landform or wetness value carries no evidence of level or dry ground.
- The bundled Transou example retains the [North Carolina 3.125 ft grid](https://www.fisheries.noaa.gov/inport/item/66487). The current outline contains 333,592 elevation centers. All support both TPI windows, at 31.25 and 131.25 ft. The index is defined at 331,538 centers. Among all elevation centers, 55,741 have potentially partial upstream support.
- Run `node --test tests/terrain-model.test.mjs` for analytic surfaces, flow conservation, masking, missing data, spacing, cancellation, the Transou grid and an offline ASCII-grid round trip. These are checks of the calculations. Local soil and water conditions still need field observations.

## GIS grids

Extract `landform-grids.zip` and open individual GeoTIFFs in a GIS. Start with `landform.tif`, `wetness.tif` and `partial.tif`. Check cells flagged 1 in the partial layer before comparing contributing areas. Keep `metadata.json` with the grids. It lists the units, class keys, source and analysis spacing, neighborhood sizes, provenance, and each file's six-term GDAL geotransform.

The terrain files keep the full study crop. If an image review is available, `classes.tif` and `agreement.tif` keep its own window, resolution and origin. A focused window may cover only part of the study. The class layer holds suggestions. Vote share measures agreement among local trees and can be present where the classifier abstained. Use nearest-neighbor resampling for classes and flags. Zero is NoData for byte classes, including landforms. Floating-point bands use NaN for missing values, so a zero in `partial.tif` is valid.

Projected exports use the source bounds and declared horizontal EPSG code. The northwest corner marks the outer edge of the first pixel. The bundled study uses State Plane US survey feet, and live frames use projected meters. With an unrecognized or missing code, the file uses local engineering coordinates. Confirm the imported survey's CRS and units before overlay. The source vertical datum in the metadata is null when unknown. No vertical transformation is applied. The archive contains location information, even if the image-analysis job omitted coordinates.

The exporter compresses one band at a time, with a limit of 1.3 million cells per band. Run `node --test tests/terrain-export.test.mjs` to check projected, local and focused-image grids after a ZIP and GeoTIFF round trip.
