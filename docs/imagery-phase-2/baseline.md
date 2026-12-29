# What the imagery reached before Phase 2

Measured 29 December 2026 on `33f054c1becab244620a5dd946eb2f80bd4853ed` with Node 24, local Chromium and SwiftShader. [Plan](plan.md) · [Design](design.md) · [Acceptance fixtures](../../tests/imagery-phase2.test.mjs)

## From the provider to a saved study

- The US overview in `live-terrain.mjs` asks the invited Worker for the projected survey grid. An even grid wider or taller than 820 cells is halved on both axes. `worker/usgs.mjs` checks covering records before intersections, so one covering image can suppress finer adjacent records. A dated covering choice can carry one newer alternative. A regional NAIP delivery can win on time after a 1.2 s head start for USGS. Delivery has 8 s in the Worker and 10 s in the browser. Each raster is limited to 8 MiB.
- If eligible US imagery is unavailable, `global-terrain.mjs` reads Earth Search and cropped Sentinel-2 L2A COGs. The browser sorts a maximum of 12 hits per geographic box and keeps four. It reads scene classifications first, fills unoccupied clear samples and stops on full coverage. The nominal 10 m colour and 20 m classification rasters must align. Overview size defaults to 768 px on the longer edge. The study gives optional imagery 35 s, 40 MiB and 32 browser requests. The catalog has 12 s and a 2 MiB ceiling per box. Range reads have 20 s and a 24 MiB ceiling. World terrain uses its own budget.
- The browser checks the overview shape, decodes imagery and binds the result to the study. `registerDetail` reuses the pinned provider identity. US crops require a common date and known native pitch and cannot request finer than 0.15 m. The limit does not bind a 0.30 m source. It would bind 0.08 m, which has no eligible route on this revision. Reprojected crops use the projected outer corners and a fractional edge clip. The map displays an SVG image over the overview. A separate 3D mesh and texture use the same local east and south distances in feet. A photograph never changes analytical elevation.
- The map requests up to 1,024 px per window. The 3D renderer chooses 512, 768 or 1,024 px. Live detail has 29 s per window and the US image read has 27 s. Transou instead uses a packaged 2, 1 and 0.5 ft pyramid with four tile readers and 8 MiB of compressed cache. The browser uses the overview on a file origin. Missing detail must leave permitted coarser coverage available.
- `landscape/project-imagery.ts` can request a *complete* 1,024 px crop only on opt-in with a 7 s timeout. One transparent pixel, degraded output, mismatched bounds or inadequate improvement rejects the replacement. Its JPEG encoder limits a full image to 1,536 px and 2,400,000 data URL characters. An offline file carries the original, no live provider handle and no private comparison. Application file limits are 3 MiB for the landscape bundle, 18 MiB for a blob and 2 MiB otherwise. The baseline bundle measured 2,366,039 bytes.

## Controlled observations

These are fixture transfers through test transports. Catalog bytes and a four-byte JPEG sentinel exercise NAIP selection only. No real provider pixels or field accuracy are claimed.

| Input | Observed on WI-637 | Reads | Body bytes |
| --- | --- | ---: | ---: |
| Full 1 m ID 100 from June 2025, neighboring 0.3 m IDs 201 and 202 from June 2023 | Only 100 selected, intersections never read | 2 | 206 |
| Six international scenes, first four clear on the same quarter, fifth clear everywhere | 16/64 clear cells, only 1 June retained | 6 | 7,874 |
| Same catalog, all clear | 64/64 after one acquisition, no later date | 3 | 4,826 |
| Same catalog with colour displaced 2 m | Raster grid rejected | 3 | 4,826 |
| All six cloudy | No image, four masks read | 5 | 6,682 |

A second [recorded candidate set](../../tests/fixtures/imagery-choice.json) has eight outline samples and four padding samples. The old code has no cross-source selector. Three tests failed on the missing module before implementation. Two further assertions failed on the four-scene and first-full cutoffs. The shift and sparse guards already passed. The original typecheck and 42 focused USGS, live, global and project tests passed. A partial project replacement was already rejected. That guard must survive the addition of display-only fallback.

### Published Transou example

Enable Aerial in Layers, open Info and zoom seven times on the map. Switch to 3D, select Aerial, wait for the overview and zoom eight times. These are individual baseline runs on local assets, measured from the start of the zoom burst. Counts are cumulative detail-tile reads per page. Footprint sampling is the ground width divided by image width, with rounding at edges. It is independent of physical screen resolution, image sharpness and geodetic accuracy.

| Viewport | View | Delivered raster | ft per sample | Time to patch | Reads | Body bytes |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| 1366 × 860 | Map | 780 × 600 | 0.500 | 1,218 ms | 4 | 287,848 |
| 1366 × 860 | 3D | 1,024 square | 0.861 | 434 ms | 16 | 1,109,294 |
| 375 × 812 | Map | 420 × 496 | 0.905 | 558 ms | 4 | 287,848 |
| 375 × 812 | 3D | 512 square | 2.434 | 274 ms | 8 | 669,873 |

The published image has 0.5 ft samples. The desktop map reached that sampling. The 3D caps bound both views. The phone map was display-limited. At 375 px the legend also obscured part of the attribution. The native 3.125 ft elevation source, projected frame and survey must stay fixed. No independent photographic checkpoints were supplied for this run.

## Acceptance thresholds fixed before implementation

1. Recover all 64 clear cells in the fifth-scene case, zero false clear cells in the sparse case, and exactly 16/64 in the first day's view. Retain multiple dates after a complete first result when the budget permits. Reject the known shift. Recover all eight eligible outline cells across the adjacent images, with zero loss on a tile failure when a permitted fallback exists. No fallback across an exact date or acquisition. Reverse input order and require the same result by ID.
2. Keep 1,024 px per read. Allow at most four adjacent pieces per visible composite up to 2,048 × 2,048 (16 MiB RGBA). Target at most 0.55 ft on desktop 3D and 0.75 ft on phone 3D for the same zoom. Preserve the desktop map's 0.5 ft sampling within rounding and improve or preserve the phone map. Keep at most four active detail reads, close abandoned images and bound retained imagery planes to 24 MiB per active comparison session. Count decoded texture surfaces separately from encoded transfers, JS heap, driver storage and provider memory.
3. Preserve the 35 s initial deadline and 32 requests / 40 MiB total for the study's optional discovery and observations, including further searches. Account separately for authorized visible-window reads, existing analytical requests, elevation and project opt-in. No new billable operation. Report unknown supplier costs. No automatic retries after terminal refusal, retirement or throttling. No later request from an abandoned study. A canceled response must never appear.
4. On the same isolated Chromium run, aim for usable overview within the slower of 3 s or twice the base median, visible detail within 3 s after the burst and a median pan or zoom control response within 100 ms. Record variability and memory high-water observations. A local timing cannot guarantee a network or headset result. No offline limit increases. Keep existing project and scene budgets.
5. No unsupported analytical change. Require compatible registered bands, release, flags and support, at least four distinct valid paired pixels on each side, at least half of the selected samples and matching season. Preserve fill, unknowns and gaps. Quantify a synthetic known change within its encoding precision. Report seam and sharpness measurements only where the input supports a reference. Do not infer subpixel accuracy from a small output pitch.
