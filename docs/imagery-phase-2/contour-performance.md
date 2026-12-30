# Drawing contours while imagery loads

[Rendering](rendering.md) · [WI-637 measurements](baseline.md) · [Browser checks](../../tests/browser/imagery-contours.test.mjs)

The Transou map was sending every terrain contour to the SVG painter on each movement, even when the visible ground occupied a small fraction of the survey. A pan handler returned in about 1 ms, but two animation frames could take more than a second in Chromium with SwiftShader.

## Display boundary

At less than a quarter of the terrain area, [graphics.js](../../graphics.js) uses CSS `d` to draw contiguous runs of the original contour vertices. A segment is skipped only if both endpoints are beyond the same edge of a padded window. This retains crossings with both endpoints outside the screen and keeps joins away from the cut. The padding extends an eighth of the view on each side plus 0.1 ft for SVG rounding. Pans shorter than a sixteenth of the view can reuse the window at the same scale.

The full SVG `d` attributes remain available to the project preview. The print sheet, labels, contour generation, terrain mesh and AR data keep the original geometry. Browsers without the CSS path override continue to draw all contours. Switching units or interval rebuilds the display from the corresponding level lines. Returning to the overview clears overrides and restores the original markup.

A planning line and its transparent hit path use the same display geometry. If the whole line lies beyond one padded edge, both skip drawing. Exactly horizontal or vertical transects can use their endpoints when every rendered point stays on the same axis and never reverses. This preserves dash phase. Bends, reversals, disjoint segments and separate ground marks retain their geometry. No new requests, observers or survey calculations are involved.

## Matched development run

On 29 December 2026, the [benchmark](../../scripts/benchmark-imagery.mjs) used a frozen local Phase 2 build before and after replacing only `graphics.js`. Both passes ran the published Transou example offline with Node 24.13.0 and Chromium 161.0.8219.4 on macOS arm64, SwiftShader, DPR 1 and three fresh contexts per viewport. These medians include two animation frames after a keyboard pan or zoom-out click following the 3D visit. The detail clock starts at the separate seven-click Map zoom burst. Times are in milliseconds.

| Viewport | Pan before → after | Zoom before → after | Map detail before → after |
| --- | ---: | ---: | ---: |
| 1366 × 860 | 1,396.9 → 94.3 | 1,496.5 → 94.2 | 776.1 → 233.5 |
| 375 × 812 | 799.3 → 47.0 | 775.4 → 37.7 | 383.3 → 237.6 |

Both control medians met the 100 ms target at each size. Desktop pan ranged from 83.4 to 98.6 ms and zoom from 93.1 to 100.9 ms. At phone width, pan ranged from 41.6 to 351.1 ms and zoom from 35.4 to 41.8 ms. Three runs give limited evidence about occasional stalls. These figures describe software rendering on this host. Physical device performance and image registration need separate checks.

The two builds transferred exactly the same detail imagery. The map used four reads and 287,848 bytes at each width, producing 780 × 600 and 630 × 744 rasters respectively. Through the 3D visit, cumulative detail reads and bytes were 16 and 1,109,294 on desktop, 36 and 2,433,674 at phone width. The 3D composites were 1,762 and 2,048 px square. All six delayed results closed without a stale upload.

The complete local run through the 3D view still used 62 and 82 successful requests respectively, with 4,233 additional bytes of JavaScript. The largest sampled JS heaps changed from 148.7 to 117.8 MiB and 159.5 to 118.0 MiB. A 20 ms sampling interval can miss peaks. The heap excludes native image and GPU storage.

## Boundary stroke and photo refresh

A second pass addressed a dashed outline that remained expensive even when the entire screen was inside the field. The painter checks every edge, including the closing segment, against the padded rectangle. If each edge lies wholly beyond one of its sides, skip the stroke only. Keep the original polygon, fill, labels and selection geometry. A crossing segment, a printed view or a return to the overview restores the stroke.

Two runs per variant in opposite order, three observations each, compared the same build with and without this last change. Desktop pan and zoom medians fell from 98.05 and 102.25 ms to 67.00 and 59.95 ms. At phone width, 43.20 and 33.85 ms became 36.95 and 33.20 ms. Phone detail took 245.1 ms compared with 231.4 ms. The six paired screenshots were byte-identical. The sampled JS peak varied by run, including an increase from 118.4 to 175.8 MiB on the phone. These results establish no memory saving.

In 3D a new photo on the existing terrain window keeps the same mesh. [The upload check](../../tests/browser/terrain-detail.test.mjs) holds the photo response until after the mesh change and counts the WebGL index transfers on both sides of its arrival. A new elevation plane or window still requires a new mesh.

## Repeat the comparison

After a normal build, keep a copy of `dist/` in a separate directory for each variant. To isolate this change, vary only `dist/graphics.js`. Use a different output file outside Git for each pass. Compare the fixture digests and check the control ranges along with the medians.

```sh
node --test tests/browser/imagery-contours.test.mjs
node scripts/benchmark-imagery.mjs --root "$BUILT_CHECKOUT" --iterations 3 --json "$OUTPUT_FILE"
```
