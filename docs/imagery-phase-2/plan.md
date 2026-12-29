# Plan · Choose imagery for a property

[Acceptance 1–5](../work.md#choose-imagery-for-a-property--phase-2) · [Accepted browser design](design.md) · [Proposed ADR-006](../decisions/006-imagery-views.md) · [Profile](../../.agents/profile.yml)

This checklist records the intended sequence. The [integration guide](README.md) maps the implemented paths to the checks. Record separate results against each candidate commit, including any failures, skipped cases and pending approvals.

## Preconditions

Standalone `feature/imagery-phase-2` depends on WI-637 at `33f054c1becab244620a5dd946eb2f80bd4853ed`. See the [design and review](design.md) and [frozen baseline](baseline.md). Freeze the proposal and obtain independent scrutiny before building. Preserve other worktrees. Use Node 24, Chromium, JDK 17 and the Quest toolchain for host checks. Run this setup from the worktree root and repeat the unset in each verification shell.

```sh
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA
python3 .agents/check_pack.py && npm ci && npm run build
```

Use isolated transports, synthetic inputs and published Transou only. No live provider requests from the runner. Keep publisher research separate. The integration lead owns `live-terrain.mjs`, `app.js`, `landscape/index.ts` and the baseline tests. Agree fixture shapes and module interfaces before parallel work. Start each stage with its failing cases, retain them when green and rebuild after any rollback.

## 1 · Record the baseline and qualify deliveries (1, 5)

- [ ] First reproduce coarse full cover hiding adjacent fine tiles, a missed fifth clear observation, displaced fine photography and partial replacement in `tests/imagery-phase2.test.mjs`. Record expected failures on the base separately. Introduce the corresponding assertions with stages 2–3.
- [ ] Performance owner records identical inputs, desktop and phone views, timing thresholds and resource ceilings before changes. Trace `app.js` → `loadLiveTerrain` → `findImagery` → authenticated `worker/index.mjs` → `worker/usgs.mjs` or global media → decoded overview → `registerDetail` → Map/3D → opt-in `landscape/project-imagery.ts` → reopen. Check where 1,024 px, 0.15 m, four scenes, early exit, deadlines and texture limits bind.
- [ ] Research owners reconcile `explorations/data-sources/catalog/{sources,rights,jurisdictions}.csv` and the source matrix for all 56 jurisdictions, international and sparse cases. Record dated publisher links, product versus service, precision, coverage, quotas, costs, each operation and next action. Verify the workbook copy outside the repository preserves sheets, IDs and Sources Q → Rights J and Layer ideas H links. Unknown permission stays disabled.

Rollback only new records and harness changes. Verify the unchanged application and catalog independently of the expected failures.

```sh
python3 explorations/data-sources/catalog/check.py && npm run typecheck && node --test tests/{usgs,live-terrain,global-terrain,project-imagery}.test.mjs
```

## 2 · Authorize each imagery read (1, 4)

- [ ] Fail `tests/provider-api.test.mjs`, `tests/usgs.test.mjs` and `tests/nc-imagery.test.mjs` on a retired registration, a changed pin and an unreviewed recipient. Registry owner defines `shared/sources/imagery.ts` and `shared/providers/imagery-contract.ts` with product, operation, period, coverage, native support, revision, credit and no new output rights.
- [ ] Worker owner binds GET `/api/imagery/:delivery/{catalog,image}` inside `worker/index.mjs` through `worker/providers/imagery.ts`. Reuse same-origin and invited access checks before RASTER_RATE and provider work. Validate fixed destinations, projected bounds, pins, revision, dimensions, deadlines, type and bytes. Preserve private no-store. Distinguish refusal, expired access, throttling and outage. Exercise guest, revoked, removed, mismatched and old-client cases. Require end-to-end tests of provider and session denial at the Earth Search catalog, media range, NC analysis and detail routes. Preserve refusals through error translation and stop subsequent provider work, including alternate fusion reads.
- [ ] Bind initial US overview and subsequent same-service intersections to USGS only. Remove the automatic FPAC race in `worker/usgs.mjs` and the automatic US-to-Earth-Search fallback in `live-terrain.mjs`. Preserve older pinned FPAC reads. Continue international Sentinel-2 overview access within the existing disclosed original scope. Name FPAC, Sentinel-2 and regional destinations in separate review actions before sending a US study. Require a named NC analysis action too. Confirm zero calls to a new recipient on delay, empty coverage, outage, cancellation or account switch. Keep intersecting NAIP pins on their original service. Browser owner binds local discovery in `landscape/imagery-regions.ts` and removes direct NC access in `nc-imagery.ts` and `fusion-image.ts`. Exercise NC display, history and separate four-band analysis. Enable CT, DC or further destinations only with independent clearance. Stage 4 connects reviewed discovery and zoom.
- [ ] On the existing US imagery route, accept the browser's optional `mask=1` request for a PNG32 overview or pinned crop. Preserve JPEG for complete frames requested by old clients. Keep the same location, service, pins, limits, access checks and no-store headers. Verify malformed flags, both client versions and partial coverage. Keep opaque legacy originals available for inspection without assigning verified support. Recheck matching footprints at source and destination.

Rollback new bindings and their callers together. Leave unavailable deliveries closed.

```sh
npm run typecheck && npm run build && node --test tests/{usgs,nc-imagery,fusion,source-registry,remote-providers,provider-api,provider-response,room-client,measurement,property-foundation,evidence-*,project-evidence,platform}.test.mjs tests/polygon-boundaries.test.cjs
npm run test:projects
```

## 3 · Select registered observations within budget (2–4)

- [ ] Turn the baseline regression cases green. Add inverted arrival order, ties, antimeridian, pixel-edge drift, axis, unit, datum, epoch, rotation, shifted controls, NoData, seam and date-hole cases. In `landscape/imagery-choice.ts` and compositor helpers, selection and processing owners intersect masks with the actual outline or selected area. Check eligibility before deterministic detail or recency ranking. Keep unknowns, exclusions, tie reasons and compact source/date/class/fallback indices. Preserve north-up outer bounds and sample centers. Retain valid neighbors and compatible overview beneath failures. Never fill across time filters.
- [ ] Satellite owner updates `global-terrain.mjs` through the existing `worker/providers/remote.ts` and `worker/global-media.mjs` paths. Classify before RGB, consider improvement after initial coverage, bound search to 12 hits and explain stopping. Share the survey’s 32 requests and 40 MiB across discovery and acquisition, including explicit searches. Stop or compact before 24 MiB of retained image and class planes and explain the limit. Exercise a full-size 12-date search. Respect the 35 s initial deadline, cancellation and terminal responses. Inspect loaded days locally.
- [ ] Science owner tests disguised RGB, missing bands, numeric fill, cloud, shadow, snow, saturation, aerosol, uncertain edges, displacement, release, season and duplicate samples against a known change. In `worker/atlas-crops.ts`, `shared/evidence/hls.ts` and `landscape/{atlas-crops,atlas-crops-raster,atlas-comparison,spectral}.ts` check calibrated inputs, processing, scale, offset, support and masks. Preserve legacy responses. Offer NDVI, NDMI and water indices only with verified required bands. Within the applied area require at least half paired, four paired samples and four distinct common native cells verified on both dates. Prove the source transform and sampling method or withhold change. Test four delivered centers from one 30 m source cell in a 46 m square against a positive control with four verified cells. Keep HLS dates in the same month with day numbers at most 14 apart. Explain abstentions.

Rollback the selector, loaders and science changes with their integration calls. Restore the original overview and comparison behavior.

```sh
npm run typecheck && npm run build && node --test tests/{imagery*,global-terrain,live-terrain,project-imagery,satellite-provider,atlas-*}.test.mjs
```

## 4 · Show, inspect and compare the actual pixels (2–5)

- [ ] Fail `tests/browser/terrain-progress.test.mjs`, `terrain-detail*.test.mjs` and `property-atlas.test.mjs` on a missing neighbor, conflicting exact-day texture and moving comparison boundary. Rendering owner coordinates `terrain-detail.js` and `terrain3d.js` with the lead's Map pass. Tile the visible region progressively to verified native support with bounded concurrency, deduplication, cancellation and resource release. Share a separate 32 reads and 64 MiB for live visible-window imagery per open study, never reset by changing a filter, re-opening a disclosure or panning. Test exhaustion across searches and pans. Check stale results after pan, replacement, access loss and source retirement. Clear affected textures, readouts and credits. Preserve terrain, hydrology and marks.
- [ ] Controls owner connects `index.html`, `workspace.css` and the lead's handlers from Layers to Info. Opening, cancelling before search and changing loaded dates send nothing. Review recipient, purpose, period, bounds, limits and follow-on zoom before named Search. Renew review on scope changes. Test retry, cancel, priority, day, acquisition, season, reasons, point/keyboard probes and Original overview.
- [ ] Atlas owner extends `landscape/atlas-{controller,view,paint}.ts` and `legend.ts`. Exercise Fields → Study imagery with one camera, two masks, divider extremes, opacity zero, playback, footprint, quality, both probes and clipped area preview/apply/reset. Separate visual archives and analytical results. Inspect keyboard, touch, focus, contrast, wrapped credits and 200% zoom at 1280, 1440, 360 and 375 px. Check onboarding, print attribution and no preview leakage to project, offline, AI, export, AR or Quest.

Rollback the controls, render passes and entry points together to the original map, texture and Fields timeline.

```sh
npm run typecheck && npm run test:terrain-detail && npm run test:browser
LANDFORM_OFFLINE_BROWSER=1 node --test tests/legend-study.test.mjs tests/browser/{atlas-annual,terrain-progress,property-atlas,layer-legend,legend-field,field-ar,demo-access}.test.mjs tests/offline-browser.test.mjs
```

## 5 · Replay and verify the frozen revision (1–5)

- [ ] Have an independent evaluator predict winners per cell from `tests/fixtures/imagery-choice.json` before replay. Prove a changed pin or mask fails the expected result. Replay the covering ID 100 alongside intersecting IDs 201 and 202 through the Worker, browser decode and displayed contributor IDs. Require both fine neighbors and then coarse fallback only beneath the failed neighbor. Measure identical scenarios with `scripts/benchmark-imagery.mjs`. Report native and displayed spacing, measurable detail, valid and clear area, residuals and control count, seams, age, first and finest render, pan and zoom timings, requests, bytes, peak JS and decoded memory, costs and recovery against the recorded thresholds.
- [ ] Lead updates `README.md`, `AGENTS.md`, `docs/{imagery-fusion,property-atlas,layer-legends,project-service}.md` and evidence under `docs/imagery-phase-2/`. Separate actual deliveries from fixtures, qualifications by region and use, screenshots, gaps and physical checks. Run the full profile and all focused gates on the final commit. Compare failures with the base. Record skips. Revert unsupported claims or the responsible stage and repeat affected gates.

```sh
set -e
git rev-parse HEAD
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA && npm ci && npm run typecheck && LANDFORM_OFFLINE_BROWSER=1 npm test && npm run check:cloudflare && node scripts/verify-feedback.mjs && npm run test:browser && git diff --check
python3 explorations/data-sources/catalog/check.py && node scripts/benchmark-imagery.mjs
npm run test:terrain-detail && npm run test:projects && npm run test:collaboration
(cd quest && ./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug && cmake -S app/src/main/cpp -B app/build/host -G Ninja -DCMAKE_BUILD_TYPE=Release && cmake --build app/build/host && ctest --test-dir app/build/host -V && node app/src/test/shaders.mjs && node app/src/test/gaussian-stereo.mjs)
npm run build
manifest=$(mktemp)
find dist -type f -exec shasum -a 256 {} + | LC_ALL=C sort > "$manifest"
npm run build
find dist -type f -exec shasum -a 256 {} + | LC_ALL=C sort | diff -u "$manifest" -
git diff --check 33f054c HEAD && test -z "$(git status --porcelain)"
```

## Cross-cutting gates and risks

No new SWIP event or privacy class. Verify the feedback lock. No DebugDrawer, Product Atlas ID, platform goldens, migration, binding or project, offline or Quest format change. Existing registration does not establish independent ground accuracy. A finite search, unknown licensing or untested endpoint limits claims. No live activation, spend, publication, device install, merge or deployment.

**Review order** · Freeze base, candidate, criteria and sanitized evidence. Use separate read-only contexts for `adversarial_reviewer`, `privacy_security_reviewer`, `land_steward`, rendered UI review and `api_verifier`. Resolve blockers and recheck changed bytes before `simplification_reviewer`. Repeat correctness review for behavior changes. Record immutable document digests or commit, reviewer dispositions, unresolved issues and human decisions with the review evidence. Missing independent review remains unmet.
