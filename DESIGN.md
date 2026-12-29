# Landform Planner

The property atlas opens at 3805 Transou Rd in Pfafftown, North Carolina. Its editable 74.8-acre study outline covers the terrain surrounding the 0.49-acre county address parcel. Use **Change study area** to draw a boundary or use the address parcel. Select **Sample property** to explore a simulated landscape with a known elevation gap.

The bounded map workspace keeps the selected tools beside the atlas on desktop and below the map on portrait phones. The [workspace evaluation](docs/map-workspace.md) documents the design references and viewport measurements.

## Landscape workflow

**Explore 3D landscape** opens a layered view of the working area. The same probe links 2D features, the relief model, a west–east section and the soil panel. The view presets choose visible evidence without changing the source data. A separate working field and explicit exclusions control scan geometry. A user can compare imagery suggestions with mapped and measured evidence and export inspection points. See the [landscape guide](docs/landscape.md) for interpretation, model limitations and offline behavior.

## Property workflow

1. Fit the study area in **Map**. Inspect any line from the map or the line inventory. Its profile and distance scrubber identify the same location in both map and terrain views. Where gaps split a line, the profile shows the longest covered segment.
2. Rotate the scan bearing and adjust the spacing of the straight transects. Guide spacing and count change the cultivation layout around each candidate. Set the candidate limit to control how many local families appear. A nonzero scenario grade draws a separate estimate outward from each candidate point where the terrain supports a trace. The scenario profile shows sampled ground and the target from the candidate point.
3. Open **3D** to orbit the elevation surface. Sites with aerial coverage open with the photo draped onto the DEM. Use **3D surface** to select hillshade or a plain surface independently of contours and planning lines. Drag or use the arrow keys. Use plus and minus to zoom and Home to reset. Relief defaults to 2× for readability. Select **1× actual** to view the terrain without vertical exaggeration.
4. Use **Layers** to compare contours, hillshade, slope, aerial imagery, county parcel context, and calculated planning lines. Aerial imagery and county parcels are available where supplied with the elevation dataset. The **Field map** previews a US Letter sheet with the selected profile, source metadata, and plan totals. The map and [legend](docs/layer-legends.md) include only the permitted layers you have turned on. For aerial imagery, the sheet uses the original overview if available and omits temporary previews.
5. Open **Trace line**. Set the type and direction before or after placing the starting point. **Level (0%)** follows the start elevation. Choose **Graded** to adjust the target between −3% and 3%. **Both directions** applies the grade independently along each leg away from the start. **Selected bearing** guides the initial heading clockwise from grid north. **Toward a ridge** and **Toward a valley** use local elevation cross-sections to estimate features along the trace. For **Toward a destination**, place the start and then select the destination. The result reports the closest approach when the chosen grade cannot reach it. The **Keyline field guide** links to annotated maps for Yobarnie, The Plains, Ridgedale Farm, and agricultural plots at Galliano and Schifanoia.

## What the lines represent

| Map layer | Meaning |
|---|---|
| Elevation contours | Equal-elevation geometry derived from the active DEM. The contour interval is vertical. The bundled LiDAR supports 1 and 2 ft display intervals. The source resolution and contour sampling step appear under **Terrain & data quality**. |
| Scan transects | A parallel sampling grid clipped to the study area, split where the DEM has no data. Bearing uses grid north, and spacing is horizontal across the grid. The planner uses two additional bearings to look for valley evidence missed by the visible grid. |
| Candidate keylines and valley breaks | Screening for steep-to-gentle breaks in cross-profile depressions. The planner ranks, consolidates, and traces nearby level segments with limited reach around the valley. Check the marked points and contour endpoints in the field. |
| Parallel guides | Translated copies of each local baseline in the estimated valley direction, clipped to the outline and coverage. Spacing is measured at the baseline anchor. Running grade varies on the terrain. |
| Graded scenarios | Independent traces that estimate a signed rise or fall away from each candidate anchor. They appear only where the terrain supports the chosen grade. |
| County parcels and study boundary | The parcel GIS is a reference layer. The editable dashed study boundary defines where the planning model runs. |

Manual traces follow the sampled elevation grid through turns and can return to the start on a closed contour. The planner distinguishes the study boundary, missing elevation, an unresolved next step, and a completed trace. The profile plots sampled ground and marks the fixed start when it lies between the two legs. Ridge and valley selections are local terrain estimates along a feasible trace. They need field verification.

Property-wide results are exploratory. Yeomans’s method also examines valley shoulders and adjoining ridges, soils, runoff, access, and existing infrastructure. Confirm elevations, grades, and site conditions on the ground before laying out cultivation or earthwork.

## Terrain sources and import

The bundled terrain comes from six NOAA-distributed Forsyth County LiDAR DEM tiles. The crop is 4,000 by 2,400 US survey feet with 1,280 by 768 cells at the native 3.125-foot grid spacing. It uses NAD83(2011) North Carolina State Plane (EPSG:6543) and NAVD88 (Geoid 12B). NOAA reports a project-wide unvegetated source LiDAR test of 0.142 m at 95% confidence. Accuracy at individual points on this site is unknown. Hillshade, slope, contours, and 3D geometry use that same elevation grid. The 3D mesh resamples the terrain for interactive rendering. See [asset provenance](assets/credits.json).

For another property, open **Change study area → Import elevation grid**. Use a north-up, square-cell, projected ESRI ASCII grid (.asc) up to 20 MB and 1.3 million cells. The prototype expects a property-sized crop. Select horizontal and elevation units independently and supply the projected CRS and vertical datum if known. Use a bare-earth grid with cells of 3 m or finer for line planning. Coarser imports open in terrain overview with scan transects, contours, and 3D. The local work area initially fits the grid, and you can redraw the outline. Missing data stays visible in the map and breaks lines. Files are read in the browser. Imported terrain and edits live in the current session.

The prototype runs from the Open Design project or from a local static file server. WebGL enables the orbital terrain view. The map and profile remain available when WebGL is unavailable.

## Hosted property search

Open **Explore properties** in the Cloudflare preview to find a place by address or GPS, pan and zoom, draw an outline, or import a single-ring WGS84 GeoJSON polygon. After finding a pin, confirm the outline and select **Load property terrain**. The atlas labels each terrain and imagery source, spacing, coverage, and acquisition when available.

[ADR-001](docs/decisions/001-property-search-and-terrain.md) records the initial design. The [Cloudflare preview guide](README.md) describes the implemented zero-cost architecture, startup, and current coverage.

## Verification

Run `npm test` from this directory. The tests check the planning engine, boundaries, missing elevations, scenario isolation, and manual tracing on terrain with known shapes.
