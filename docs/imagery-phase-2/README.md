# Choosing imagery for a property

**Hosted availability.** Invited users can search eligible regional aerial imagery, USGS and USDA NAIP, and Sentinel-2. Regional searches require a separate choice under **Review lookup**. Hosted HLS results are visual references for evaluation with non-sensitive areas. Native HLS comparisons require the [local preview](../project-service.md#imagery-routes-and-access).

**Start with [Imagery choices](controls.md).** For a ditch or fence, check **Finest detail** and probe both sides of the feature. To check conditions at a particular time, choose the acquisition or season before comparing. A photograph that looks sharper can be unsuitable for measuring change.

In **Property atlas**, choose **Fields → Source → NASA HLS vegetation indices** to compare greenness where both dates have valid observations or **Water → Source → NASA OPERA DSWx-S1** to inspect radar previews. Read the disclosure above **Load Greenness** or **Load Radar water**. Once the layer loads, open **Source & access** to review the details before refreshing.

The planner can identify the winning sample among the eligible observations it actually checked. A provider can have another flight, a missing footprint, or a clearer scene outside the search period or budget. Read **Why this image?** for the search limits, alternatives, gaps, sampling and credit. Check stable landmarks in the field before relying on the apparent position of a feature.

## What changed since WI-637

| Question | Where to look | Controlled result or limit |
| --- | --- | --- |
| Can a coarse covering image hide better pieces? | [Selection](selection.md), [aerial reader](pixels.md) and [optical experiment](optical-benchmark.md) | Two adjacent images with 0.25 m sampling replace the 1 m overview where supported. If one tile fails, the other stays sharp. The original fills the missing side only when eligible. |
| How far can I zoom? | [Map and 3D](rendering.md) and [contour display](contour-performance.md) | Up to four adjacent display crops of at most 1,024 × 1,024 pixels form a window up to 2,048 × 2,048 pixels. Each crop can trigger several requests against the zoom budget. Finer camera zoom cannot add source information. |
| What day is this image from? | [Aerial evidence](aerial-photography.md), [satellite evidence](sentinel.md) and [timeline](timeline.md) | A flight interval, a tile record and an exposure day have different meanings. Selecting one date keeps gaps. The fifth-scene test changed from 16 to 64 clear samples out of 64. Its first day still has 16. |
| How do I compare a smaller area? | [Divider, opacity, probes and clipped area](timeline.md) | Both sides share the same map and camera. Read the contributors, masks and valid area inside the selected outline. RGB differences are visual. |
| Which measurements are supported? | [Image registration](registration.md), [NC four-band window](nc-analysis.md), [native HLS delivery](hls-service.md) and [indices](indices.md) | Relative NC greenness is uncalibrated. Registered HLS supports NDVI, NDMI and MNDWI with quality checks. A paired NDVI estimate requires compatible grids, dates and enough distinct common samples. A resized reference is visual only. |
| What reached a real provider? | [Delivery decisions](sources.md) and [transfer measurements](transfer.md) and [overview masks](overview-codecs.md) | The local experiments use the published Transou imagery and synthetic transports. They cannot establish live uptime, endpoint behavior, current local coverage or field accuracy. |

## Permissions follow the study

Check [source, delivery and operation](sources.md) separately. Opening another recipient's review sends nothing. Confirm a named lookup to share a study rectangle, which can reveal the property. The hosted Worker checks the invitation and current session before provider access. The study cancels stale reads on replacement, account change, access loss and the first successful private save. An ordinary gap, provider refusal, rate limit and expired session have different recovery paths.

The display preview has no project, AI, print, offline or field destination. The original can still use its existing permitted paths. A sharper project JPEG requires a separate save choice, a complete registered frame and a valid original grant. The project omits imagery with known gaps because JPEG would hide them. Ordinary gaps leave the original visible in the open tab and the saved property retains the available dates and coverage. If the catalog or a quality check contradicts the original, it becomes a [visual reference](controls.md). New copies omit that image and its disputed coverage. The 3D camera discards a recording if a restricted layer arrives. It waits for an exportable frame before allowing capture again. [Project operations](../project-service.md) and [the workspace](../workspace.md) explain first save, offline access and account changes. There is no new snapshot, project, scene or Quest schema.

The optional **Reference maps** in Layers include a separate 2021 Sentinel-2 composite. Select a map for the current study. An old preference cannot request it on another study. Changing accounts or returning through browser history clears the overlay. The [controls guide](controls.md) covers retry and refusal.

## Reproduce the evidence

Use Node 24, local dependencies and Playwright Chromium. Run from the repository root. Keep captures, unfiltered test logs, private studies and downloaded source data outside the checkout. The fixture servers use loopback or intercepted requests. The following checks do not require a live account.

~~~sh
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA
python3 .agents/check_pack.py
npm ci
npm run typecheck
npm run build
python3 explorations/data-sources/catalog/check.py
LANDFORM_OFFLINE_BROWSER=1 node --test --test-concurrency=2 tests/imagery-*.test.mjs tests/atlas-*.test.mjs tests/nc-imagery.test.mjs tests/project-{imagery,evidence}.test.mjs tests/live-terrain.test.mjs tests/global-terrain.test.mjs tests/reference-imagery-worker.test.mjs
LANDFORM_OFFLINE_BROWSER=1 node --test --test-concurrency=2 tests/browser/imagery-*.test.mjs tests/browser/atlas-*.test.mjs tests/browser/project-imagery-staging.test.mjs tests/browser/nc-imagery.test.mjs tests/browser/terrain-progress.test.mjs tests/offline-browser.test.mjs
node scripts/imagery-benchmark/optics.mjs
node scripts/imagery-benchmark/overview-codecs.mjs
node scripts/imagery-benchmark/transfer.mjs
node scripts/benchmark-imagery.mjs
~~~

For a paired comparison, build WI-637 at `33f054c1becab244620a5dd946eb2f80bd4853ed` in a separate checkout. Use the Phase 2 harnesses for both revisions. Set `BASE` to that checkout and `OUTPUT` to a directory outside version control. Keep the two browser runs sequential on the same host and confirm the source fixture digests match.

~~~sh
node scripts/imagery-benchmark/transfer.mjs --root "$BASE" --root . --iterations 5
node scripts/benchmark-imagery.mjs --root "$BASE" --iterations 3 --json "$OUTPUT/before.json" --screenshots "$OUTPUT/before"
node scripts/benchmark-imagery.mjs --iterations 3 --json "$OUTPUT/after.json" --screenshots "$OUTPUT/after"
~~~

Measure latency to the first usable view and the finest eligible window separately. Report the pan and zoom handlers and the two-frame response, including slow runs. Bitmap and canvas byte estimates can overlap the output. Sampled JavaScript heap excludes some native and GPU allocations. The [baseline and thresholds](baseline.md) precede implementation. Compare identical source samples and dates before attributing an improvement to the renderer.

## Integration and review

- The [work item](../work.md#choose-imagery-for-a-property--phase-2), [design](design.md), [decision](../decisions/006-imagery-views.md), [reviewed plan](plan.md), [design review](review.md) and [integration checklist](interfaces.md) document the scope and owners.
- Replay the [candidate table](../../tests/fixtures/imagery-choice.json) independently. Predict winners by ID before inspecting the selector. Repeat in reverse order, remove a neighbor, isolate one day, include a shifted observation, exclude padding and check an analytical abstention.
- Use the [full profile and native gates](plan.md#5--replay-and-verify-the-frozen-revision-15) in addition to the focused checks. Verify two consecutive builds, tracked assets and a clean tree. Keep browser emulation, native host checks, physical phone and headset acceptance separate.
- Record the base, final commit, exact test evidence, independent review dispositions, screenshots, limitations and costs with the handoff for that revision. A local run supplies no approval to merge, deploy, install on hardware or activate a provider commercially.
