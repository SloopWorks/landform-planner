# From a terrain tile to a height at the probe

A narrow ditch can disappear when a survey samples the ground, the planner resamples the survey or a display skips a column.
Compare the source, working and analysis spacings in **Landscape → Elevation source & limits** with display spacing in **Legend & sources**.
See [survey interpretation](../terrain-model.md) and [display baseline](baseline.md).

## Select the survey

1. In `app.js`, `loadExplorerField` cancels an earlier load and calls `loadLiveTerrain` in `live-terrain.mjs`.
   `makeArea` projects the ring to UTM or polar coordinates and pads the bounds. `makeFrame` snaps the edges to a square grid.
   US and regional requests start at 2 m or coarser. Even a 1 m source can arrive resampled.
   The initial search shares a 65-second deadline, 48 raster requests and 48 MiB across attempts.
2. `worker/index.mjs` checks hosted access and any supplied profile before quota and provider work. Local preview has a separate gate.
   For `/api/us/elevation`, `worker/usgs.mjs` prefers a documented raster covering the padded frame.
   `selectSources` can return a single partial raster when no cover qualifies. `exportRaster` locks the IDs and requests bilinear interpolation.
3. `loadUSElevation` checks TIFF dimensions, band count, decode bounds, projected CRS, north-up registration, spacing and near and far edges.
   An explicit unit conflict fails. Legacy replies can omit the metre header or area-pixel tag. Adjacent tile comparison requires both.
4. `projectCandidates` can suggest one group of two to four 1 m tiles. `compareProjects` reads each separately on the same grid.
   IDs, survey, day and vertical reference must match the expected values. Fine tiles must cover every center in the original outline.
   Each tile needs four in-outline comparisons and a connection through joins with at least four neighboring pairs per link.
   Overlap differences and residual steps against the cover must stay within 0.5 m. In-outline differences from the cover must stay within 3 m.
   A failed seam keeps the cover. Accepted mosaics use the first valid fine sample. Gaps in the padding remain empty.
   **Info → Terrain & data quality** reports comparisons. Survey inputs can overlap. Search completeness and local accuracy remain unknown.

## Resolve regional coverage and missing data

- `regional-terrain.mjs` uses `sourcesForArea` to shortlist services. `loadRegionalTerrain` takes the first successful result.
  `gridFromService` reprojects into the provider grid and requires four valid neighbors. Swiss tiles use `swissGrid`.
  At the US–Canada border, `borderElevation` ranks quality then in-outline coverage. Filling gaps requires matching quality, class and a recognized common datum,
  plus at least four overlapping samples across the frame with differences at most 0.5 m.
- If local coverage fails, `loadGemTerrain` tries the experimental 15 m model and discards results below 96% frame coverage.
  The final fallback, `global-terrain.mjs` → `loadGlobalTerrain`, starts afresh with Copernicus 30 m and fills gaps with 90 m where possible. Both can include trees and roofs.
  `readDemTile` checks CRS and decode bounds. `interpolateElevation` rejects missing samples with weight ≥ 1e-8.
  `stopFallback` stops the main search on access refusal, cooldown, raster limits or grid errors. An outage can leave coverage unknown.
- `normalizeElevation` uses −32768 for missing or nonfinite values and heights outside −800 to 9,500 m.
  It requires four valid cells overall. The outline must contain centers, with at least four valid, or all valid if fewer than four.
  It converts metres to Float32 feet using 0.3048 m per foot. The projected frame stays in metres. Rows run south and columns east from the northwest.
- Live planning requires bare earth, a known native pitch and working spacing each at most 3 m, and effective spacing at most 3.01 m.
  The browser checks `planningAllowed` for detailed tracing. `shared/survey.ts` → `fineSurvey` checks survey eligibility again on project reopen.
- `assets/transou-terrain.js` supplies packed Int16 heights on a 3.125 US survey ft grid. `terrain.js` applies the scale and offset.
  `dem-import.js` converts ASCII grid axes and heights using separate user choices. Fine imports can qualify by spacing alone. Verify units, datum and model independently.

## Read the same location

`terrain.js` → `ground` samples cell centers, interpolates bilinearly between them and clamps the outer half cell.
A missing neighbor with positive weight or an out-of-frame point yields `NaN`. Zero is a valid height. Callers check the outline separately.

