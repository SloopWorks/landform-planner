# Terrain window geometry and lifetime

30 December 2026 UTC · Synthetic data · Node 24.13.0 · Chromium 161.0.8219.4 · WebGL 1, ANGLE Vulkan SwiftShader

With Playwright and its Chromium installed, run these commands serially from the repository root. The offline page loads three local scripts directly. The baseline reads those scripts from commit `b521b218685a3ac4d298dcdde04d0a0f102e2206` with `git show`. The worktree run first denies `OES_element_index_uint`, then allows it. No build or server is required.

```sh
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA
export LP_NUM_THREADS=2
node explorations/terrain-phase-4/display/benchmark.mjs --baseline
node explorations/terrain-phase-4/display/benchmark.mjs
node explorations/terrain-phase-4/display/benchmark.mjs --windows
```

## How much shape survives?

A 1,024 × 1,024 grid at 1 ft spacing rises 1/32 ft east and falls 1/64 ft south per cell. Each feature moves one column east every four rows. The independent triangle calculation reads the renderer's position and index uploads and checks 32 × 64 central grid centers against the input. These are 2,048 display checks per complete surface and **zero independent field controls**. The camera uses −32° azimuth, 36° elevation, 18× zoom, 2× relief and a 512 × 512 canvas. Both paths cover the same 256 ft square. The camera matrix projects 1 ft of vertical displacement to 9.277 px. Projected displacement ignores occlusion and viewport clipping.

The original renderer and 16-bit fallback both used 1.455 ft pitch. The table gives their signed mean, RMS, nearest-rank 95th percentile of absolute error and maximum absolute error. **With the extension the pitch reached 1 ft and every listed residual was zero.** Between-center error remains unmeasured.

| Surface | Bias ft | RMSE ft | p95 ft | Max ft | Max projected px |
| --- | ---: | ---: | ---: | ---: | ---: |
| Plane | −3.0e−10 | 1.65e−6 | 2.86e−6 | 3.34e−6 | 0.000031 |
| 6 ft step | −0.000857 | 0.4441 | 1.0661 | 3.0651 | 28.43 |
| 6 ft ridge, 2 ft drop per column | +0.000092 | 0.3022 | 0.7159 | 2.0909 | 19.40 |
| 6 ft channel, one column wide | −0.000275 | 0.7199 | 1.8750 | 5.0826 | 47.15 |

On a separate 20% eastward rise, one missing column left 64 missing centers. The shader withholds slope tint beside the void on both index paths. The benchmark checks the uploaded support flags and a supported vertex farther west. Neither mesh crossed it. The fallback retained triangle support at 1,920 of the 1,984 valid centers and the refined mesh retained all 1,984. Interior plane normals deviated by at most 0.000448° and 0.000002° respectively after relief scaling. Complete meshes shared the same vertex indices across every internal edge, giving zero seam step. Checks include windows clipped at opposite study corners, wall counts and draw index width. Zoom and pan left all input elevations intact.

| Zoom and case | Pitch ft, fallback → capable | Capable vertices | Triangles | Uploaded mesh bytes |
| --- | --- | ---: | ---: | ---: |
| 12× plane | 2.057 → 1.131 | 138,304 | 266,442 | 8,729,464 |
| 18× plane | 1.455 → 1.000 | 98,516 | 188,490 | 6,202,520 |
| 64× channel | 1.000 → 1.000 | 21,360 | 38,854 | 1,087,524 |

At 64× both paths reproduced every tested channel center and used 16-bit indices. Bytes count one uploaded vertex and index pair including walls. Process peaks, hardware frame times and field accuracy are outside this test.

## Request lifetime

The local geometry run made zero network requests and a 0.1 px pan did not rebuild the window. A separate 128 × 128 canvas used a synthetic 4 ft survey and an in-memory elevation responder. Hiding the view aborted the held request. Its late response closed without installation. Reopening and moving among six windows reused a revisited window and evicted the oldest from the five-entry cache. Retirement while hidden restored the working grid. All seven responses closed exactly once. No imagery requests or network transfers occurred.
