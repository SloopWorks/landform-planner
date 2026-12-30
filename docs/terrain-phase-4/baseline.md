# Terrain inspection baseline and budgets

30 December 2026 UTC, before application edits. Standalone review from committed Phase 2 `b521b218685a3ac4d298dcdde04d0a0f102e2206`, including WI-637. No accepted integration tip contained this commit. Phase 3 at `81fdf97` is parallel. Use a detached clean copy, Node 24.13.0 and Playwright Chromium 161 with SwiftShader. No external requests. Test the published example and synthetic data only.

## Reproduction

In Layers hide all layers, then select Hillshade. Zoom seven times and to the limit in Map. Fit, open 3D with 2× relief, repeat and read the canvas diagnostics. Return to Map and open Landscape. Compare the section at the same probe. Zoom orbits use the same camera between builds. Map and 3D have distinct projections. Repeat each view at its own matched footprint.

| Surface | Desktop 1440 × 900 | Phone layout 390 × 844 |
| --- | --- | --- |
| Survey | 1280 × 768 valid centers | Same 983,040 heights |
| Map relief | 750 × 450 edge-sampled pixels | Same 5.333 ft nominal display pitch |
| 3D overview | 14.16 ft | 14.16 ft |
| Mesh at 6.983× | 7.081 ft | 10.014 ft |
| Mesh at 64× | 3.125 ft | 3.125 ft |
| Section | 257 targets over 2010 ft, 256 drawn | Same 7.85 ft interval |
| Working pitch | 3.125 US survey ft | Same |

The section can step over a one-cell trough or hole. The old relief uses a four-cell difference span, samples between centers and adds texture. Compare retained structure numerically before interpreting apparent sharpness. The 0.5 ft photograph has separate sampling and unknown optical resolution. It supplies no heights.

## Acceptance set before tuning

- Retain every packaged center in the derived map raster. Keep a registered mask and refuse unsupported neighbors. Limit output to 1.3 million pixels and 4096 per axis, under 16 MiB for three RGBA planes. Bound cost for longer imports. Keep synthetic artwork separate.
- Cover every in-outline column in a horizontal section, including gaps. No segment across a missing station or a narrow outline exit. Test zero, edges, concavity and changes of units. A column step does not imply an observed height between rows.
- Reduce intermediate zoom mesh pitch at least 30% on the capable reference backend. Match native pitch at maximum with no requests for bundled elevation. Stay under 160,000 vertices including walls, 310,000 triangles and 11 MiB of position, attribute and index buffers per refined mesh. Keep the 16-bit fallback under 65,536 vertices. Test a one-cell feature and no-data. At native centers demand vertical error below 0.001 ft against the loaded grid.
- Keep camera, survey and computational inputs fixed. No added upstream or export permissions. Reuse existing four-pin search and comparison thresholds. Document rejection, outage and unknowns. A covering DEM is not independent control.
- Record time to first usable Map, installed refinement, software frame intervals and sampled heap. Investigate over 200 MiB JS heap or more than 1 s to local refinement on a warmed run. No hardware or production threshold follows from these trials. Record delays and missed peaks.