| Surface | How the result can differ |
| --- | --- |
| Map | `terrainRasters` derives hillshade and slope colors from adjacent centers. It caps each axis at 4,096 and masks reduced pixels overlapping holes. Missing neighbors suppress the derivative. |
| Contours | `contourData` steps by the longer grid dimension divided by 700, rounded up. It now checks intervening centers for gaps. A valid narrow trough can still fall between contour samples or levels. |
| Plan | `planning.js` → `makeLine` selects the longest sampled segment. `app.js` → `activeProfile` and `renderProfile` plot the selected line or manual trace. Coarse live terrain supports scan transects. |
| Landscape | `landscape/index.ts` → `pick` updates the probe. `view.ts` reads working height and `terrain-reading.ts` describes its source. A grid center requires both axes to match. Local tile identity and acquisition can remain unknown. |

`landscape/terrain-section.ts` → `stations` walks each west–east span at the probe’s fixed northing, including missing column centers.
A span without a center uses the probe or midpoint. `landscape/profile.ts` breaks the trace and fill at gaps and outline exits.
Arrow keys reach missing stations even when one pixel spans several columns.
Return dots come from a 50 ft strip. The canopy overlay uses relative heights on eligible original ground. Neither supplies the section elevation.

## Separate display from analysis

`terrain3d.js` → `makeMesh` uses 176 intervals as the overview target. A detail window can target 320 with 32-bit index support, otherwise 176.
Margins can stay coarse. `updateDetail` retains the existing 176-interval trigger for finer elevation requests.
`terrain-detail.js` → `request` delegates live crops to `requestPropertyDetail`. `live-terrain.mjs` → `registerDetail` rechecks US source order, pitch, datum and available survey and date evidence.
`registeredDetailElevation` resamples into a separate window. `makeMesh` requires working ground before using it and masks holes from either grid.
`landscape/scene.ts` picks a position on visible terrain. Landscape samples the working grid there. The displayed height can differ.
`refreshImagery(true)` retires installed elevation and cached windows on loss of access. Cancellation and generation checks discard late results.

- `landscape/terrain-model.ts` → `buildTerrainModel` averages complete blocks to respect source support and the 4,096 side limit.
  One missing center invalidates a block. Probe slope uses a plane fitted to all nine cells around and including the selected analysis cell. Map slope colors can differ.
  `terrain-model-flow.ts` divides area among lower neighbors and stops at sinks. Wetness is a screening index.
- Water uses `field-core.js` → `grid` and `drainage` on a padded, filled routing grid. `landscape/analysis.ts` → `routeWater` checks links against ground,
  breaks unsupported links, recounts contributing area and clips reaches to the ring. Width conveys relative area. `flow-scenario.ts` shows a separate paused field result.
- `landscape/grade.ts` → `replayGrade` applies reviewed strokes to a copy of the original, preserving gaps. Undo replays the remaining strokes.
  `app.js` → `applyGradeSurface` and `landscape/index.ts` → `regrade` refresh plans, water and analysis. `property-frame.ts` excludes proposals from surveyed comparisons.

## Follow a save or handoff

- `landscape/terrain-export.ts` writes derived GeoTIFFs with pixel-edge registration, units, terrain basis and spacing metadata.
  Float bands use `NaN` for gaps. Byte classes reserve zero.
- `landscape/project-bridge.ts` keeps the original grid or bundled identity and separate strokes. `project-grid.ts` checks absolute Float32 feet.
  `worker/platform/projects.ts` checks role, revision, survey identity, matching scene frame and proposal eligibility. Reopening replays the strokes.
- `landscape/offline.ts` saves the original typed samples and strokes. `offline-codec.ts` omits `detailSource`. Reopening restores projection and rebuilds terrain analysis.
- Browser Field AR uses `landscape/ar-math.ts` → `surveyFrame` and `ar-layers.ts` for supported points and clipped paths.
  `fieldSurvey` rejects proposals and checks the bundled or `shared/survey.ts` fine-grid rules. Physical alignment remains advisory.
- `landscape/project-scene.ts` → `buildScene` samples the working surface at up to 193 vertices per side, rounds to 0.001 ft and widens holes with `retainGaps`.
  Quest’s `LandformScene.java` validates the portable grid. `World.hpp` reads nulls as missing. `Spatial.hpp` picks rendered triangles with four supported corners.
  Display budgets can hide fine relief or omit whole layers. Quest receives saved reaches. Analysis, temporary windows and grade replay stay in the browser.
