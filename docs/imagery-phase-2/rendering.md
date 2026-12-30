# Map and 3D imagery windows

[Design](design.md) · [Starting measurements](baseline.md) · [Display boundary](../decisions/006-imagery-views.md)

### What changes on screen

The study keeps its original overview. A temporary view can supply a different overview, a detail reader and local probe labels. A view with no URL hides all photography. On a date or priority change, Map removes the old image and 3D clears its textures, saved frame and animated background. The camera and installed ground stay in place. Navigation can request more detail after the change. A selected view can also display when the original overview failed.

The active view owns both the overview and the detail. Transparent pixels reveal that view's permitted overview or terrain. Map and 3D use the same north-up window, measured east and south in local feet at pixel edges. A probe uses the owner of the displayed cell, including at a shared edge. An empty detail lookup defers to the overview readout. A failed or misaligned tile leaves its neighbors in place. A coarser neighbor retains its own sampling and the window reports mixed detail. These display samples do not enter measurements.

Map, 3D and the print sheet pause [the 2021 Sentinel-2 reference](../../tests/browser/imagery-reference-lifetime.test.mjs) and its credit during temporary previews and **Fields → Study imagery**, even at zero opacity. This keeps gaps visible without hiding hillshade or other overlays. To restore a loaded reference without another request, choose **Original overview** in Info or Property atlas. If the original coverage changed, switch the base to **Hillshade**.

