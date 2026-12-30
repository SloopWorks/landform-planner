# WI-637 · Geographic comparison and field checks

> **Historical WI-637 plan.** This checklist describes the earlier revision. See [Phase 2 imagery](imagery-phase-2/README.md) for current checks.

Work on `feature/wi-637-geographic-evidence` from `38c822d` with Node 24, Chromium and JDK 17. Follow the [accepted design](geography-design.md), [comparison decision](decisions/005-geographic-comparison.md), [service rules](data-foundation.md) and [project checks](../AGENTS.md). Before implementation, review the plan independently and run the following in a clean shell.

```sh
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA
npm ci && npm run build && node scripts/benchmark-evidence.mjs && node scripts/benchmark-annual.mjs
```

Record first usable terrain, imagery completion, interaction, requests, bytes, peak memory and cost exposure with identical local fixtures before and after. Use only synthetic transport and the published example. Start each stage with a failing example. Roll back a stage by reverting its changes and rebuilding, preserving unrelated work.

## 1. Choose a supported survey

Reproduce a covering coarse DEM hiding adjacent 1 m tiles in the USGS and live terrain tests. Keep the gated `worker/index.mjs` route. In `worker/usgs.mjs`, optionally advertise up to four compatible pins via version 1 of `X-Terrain-Candidates` alongside the covering raster. In `live-terrain.mjs`, recheck returned identity, survey, dates, units, grid and vertical reference before ranking valid support inside the outline. Reject unsupported seams and suspicious residuals. Record contributions, disagreements and gaps. Retain the safe overview on an optional outage or unknown version. Stop on denial, throttle or cancellation. Preserve border handling, zoom pins and missing drainage cells.

`npm run typecheck && node --test tests/{usgs,live-terrain,flow-network,flow-trace,provider-api}.test.mjs`

## 2. Inspect imagery and gaps

Reproduce masked snow or shadow appearing clear, mixed dates obscuring a gap and sparse regional imagery. In `global-terrain.mjs`, keep bounded source and classification arrays with the registered RGB overview. Pass local inspection through `live-terrain.mjs` to Info in `app.js` and `index.html`. Preserve original pixels, restrict zoom to the displayed date and clear obsolete selections. Exercise NC analysis, another US region, older fine versus recent coarse imagery and unavailable providers. Show date, resolution, accuracy limits and field checks in quality rows and help. Verify no new requests on date selection and no mixed pixels in single-date holes.

`npm run build && node --test tests/{global-terrain,nc-imagery,project-imagery,live-terrain}.test.mjs tests/browser/terrain-progress.test.mjs && npm run test:terrain-detail`

## 3. Compare historical evidence

First displace a synthetic pair, mask its overlap and vary its season. Keep a genuine mapped change as a positive control. Use the existing pin and current frame in `landscape/atlas-controller.ts`, the timeline in `atlas-view.ts` and the registered layouts behind `atlas-paint.ts`. Require matching product, release, grid, verified dates, comparable season and sufficient paired coverage for quantitative results. Give the reason for abstention beside the swipe. Keep calibrated HLS distinct from display RGB. Check legend, focus, cancellation, late responses, study switching, revocation and destination filters on desktop and phone.

`npm run build && node --test tests/atlas-*.test.mjs tests/evidence-*.test.mjs tests/project-evidence.test.mjs && LANDFORM_OFFLINE_BROWSER=1 node --test tests/browser/{atlas-annual,property-atlas}.test.mjs tests/offline-browser.test.mjs`

## 4. Evaluate, document and review

First prove the offline evaluator rejects reused sites, future inputs, incompatible sensor support and unqualified observations. Under `explorations/data-sources/`, compare experimental drainage, moisture, vegetation and frost rules with simple baselines on paired whole-site and future-season holdouts. Record provenance, bias, MAE, RMSE, calibration, errors and abstentions. Separate synthetic checks from field accuracy. Update the catalog, rights by delivery, prioritized source matrix, workbook copy and user guides. Keep uncertain operations disabled. Repeat the baseline and document results and remaining approvals.

`python3 explorations/data-sources/catalog/check.py && npm run test:projects && npm run test:collaboration`

Run all new fixtures and the [profile](../.agents/profile.yml) full suite on the clean candidate with the same unset variables.

```sh
npm ci && npm run typecheck && LANDFORM_OFFLINE_BROWSER=1 npm test && npm run check:cloudflare && node scripts/verify-feedback.mjs && npm run test:browser && git diff --check
```

Freeze the candidate and inspection evidence for independent correctness, privacy, scientific and API review. Fix blockers, reverify changed bytes and repeat correctness review before independent simplification review. Record verdicts and gaps. No new SWIP event, DebugDrawer, Atlas ID, golden, migration, retention, deployment, public upload, device installation or spend. Additional 3DEP reads consume budget, and a shared survey lineage can invalidate a claim of independent validation.

## Independent plan review

The first review requested five changes. Restrict no-cover selection to a single source without verified continuity, and recheck project identity on pinned reads. Check regional eligibility, adjacent dates and registration before using source bands. Keep the date preview in the live map only and verify the original overview survives a save. Validate HLS acquisition dates against scene IDs, keep version and layout evidence and withhold unsupported differences. Run the synthetic terrain benchmark with request counts and sampled JS heap, including the extra cost of candidate reads. Test each guard at the existing call site.
