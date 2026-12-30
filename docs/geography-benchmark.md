# Geographic comparison benchmarks

> **WI-637 record.** These decisions and measurements describe the earlier revision. See [Phase 2 imagery](imagery-phase-2/README.md) for current selection, service boundaries and test results.

December 29, 2026 · Node 24.13.0 · Chromium 161.0.8219.4 · macOS arm64 · software 2D rendering with WebGL disabled

The adjacent-tile fixture reached bare-earth planning in all six runs of the WI-637 development build. The same fixture opened as a coarse overview in all six runs of the starting revision `38c822d`. Comparing two tiles added about **148 ms** to median time to usable terrain on each viewport. The single-cover fixture retained the same request count and payload. These are local synthetic results. They establish no field accuracy, live latency, service availability or device performance.

## Terrain, imagery and zoom

Each pair below shows the starting revision followed by the development build. Times are medians of three fresh contexts per revision and case. The heap column is the largest sample across all three runs in each group.

| Viewport and input | Terrain ready, ms | Imagery ready, ms | Zoom, ms | Raster requests | Raster body bytes | Sampled JS heap peak, MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1280 × 820, single | 652.6 → 556.3 | 677.5 → 587.0 | 31.9 → 31.9 | 2 → 2 | 872,010 → 872,010 | 56.1 → 54.4 |
| 1280 × 820, adjacent | 553.8 → 702.0 | 588.4 → 715.9 | 31.5 → 31.4 | 2 → 4 | 872,010 → 2,603,810 | 55.7 → 55.3 |
| 375 × 820, single | 561.4 → 563.0 | 589.0 → 600.6 | 32.5 → 31.8 | 2 → 2 | 872,010 → 872,010 | 43.4 → 44.1 |
| 375 × 820, adjacent | 559.3 → 707.2 | 666.8 → 719.2 | 28.7 → 31.3 | 2 → 4 | 872,010 → 2,603,810 | 49.7 → 43.9 |

The [terrain harness](../explorations/data-sources/architecture/benchmark-terrain.mjs) restores a synthetic study at the published example center. One case has a 2 m bare-earth source. The other offers a covering 10 m DEM and two 1 m project DEMs with a common acquisition and vertical datum. The working grid is 2 m in both cases. The two fine halves are 0.2 and 0.3 m above the covering reference. These deliberately simple surfaces test selection and overhead. See the [failure fixtures](../tests/terrain-candidates.test.mjs) for offsets, gaps and incompatible references.

Both startup times begin at navigation. Terrain readiness is the start of optional imagery with the new title and zoom enabled. Imagery readiness is the first check with the aerial control enabled after the synthetic PNG arrives. Zoom includes a click and two animation frames and verifies a changed map extent. Counts include browser requests for elevation and imagery and the delivered GeoTIFF and PNG bodies. They exclude application assets, authentication, HTTP headers and provider calls inside the Worker. Payload sizes reflect uncompressed float grids and a solid-color PNG.

Heap samples come from Chromium every 20 ms and after zoom. Short peaks can be missed. Typed-array backing stores, native decoders and GPU allocations can lie outside this metric. Timing includes local fixture generation, software rendering and automation. The first single-cover desktop trial started in a cold browser. One baseline phone run took 1,150.3 ms for imagery. With this variance and sample size, the single-cover results do not establish a speedup.

## Cost of the additional checks

The [Worker](../worker/usgs.mjs) can make one extra intersection query for an eligible coarse covering DEM. Each advertised pin the [browser](../live-terrain.mjs) reads consumes a fresh authorized request, with up to two upstream catalog reads and one raster export per pin. The two-tile fixture adds two browser starts and 1,731,800 body bytes. At four pins the additional upstream ceiling is 13 calls including discovery. Candidate reads share the existing 48-request, 48 MiB terrain budget and a 12-second comparison deadline. These limits bound work but a slow service can delay startup. No paid provider was used. Production allowance and headroom remain unmeasured.

## Annual land cover and interaction

The [Atlas harness](../scripts/benchmark-evidence.mjs) runs ten fresh contexts per viewport, starting inside an open Atlas. Times include two frames. The final column shows the median retained JavaScript heap increase over each full interaction round after garbage collection. This measures a different quantity from peak heap above.

| Viewport | First year, ms | Next year, ms | Divider drag, ms | Date drag, ms | Cancel, ms | Retained bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1440 × 900 | 64.55 → 70.60 | 67.20 → 65.30 | 48.90 → 48.90 | 47.70 → 47.45 | 31.95 → 31.95 | 291,604 → 312,192 |
| 360 × 800 | 67.80 → 67.45 | 67.35 → 65.95 | 48.80 → 48.85 | 47.80 → 47.75 | 32.35 → 31.80 | 296,038 → 320,318 |

Each round started five NLCD requests and delivered three 26,600-byte TIFFs. Two requests stalled until cancellation. Moving the divider and changing the displayed date required no additional requests. In the [geometry benchmark](../scripts/benchmark-annual.mjs), both versions matched the reference predicate on all 25,600 cells for each of five outlines. Median times over 25 runs were unchanged at 0.3, 1.7 and 5.4 ms for 4, 256 and 1,024 vertices and 0.4 ms for both orientations of the concave outline.

## Repeat locally

Use the [project environment](../AGENTS.md) with Node 24, local dependencies and Chromium. Build both revisions in separate clean checkouts. Run the terrain harness from this revision, substituting the reference checkout path. Run the two existing Atlas scripts from each corresponding checkout. Keep other benchmarks idle during measurement.

```sh
npm run build
node explorations/data-sources/architecture/benchmark-terrain.mjs /path/to/38c822d 3
node explorations/data-sources/architecture/benchmark-terrain.mjs . 3
node scripts/benchmark-annual.mjs
node scripts/benchmark-evidence.mjs
```