A very narrow tile can intersect a study without containing any preview center. When the delivered pixels already represent the finest available pitch, a second acquisition would add nothing. Map and 3D can instead [recover a clipped center](pixels.md#sampling-a-cached-window) locally. Only the texture window snaps to the original pixel edges, with independent row and column counts. The ground mesh and survey keep their own bounds. A missing or ambiguous satellite mask stays blank. The [narrow-strip test](../../tests/browser/imagery-seams.test.mjs) checks a 506 by 500 delivery on a 640-column comparison, the contributing credit, the two texture axes and zero additional requests.

If a finer source exists, both cameras allow refinement when its target spacing is less than 99% of the preview spacing. Rounding down a short dimension can erase that difference. When a single live read fits at native spacing but would lose the improvement to rounding, the planner pads the photograph to whole samples within the study. The survey stays fixed. The [Map and 3D test](../../tests/browser/imagery-seams.test.mjs) recovers a 30 cm flight in a 30.6 cm strip between preview centers 30.94 cm apart. It checks the delivered colors, the date at the probe and the final 3D texture.

### Read the dates at zoom

The Map and 3D badge summarizes the selected overview and its installed detail. **Multiple dates** means at least two verified days contributed. **Some dates unknown** means a dated image appears alongside imagery without a verified day. Open **Legend & sources** to read the dates and credits. **Info** shows the same dates while a preview is zoomed. If more than four days contribute, the key shows the earliest and latest with the number of distinct days. Use **Inspect map center** or tap the map for the exact source at a point.

The numeric badge gives the output grid spacing. A decoded image may be coarser. In the [pyramid test](../../tests/imagery-sentinel-pyramid.test.mjs) a 12 km window covers 1,024 output samples at about 11.72 m intervals. Those samples come from the 20 m level of a 10 m product. A smaller 9 km window resolves the 10 m level. **Mixed detail** covers windows with different decoded spacings even if they share one product ID and the same output grid. The window summary omits a single spacing in that case. Inspect a point for its delivery.

An image ID and its observed day travel with each completed patch. Several Sentinel days in one year share one credit. Conversely, a single NC OneMap tile can cross several flight days. Unknown exposure areas keep their own status. Opaque black NAIP fill and partial alpha defer to the permitted original underneath. Fitting the study, resetting the camera or changing the selection removes the previous detail and its dates. The print sheet still uses the original overview.

### Limits and lifetime

- Map requests enough samples for its viewport with 1.5× headroom at device pixel ratio 1, capped at 2×. The 3D detail texture can use up to 2,048 pixels per dimension, subject to the device texture limit. The elevation pass keeps a single window of 512, 768 or 1,024 pixels. It keeps the existing mesh, survey and coverage checks.
- The display path splits a live image on shared pixel edges into at most four crops, each at most 1,024 pixels per dimension. Two crop readers run concurrently. The first valid piece can appear while the rest load. The final texture uses the requested footprint regardless of arrival order. A reviewed view checks masks on the shared display grid even in a piece covered only by a coarser neighbor. A fine flight on another part of the screen cannot move a cloud edge or add optical detail here. The original project and analysis requests keep the single 1,024-pixel limit.
- A 2,048 square RGBA surface costs 16 MiB. The 3D cache keeps at most 16 MiB of decoded image surfaces across five entries, or just the current entry for a selected view. A selected window's two-byte lookup indices can add up to 8 MiB. Source planes, in-flight decoding, the GPU texture and browser allocations are separate. Hiding selected 3D imagery releases its detail before returning to Map.
- Transou uses up to four local 512-pixel tile readers with an 8 MiB compressed cache. The renderer joins source pixels before resampling. Large inputs use a reusable scratch canvas capped at 2,048 pixels per dimension with overlap at the internal cuts. The completed texture and scratch canvas each have a separate 16 MiB ceiling. A missing tile uses its matching parent quadrant when present.
- A new camera window supersedes pending work. If it completes without an image, Map removes the previous detail, clip, point readout, credit and pitch. A delayed reply from an older window cannot restore them. A change in study, authorization or view invalidates previous results. Context recovery restores the selected overview and camera, then waits for navigation before reading more of that view. The packaged example can restore detail from local assets.

### Zooming on a large property

Center the feature, then use **Zoom in**, the wheel or a pinch. On a live study with finer eligible imagery, Map and 3D can continue past their usual 12× and 64× limits. Pause for the new window and compare **At the probe** with the map badge. Each settled window uses the same study allowance of 32 zoom reads and 64 MiB. An outage, a gap or an exhausted allowance can leave coarser imagery in view. Use **Fit study area** or **Reset 3D camera** to return to the overview.

Both cameras aim to show a native sample across at least one CSS pixel. Map allows for padding on both axes independently of the survey cell size. The 3D limit accounts for the tilt, the diagonal of the ground footprint, the next half-octave window size and the available texture size. These are flat-ground estimates. Relief can expand a visible window. Magnification stays bounded at 16,384×. A coarser flight preserves the current camera and allows a gradual zoom out. Restoring a saved live Map viewport retains its bounded geometry and confers no regional lookup permission. Packaged, imported and offline cameras retain their usual limits.

The [large-property test](../../tests/browser/imagery-deep-zoom.test.mjs) uses intercepted Worker requests, synthetic CT ECO 2023 responses with 0.0762 m nominal spacing, Chromium and SwiftShader. Measurements below are metres per displayed image sample at the center of a square outline, using the coarser axis. The earlier camera is `1d5101c`. The test checks the request grids, rendered SVG image, WebGL pixels, source at the probe, Map screen scale and 3D ground movement. The small differences from nominal spacing come from whole rows and columns. These fixtures establish neither optical sharpness nor location accuracy.

| Outline | Viewport | Map before → after | 3D before → after | Final reads, Map / 3D |
| --- | --- | ---: | ---: | ---: |
| 3 km | 1280 × 820 | 0.26291 → 0.07638 | 0.10632 → 0.07624 | 2 / 4 |
| 12 km | 1280 × 820 | 1.05164 → 0.07627 | 0.42529 → 0.07624 | 2 / 4 |
| 12 km | 360 × 820 | 2.18625 → 0.07627 | 0.60152 → 0.07624 | 1 / 1 |

### Local checks

Run `node --test --test-concurrency=1 tests/browser/imagery-sentinel-zoom.test.mjs tests/browser/imagery-seams.test.mjs` after building. These synthetic checks cover an older clear observation between cloudy samples, same-year and cross-year credits, a narrow NC exposure or unknown day inside one tile and the return to the overview. At 320, 375 and 1,280 CSS pixels the open key leaves the zoom controls, badge and credit clear in both Map and 3D.

After an isolated build, run `node --test tests/browser/terrain-detail*.test.mjs tests/browser/imagery-deep-zoom.test.mjs tests/project-imagery.test.mjs` and `node scripts/benchmark-imagery.mjs`. The [synthetic checks](../../tests/browser/terrain-detail-imagery.test.mjs) include a missing quadrant, alpha, a shifted edge, a late fine reply after a coarser neighbor, retirement, delayed results across date changes, a missing original, hidden textures, WebGL recovery and a separate elevation request. The [packaged example](../../tests/browser/terrain-detail.test.mjs) checks real tile joins and scratch release.

An isolated development pass on 29 December 2026 used the [baseline](baseline.md) inputs, Chromium 161 with SwiftShader and the two renderer files overlaid on a local build. The table reports delivered ground spacing. Counts include earlier packaged detail reads on the same page.

| Viewport | View | Earlier ft per sample | Current raster | Current ft per sample | Local reads | JPEG body bytes |
| --- | --- | ---: | --- | ---: | ---: | ---: |
| 1366 × 860 | Map | 0.500 | 780 × 600 | 0.500 | 4 | 287,848 |
| 1366 × 860 | 3D | 0.861 | 1,762 square | 0.500 | 16 | 1,109,294 |
| 375 × 812 | Map | 0.905 | 630 × 744 | 0.603 | 4 | 287,848 |
| 375 × 812 | 3D | 2.434 | 2,048 square | 0.609 | 36 | 2,433,674 |

The phone 3D run used 2,433,674 cumulative JPEG bytes, up from 669,873. Its largest canvas fell from 24,860,196 bytes in the first prototype to 16,777,216 bytes after splitting the scratch surface. Both viewports reached at most four concurrent packaged responses and 1 MiB of observed live tile bitmaps. Both released the held crop with zero stale texture uploads. In this development pass 3D detail appeared within 0.8 seconds. Map controls exceeded the 100 ms two-frame target. Use the integrated benchmark for final timing. This check used local files, zero live provider calls and no independent photographic checkpoints. The 0.5 ft source pitch describes sampling. Resolved detail, field accuracy, actual phone performance and driver memory remain unverified.

### Verified gaps at zoom

A live overview can remain magnified after changing the acquisition, without reading another crop. Map and 3D use the nearest sample to keep a transparent cell clear of a neighboring photograph. The [fixed-zoom replay](../../tests/browser/imagery-seams.test.mjs) compares the actual screen with the terrain underneath one fifth of a cell into the gap on desktop and phone.

A registered display crop can set `replace` when it already contains every permitted fallback for its window. In that case a transparent sample shows terrain, even if the stretched overview appears to cover the same point. The probe can report the gap from the crop's own lookup. A pending, displaced or failed neighbor keeps the permitted overview. Crops without this flag retain the earlier transparent overlay behavior.

The first and final paints each carry four coverage flags in northwest, northeast, southwest and southeast order. An unsplit row or column owns both halves of its axis. Map clips only the overview under those completed replacements and preserves individual samples when magnified. The 3D shader uses the same flags over the registered texture. The displayed crops contribute distinct source credits in tile order. Only the active view holds these temporary labels, and clearing a crop removes its labels and clipping.

Run `node --test --test-concurrency=1 tests/browser/imagery-replacement.test.mjs tests/browser/terrain-detail-imagery.test.mjs` for the [rendered pixel checks](../../tests/browser/imagery-replacement.test.mjs) and existing detail journeys. The synthetic Chromium checks reproduced the older overview at the join in both views before the fix. They now check both sides of that join, a missing neighbor, single-axis splits, a magnified single-sample gap, a fully transparent replacement and a delayed response after a date change. These checks use local canvases and SwiftShader. They do not measure field accuracy.
