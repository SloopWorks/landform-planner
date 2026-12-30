# Review record · Terrain Phase 4

## Integration boundary

Work started from committed Phase 2 `b521b218685a3ac4d298dcdde04d0a0f102e2206`, which contains WI-637 `33f054c1becab244620a5dd946eb2f80bd4853ed`. The initial work remains on `feature/terrain-phase-4-lidar` at `ce893e23accb563457600f2c863da6d202e9a7e7`. The starting research checkout and peer worktrees were left alone.

**Review `feature/terrain-phase-4-lidar-p2-c39f882` against `c39f882430c5fde5af9367301e5508ca22d75705`.** This is the committed Phase 2 snapshot at dependency freeze. No accepted integration tip containing it was available. Its last change checks imagery flight days and support on sampling ties. Only the generated bundle overlaps the terrain patch in this last dependency change. The replay took only committed Phase 4 files into a fresh worktree and regenerated the bundle. Earlier Phase 2 work shares app.js, landscape/index.ts, live-terrain.mjs, terrain3d.js, tests/live-terrain.test.mjs and the layer guide. Keep the photo window independent of the registered elevation bounds.

The second replay is preserved on `feature/terrain-phase-4-lidar-p2-486a1f1` at `a480cc48deb95e4f129789a164d68903734050ff`, based on `486a1f140c6d76a8eca3dae0b71800928800ce76`. It includes corrections from independent review of `9364adc`.

The previous replay is preserved on `feature/terrain-phase-4-lidar-p2` at `3c14dbe1fc26d098a61fe156537fd4f9ab0a4345`. The reference for that branch is `ed469aa7487915527aa3e39b286fed9df77d69be`. The newer Phase 2 commit changes imagery and account lifetimes, including shared integration files `app.js` and `landscape/index.ts`. No accepted integration tip containing this dependency was available. The replay at `84b482b0907ab69184b55898e777187b3ab00ca8` applied only the committed terrain changes and rebuilt the generated bundle. The stable patch IDs from zero-context source diffs excluding generated assets matched. Use a separate clean baseline worktree for each comparison.

Phase 3 at `321a78519f92f43cce9e9d64470d7a73ce395518` is independent. It also edits AGENTS, the work list, tests/browser/terrain-detail.test.mjs and the photo window path of `terrain3d.js`. Preserve its screen-pitch and packaged-photo selection if integrating later. Keep elevation installation, masking, request count and retirement independent of photo selection. Regenerate the vendor bundle from source and rerun detail, imagery, grade, project and offline cases before landing a combination. No Phase 3 integration or merge here.

## Cloud preflight

At approximately 02:56 UTC the saved desktop listings ended with two runnable entries for the same default configuration and no repository, plus an unrelated unrunnable environment. The CLI task listing returned five tasks, no remaining cursor and no matching assignment. Local thread creation had no remote target. The CLI supplied generic configuration flags without verified remote model and effort control. Included standalone execution with returned artifacts was unconfirmed.

| Cloud assignment | Repository | Astra Ultra verification | Launch and receipt |
| --- | --- | --- | --- |
| A · Sources and rights | None | Unavailable | No submission or ID. Covered locally. |
| B · Points and geodesy | None | Unavailable | No submission or ID. Covered locally. |
| C · Display and performance | None | Unavailable | No submission or ID. Covered locally. |
| D · Interpretation and validation | None | Unavailable | No submission or ID. Covered locally. |

No external prompt, repository upload, unrelated environment, new spend or paid work. No jobs to monitor.

## Local work · 30 December 2026 UTC

Times identify the start of each local wave to the nearest few minutes. Configurable agents used GPT-6.3 Astra Ultra. Fixed factory roles used the installed high effort setting. The coordinator handled work allocation, shared files, integration, test execution, screenshots and the final evidence.

