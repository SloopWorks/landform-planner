# How a loaded image wins at one point

[Decision](../decisions/006-imagery-views.md) · [Selector](../../landscape/imagery-choice.ts) · [Replay fixture](../../tests/fixtures/imagery-choice.json) · [Grid and checkpoints](registration.md)

A choice describes only the permitted observations loaded on a common grid. A service must authorize each request and the reader must verify the grid before selection. The selector makes no requests. Time and bytes spent acquiring a plane count against the study budget. A quicker reply or smaller transfer gives no advantage during selection.

## Eligibility

Check registration, source availability, plane lengths, positive finite sample spacing and time filters before comparing pixels. Only an original overview with known delivered spacing can remain as a last resort when native spacing is unknown. The [original US aerial](pixels.md#checking-the-us-overview) also needs verified alpha and a supported center. Require opaque samples. Sentinel-2 also requires its matching [scene classification](../imagery-fusion.md#inspect-a-single-day) to report vegetation, non-vegetated ground or water (4, 5 or 6). Aerial coverage has unknown clarity. A zero clear count on aerial imagery gives no evidence of clouds.

An acquisition ID or collection limits eligible records. An exact day must match the exposure at that center. Satellite days use UTC. A one-based flight code picks its own day. Zero leaves the day unknown even if the tile carries a date. Without an exposure map, the verified flight day applies. An inclusive month range also accepts a known acquisition interval wholly inside it when there is no exposure map or flight day. A release year, season description or overlapping interval cannot establish an exact day. No other date shows through a gap.

## Ranking eligible observations

Read each row from left to right and stop at the first difference. A known native spacing always outranks an overview with unknown native spacing.

| Priority | Comparison order |
| --- | --- |
| Finest detail | Fewer quality flags, finer sampling, stronger alignment evidence, more precise date, classified clarity, later date |
| Most recent clear view | More precise date, classified clarity, fewer quality flags, later date, finer sampling, stronger alignment evidence |
| Scientific analysis | Withhold all display RGB. Use the [analytical comparison checks](../property-atlas.md#compare-two-dates) in Property atlas. |

- Compare the largest of native spacing, delivered spacing and any measured resolved detail, in metres. Prefer finer native sampling on a tie. Unknown optical sharpness stays unknown.
- Prefer independently checked registration to grid-only alignment. Compare smaller reported residuals, then smaller reported position uncertainty. Missing values follow reported values. These are tie-breaks for display. They establish no new accuracy or measurement claim.
- Prefer an exact day, then a bounded period, then a nominal NAIP tile date, then an unknown date. Compare two periods by their start dates without claiming to know which exposure happened last.
- Resolve remaining ties by more eligible centers inside the outline, then by ascending observation ID. Zoom counts centers within the requested window that are also inside the outline. Padding cannot increase the count. In Property atlas, each date uses the study outline. The comparison square limits support counts without reranking the two images.

The source byte indexes the original observation and therefore its date and class. A value of 255 leaves a gap. A separate byte marks fallback when a preferred observation with usable coverage in the area lacks a sample here. Differences in coverage or ID alone do not mark a neighboring tile as fallback.

## When zoom changes the candidates

The working grid can miss a narrow tile or flight. Preview winners help order reads. A competing tile can have valid samples in one part of the preview and be the only eligible source for a second, disconnected part at zoom. Recheck it on the finer grid. Skip a competing aerial read only if the current window has strictly stronger evidence at every destination center. A tie that still depends on coverage or ID can change on that grid. A flight day can appear between preview centers, or a newer exposure can have a gap there. Recheck competing flight maps under **Most recent clear view** and on a sampling tie under **Finest detail**. The [NC tests](../../tests/imagery-library.test.mjs) exercise both cases at equal nominal pitch and in both discovery orders. A uniform older edition can still use its cached pixels where the visible winners rule it out. Reapply the same preference, coverage and date checks at the new centers. The [zoom examples](../../tests/imagery-zoom.test.mjs) include a newer 0.6 m strip between 0.8 m centers. A sample that was finer in the overview cannot hide a newer eligible neighbor at the requested scale.

The same comparison limits Sentinel reads. If even the native colour grid would lose at every destination center, the browser can skip the scene. A gap, a better candidate or a tie still requires checking the local mask. **Most recent clear view** starts with the winners visible in the preview, including satellite scenes already at native pitch. In a [four-pan regression](../../tests/imagery-sentinel.test.mjs), five clear days and a western NAIP tile compete. **Finest detail** uses four aerial reads and no Sentinel reads. All four 40 m windows deliver 0.3333 m samples. **Most recent clear view** uses eight Sentinel reads and no aerial reads. With only the eastern aerial tile available, the western windows still receive the clear satellite coverage.

## When evidence changes

A day or scene ID alone cannot identify the version of a mask. On a repeat search, a verified change to the [primary aerial record](pixels.md#footprints-and-flight-days), Sentinel-2 grid, classification, color or valid samples invalidates the earlier observation. The planner re-evaluates alternatives at each center. A selected day stays selected, even if that leaves an empty view. A conflicting zoom read can disprove a scene, but cannot replace the entire study with its crop. An earlier lookup still in progress skips the disputed scene or tile, even when it already decoded those samples. Other observations can finish. Start a new search to check the disputed record again.

Cancelling before any new result, a temporary failure without contradictory evidence or an unchanged catalog leaves the current zoom image and probe intact. History and remaining budgets still update. Admitting new evidence, withdrawing old support or linking an existing image to a new zoom source can change the display.

An individual record selection applies to that version of the observation. If a publisher replaces a tile under the same identifier, the old choice stays marked **no longer verified**. The replacement is a separate choice. Changing priority cannot authorize it. A correction to a flight boundary on the same photograph changes its day evidence without silently choosing a different photograph.

**Original overview** shows the unchanged starting image. Choosing it while the first preview is decoding keeps it on screen through automatic discovery. A new manual lookup can reopen the preview.

When a conflict invalidates the original's support, that image is a visual reference. A complete catalog that establishes a gap blocks the unmasked project JPEG even if preview decoding failed. This also invalidates a save staged before the gap was known. The planner withholds unsupported local readings. A replacement stays in the temporary viewer. The browser records which Sentinel scene IDs contributed to that image, including same-day tiles. Correcting an unused alternative leaves the original eligible. Even a single contributed pixel makes a changed observation relevant to the original.

## Reproduce the result

With Node 24 and the [isolated environment](../../AGENTS.md), run the correctness tests and then measure the selector separately.

```sh
./node_modules/.bin/tsc -p tsconfig.json
node --test tests/imagery-choice.test.mjs tests/imagery-phase2.test.mjs tests/imagery-inspect.test.mjs tests/imagery-acquisition.test.mjs tests/imagery-refresh.test.mjs tests/imagery-zoom.test.mjs tests/imagery-sentinel-changes.test.mjs
npm run build && node --test tests/browser/imagery-revision.test.mjs tests/browser/imagery-crop-stability.test.mjs
node --test --test-name-pattern="a million sample centers" tests/imagery-choice.test.mjs
```

The recorded property has eight inside centers. In both input orders, each county half wins four by detail. The national image wins all eight by recency. Removing the eastern half leaves four national fallback centers. Selecting 12 June 2023 instead leaves four gaps. The displaced image and padding contribute zero inside centers. Analysis withholds all eight.

On 29 December 2026, Node 24.13.0 on macOS arm64 took 64.3, 64.2, 51.8, 50.1 and 50.9 ms for five isolated selections (median 51.8 ms). The synthetic 1,024 × 1,024 grid has four dated Sentinel masks with progressively less clear area. Each date wins 262,144 centers. The input planes occupy 20 MiB and the two output indices occupy 2 MiB together. These timings start after fixture setup and exclude downloads, decoding, rendering and interaction. They provide no evidence of field accuracy or browser latency.
