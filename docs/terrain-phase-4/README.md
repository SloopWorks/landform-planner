# Phase 4 · Inspect terrain at the working resolution

30 December 2026 UTC · Local browser candidate · [Brief](../work.md#inspect-lidar-terrain-and-profiles--phase-4) · [Design](design.md) · [Plan](plan.md) · [Sample path through the clients](lineage.md) · [Dispatch and review](review.md)

**The packaged surface stays at 3.125 US survey ft.** All 983,040 loaded samples remain available. The published crop has 333,592 supported centers in its outline. The improvement is in how well the planner shows that grid. We found no evidence of a finer, registered and permitted ground survey at this location. No survey downloads, new providers, model training, field observations, elevation change claims or survey uploads were used.

## Try it

1. Open the packaged example, hide all layers and enable Hillshade. Zoom seven steps. Read the working and shading pitches in Legend & sources. In 3D choose Hillshade and 2× relief. Compare at the same zoom, then zoom to the limit. The mesh and photo can have different pitches.
2. In Landscape, use the default probe and find the west–east section. Check the trough near 90 ft in the fixed-scale comparison excerpt. Use Left and Right to inspect its shoulders. Check nearby sections before following it on foot. Grid centers refer to the loaded grid. This particular northing lies between rows.
3. Expand **Elevation source & limits**. Read the model, acquisition precision, height units and reference. Check **Info → Terrain & data quality** for alternative surveys and rejection reasons. A surface return, estimated crown height and proposed grade have different meanings. [Read the guide](../terrain-model.md#read-a-section).
4. Try the simulated Mill Creek study. Across the eastern void the trace stops, the missing count increases and the probe withholds elevation and slope. On live studies the badge reports temporary heights even with the legend closed. Return to the study grid before recording.

## Evidence and decision

The public catalog keeps its existing stable IDs and delivery decisions. No catalog record or workbook changed. The dated matrices cover acquisition vs publication, density vs spacing, vertical reference, rights by operation and unresolved coverage.

- [NC evidence](nc.md) ties the bundled TIFF crop to the county collection window. The individual flight day, ground returns beneath each pixel, optical resolution, local accuracy and later survey coverage remain unknown.
- [US evidence](us-sources.md) separates 3DEP and other state offerings, bare ground, surfaces, historical surveys, classification and distribution formats.
- [International evidence](international.md) covers Swiss and Canadian products, experimental inferred ground and partial or sparse surface coverage. Never join incompatible datums or infer heights by reprojecting XY.
- The [synthetic point lab](../../explorations/terrain-phase-4/points/README.md) retained 90 of 96 cells on two generated LAS strips. Twelve independent synthetic checks yielded −8.17 mm bias, 10.47 mm RMSE, 16 mm absolute p95 and maximum. The 16 same-cell seam checks reached 12 mm maximum. The experiment includes units, epoch, invalid registration, gaps and outliers. LAZ, EPT and COPC remain feasibility assessments. There are **zero independent Transou checks** here.
- The [synthetic interpretation trials](../../explorations/terrain-phase-4/forms/README.md) vary noise and sampling phase. At 0.05 m noise the 0.60 m trough crossed the inspection threshold in 100, 95, 26 and 0 of 100 trials at 0.5, 1, 2 and 4 m spacing respectively. The corresponding plane controls had zero flags. This supports walking a suspected crossing. It cannot establish origin, species, moisture, permeability, discharge or field placement.

## Matched comparisons

[Budgets and baseline](baseline.md) were set before implementation. Maps share the same displayed extent between versions. The 3D trials match the projection, center, window, relief and canvas within each device layout. They have a different footprint from the maps. Desktop is 1440 × 900 with a 1094 × 803 canvas. The 390 × 844 phone layout uses a 390 × 478 canvas. Both run at device scale 1 with Playwright Chromium 161 and ANGLE Vulkan SwiftShader on a Mac.

| Quantity | Reference | Phase 4 |
| --- | ---: | ---: |
| Valid packaged grid centers | 983,040 | 983,040 |
| Derived Map hillshade | 750 × 450 | 1280 × 768 |
| Desktop mesh target, 6.983× | 7.081 ft | 3.894 ft |
| Phone mesh target, 6.983× | 10.014 ft | 5.507 ft |
| Mesh target, 64× | 3.125 ft | 3.125 ft |
| Drawn stations at the same northing | 256 | 644 |
| In-outline centers spanned | 641 / 644 | 644 / 644 |
| HTTP requests and response bytes, packaged journey | 0 | 0 |

The previous trace attempted 257 positions and excluded its east endpoint. The comparison reconstructs the two polylines from the canvas stroke positions and shared height sampler, then compares them at 641 common column centers. The original signed bias was −0.00038 ft, RMSE 0.06493 ft, absolute p95 0.12798 ft and maximum 0.50623 ft. The new trace has zero sampling loss there. Three more centers are covered at the east end. This measures loss from plotting between observations, excluding screen rasterization. The fixed chart redraws a 180 ft excerpt with identical axes. The actual planner chart fits its own elevation range.

The [geometry tests](../../explorations/terrain-phase-4/display/README.md) inspect uploaded vertex and index buffers. On a synthetic 512 × 512 canvas at 18× with 2× relief, maximum residual at 2,048 centers on a one-column channel fell from 5.083 ft to zero. On a 20% plane with a missing column, the capable path preserves 1,984 of 1,984 supported centers and the 16-bit path preserves 1,920. Neither bridges the gap. The largest measured pair of geometry buffers was 8,729,464 bytes. The 16-bit fallback keeps the original 176-interval budget. Seven simulated window requests closed exactly once. No measured hardware GPU, process peak or headset cadence follows from these results.

## Reproduce locally

Use Node 24 and installed Playwright Chromium. Set `BASELINE` to an isolated, clean build of the reference in [review](review.md). Start with the isolation unsets in [AGENTS](../../AGENTS.md). The measurement command writes full-resolution PNGs and numerical JSON to the supplied external directory. Run the two captures serially on the same host.

```sh
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA
proof=$(mktemp -d)
npm ci && npm run build
node scripts/benchmark-terrain-inspection.mjs "$BASELINE" "$proof/before"
node scripts/benchmark-terrain-inspection.mjs . "$proof/after"
node --test explorations/terrain-phase-4/*/*.test.mjs
node explorations/terrain-phase-4/display/benchmark.mjs --baseline
node explorations/terrain-phase-4/display/benchmark.mjs
node explorations/terrain-phase-4/display/benchmark.mjs --windows
node --test tests/terrain-{candidates,inspection,model}.test.mjs tests/browser/terrain-{inspection,progress}.test.mjs
```

## Field verification still needed

Freeze the grid, coordinate frame, proposed feature and tolerance before a visit. On a separate blank sheet reserve independent control and check positions. For example, level both shoulders and the low point at three crossings plus three stable off-feature points. Keep those twelve checks separate from any alignment fit. Record horizontal and vertical reference, instrument uncertainty and observation date. Report missing checks separately. Compare residuals by terrain and canopy condition before deciding if a difference is meaningful. Walk both ends of apparent crossings after rain where authorized and safe. A blocked pipe or a road bench can reverse an apparent outlet. Keep conclusions open until checked.