| UTC | Owner and remit | Outcome |
| --- | --- | --- |
| 02:56 | brief_shaper, work item | Standalone browser scope. No Shipyard lease, Atlas IDs or new provider. |
| 02:56 | A, NC LiDAR and GIS specialist | Published crop and county flight window checked against publisher documentation. |
| 02:56 | B, ground_lab, point processing, GIS, geodesy and photogrammetry | Bounded synthetic LAS reader, classification, overlap and held-out controls. No live or compressed reads. |
| 02:57 | design_director | Accepted locally supplied interaction proposal for existing Landscape controls. |
| 02:59 | plan_author | Test-first stages, budgets, gates and rollback. |
| 03:00 | D, geomorphology, forestry, hydrology, ecology and statistics | Repeated surface and canopy trials with negative controls. |
| 03:01 | adversarial_reviewer, design and plan | Required retirement, clipped spans and wide index picking before implementation. |
| 03:03 | C, display, tiling, numerical analysis, WebGL and performance | Independent mesh, camera, lifecycle and memory harness. |
| 03:04 | A, separate US and international specialists | USGS and state evidence, Swiss and Canadian terrain, global fallbacks and rights by operation. |
| 03:08 | A, research_verifier | Publisher and licensing cross-check, including density, hosting and delivery corrections. |
| 03:10 | Viewer specialist | Local phone and desktop comparison viewer. |
| 03:12 | land_steward, field assessment | Corrected Swiss tile dates and incompatible canopy overlays. |
| 03:14 | adversarial_reviewer, privacy_security_reviewer and land_steward | Independent source reviews of b93294d. Corrections recorded below. |
| 03:19 | Grade test specialist and independent selection replay specialist | Actual proposal and undo journey. Ten separately generated source cases checked cell by cell. |
| 03:22 | Source tracing specialist | Followed acquisition through export and found a hidden contour gap. |
| 03:27 | New adversarial_reviewer, privacy_security_reviewer and land_steward | Second static review of 951d4cc. Capture protection checked. Withheld 3D slope tint beside missing ground and corrected legend. |
| 03:31 | Viewer specialist | Final link and layout check for fourteen pairs. |
| 03:32 | Coordinator | Isolated replay on the newer committed Phase 2 snapshot. No Phase 3 dependency. |
| 03:33 | Fixture tracing specialist | Independent review of the synthetic wide-strip setup following the same failure on the initial base. |
| 03:35 | Independent correctness, privacy and land reviewers | Found the older picker blocking valid faces, retained hidden scenes and gaps visible through some derived tints. |
| 03:42 | Coordinator and fresh correctness, privacy and land reviewers | Replayed only terrain work on ed469aa. All three passed the 3c14dbe source. |
| 03:48 | api_verifier | API, collaboration and generated evidence passed. Requested correction of the obsolete index budget assertion. |
| 03:52 | Coordinator | Protected the independent Phase 2 photo window on 486a1f1. Confirmed exact 9364adc Node checks, dry run and 16 lab tests. |
| 03:54 | Independent adversarial_reviewer, privacy_security_reviewer and land_steward | FIX-FIRST on 9364adc. Reproduced fractional section edges, offline extent mismatch, retry diagnostics and same-survey frame retention. |
| 03:57 | Coordinator | Stopped the superseded test sequence to avoid contention. Added failing browser and section tests first. Corrected the renderer lifetime, ground status, half-open cuts and grid bounds. Clarified stored return samples versus absent original tiles. |
| 04:00 | Coordinator | Froze the Phase 2 dependency at c39f882. Prepared a clean matching reference and kept Phase 3 separate. |

## Findings and fixes

- Before build, the independent design review required preserving narrow spans, widening browser hit-test indices, and retiring installed terrain after denied access. [Plan and dispositions](plan.md#before-build-review-corrections).
- Round 1 at `b93294d` returned BLOCK for unsupported readings and FIX-FIRST for privacy and field interpretation. The section now honors simulated gaps, includes clipped-edge probes and keeps focus and scroll through panel updates. Slope and aspect wait for complete analysis. The live map badge announces terrain transitions with Plain selected or the legend closed. Search limits include absent shortlists, coverage stays partial below 100% and elevation metadata distinguishes source units, tile editions and mixed products.
- A temporary elevation crop blocks PNG and video creation even with photography off. Installing it cancels active recording. Replacing a hidden study clears the previous framebuffer, pending work, cache, scene and diagnostics. Early tests reproduced the old capture and edge failures before fixes. The 403, 410 and late-replacement journeys subsequently passed on the first branch.
- A separate source trace found that coarse contour cells checked only their corners. The failing synthetic test used a one-cell hole inside a stride-two cell. The renderer now checks all intervening centers.
- At `951d4cc` the second static privacy review returned SHIP. Correctness and land reviewers required further work on unsupported 3D tint at a missing neighbor. The new synthetic test failed before the correction. The shader now excludes unsupported slopes on both index paths. The Map key drops hidden shading pitch, and the missing verification index is [available here](README.md).
- An independent replay predicted the winning source before running ten synthetic cases. Two compatible tiles each contributed 80,000 of 160,000 outline cells, with 1,393 neighboring pairs. Residuals of 0.25 and 0.50 m passed. A 0.75 m step, incompatible datum, explicit feet, missing units, missing interior column and second-pin outage each kept the 10 m cover. Short or absent lists made no tile calls. The absent-list ambiguity led to an explicit uncertainty note. No conclusion about actual local coverage follows.
- At `89ee02e` after replay, independent review found three more edge cases. A negative slope mask blocked terrain picking, a hidden Landscape renderer retained the former scene, and the simulated gap could still be shaded. The first three regression probes reproduced those findings. Positive wall flags now block picks, replacing a study disposes the entire old renderer, and both simulated surfaces keep gaps when the hatch is hidden. The preview warning now follows installed elevation during camera debounce. Fourteen unit checks and the hidden-window lifecycle passed during correction.
- The initial controlled Sentinel lookup timed out on both the clean reference and development branch. Instrumentation identified an expired 12 s timer before the deliberately held search reached its synthetic responder. The fixture now suspends this timer only for that initial hold. Normal app and later lookup deadlines are unchanged. An early Miniflare upload got a loopback connection reset and an initial CTest run lacked the generated example. Rerun from a clean tree, building the Android example first.

- Static reviews of `3c14dbe` returned SHIP for correctness and privacy and PASS for land interpretation. Independent API verification reported green API, matching generated artifacts, unchanged schemas, successful collaboration and local dry run. It flagged a failing terrain test because its assertion still limited all devices to 16-bit indices. The corrected test inspects uploaded element width, verifies that the draw uses that width and checks the byte and vertex budgets. The test requests a single zoom window and asserts identical ground bounds before and after the photo arrives. Spaced clicks could measure an earlier window during debounce. A separate extension-disabled case exercises the 16-bit limit. All three focused cases passed on the new base. Only this test, the integration record and generated output changed during the second replay beyond the Phase 2 dependency.

- Reviewers of `9364adc` returned FIX-FIRST. On a 0.7 ft grid a boundary at 78.75 ft could include the excluded right edge or skip the included left edge. The section now compares emitted coordinates with each cut, clips to survey columns and declines nonfinite cuts. A mismatched offline outline cannot add unbounded columns. Both focused section tests failed before the correction and passed after it.
- A failed elevation retry at a previously cached partial window could leave the preview warning on native terrain. A new browser test observed the incorrect label with the correct mesh and capture permission, then passed after deriving the warning from the installed grid.
- Two projects can share the same packaged grid. A synthetic switch to the second in Map left the first hidden 3D frame and diagnostics intact. The replacement now checks the displayed private site even if the dataset is unchanged. The regression test checks the framebuffer before and after context recovery, then opens 3D again. Source notes distinguish the sampled returns from unavailable original point tiles. The superseded verification sequence stopped during project checks to allow a clean run on the corrected revision.

- At `66028fc` land and privacy review passed. Correctness review found that a late ground update could re-upload a photo canvas while it was being painted. A synthetic four-tile test reproduced a blue second tile with an empty probe and only the first credit. Ground updates now keep the first upload together with its matching masks and attribution. The final upload replaces the complete set. All ten focused imagery tests passed after correction. The offline test on the superseded candidate timed out during its initial click. The new clean run retains the original test and deadline.

- At `3f94afc` a simulated first texture upload failure reproduced a retry of the changing canvas with stale metadata. The renderer now recognizes the pending photo from its active record even after upload failure. The same review found a 0.7 ft grid could label its last center as a grid edge. The label now uses the same center coordinates as the trace. Both tests failed before correction and all 23 section and photo cases passed after. The full Node run on that intermediate revision again timed out clicking Open Landscape. Run the offline browser alone as well as in the full suite.

- At `989b3b4` the independent correctness and privacy source reviews returned SHIP and land stewardship returned PASS. Both the isolated and full offline round trips passed with unchanged deadlines. The latter run had 1,743 passes, two intentional live skips and zero failures. The correctness reviewer also flagged a missing terrain sampling key with only Slope visible. A browser test saw only the slope bands. The key now includes working and shading pitches for Slope alone and the same test confirms that hiding it restores the empty state. Final execution and independent confirmations are recorded separately.

## Timing evidence

Node 24.13.0, Chromium 161.0.8219.4, ANGLE Vulkan SwiftShader. One complete matched run per layout and version. Time in ms from navigation to two animation frames after load, from the seven-step change to the installed mesh, then from there to the settled zoom limit. Frame columns use twelve alternated keyboard moves at maximum. Heap is a 25 ms sample of used JS memory in MiB. See [the measurement protocol](README.md#matched-comparisons).

| Build and layout | Usable Map | Intermediate | To limit | Median frame | Worst frame | Sampled heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| b521b21 desktop | 2406 | 634 | 509 | 27.4 | 49.9 | 114.7 |
| ce893e2 desktop | 2354 | 392 | 214 | 16.5 | 17.2 | 114.1 |
| b521b21 phone | 534 | 1321 | 248 | 77.6 | 200.5 | 113.3 |
| ce893e2 phone | 598 | 319 | 211 | 16.6 | 16.8 | 102.6 |
| ed469aa desktop | 20289 | 1650 | 1316 | 59.9 | 175.5 | 98.0 |
| 89ee02e desktop | 3362 | 1681 | 1515 | 71.7 | 278.7 | 101.1 |
| ed469aa phone | 746 | 2077 | 483 | 110.6 | 156.2 | 98.3 |
| 89ee02e phone | 757 | 747 | 320 | 53.0 | 160.3 | 117.2 |

The second pair ran under heavy concurrent CPU load. The first combined capture lost its section element during a panel refresh. Waiting for all layers resolved this. Scene geometry, grid counts, profile metrics, extents and zero HTTP requests repeated. All fourteen Phase 4 images matched across these two runs. The one-second investigation threshold was exceeded on desktop in the replay and on both references. The changing load and variable duration of identical work prevent attributing time differences to the patch. The same first-branch packaged view reached its target below one second. Hardware timing, total resident memory, GPU memory, peak between samples, provider latency and file-system transfer volume remain unmeasured. Remeasure under stable load before setting a device target.

## Verification scope

Review and execution are separate. Match later receipts to the exact candidate, including generated assets. The local handoff carries the final SHA, lane results, review dispositions and remaining gaps outside version control. No external release, hardware, provider, field or human landing authorization is implied by this record.
