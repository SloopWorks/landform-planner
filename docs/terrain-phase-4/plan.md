# Phase 4 implementation plan · Inspect terrain at loaded resolution

[Work item](../work.md#inspect-lidar-terrain-and-profiles--phase-4) criteria 1–4 · [Accepted design](design.md) · [Terrain limits](../terrain-model.md) · [Platform](../platform-plan.md)

## Preconditions

Use `feature/terrain-phase-4-lidar` from committed Phase 2 `b521b218685a3ac4d298dcdde04d0a0f102e2206`. Phase 3 is independent. Freeze this plan and the design for independent review before implementation. Use Node 24, Playwright Chromium and isolated loopback fixtures. Start each shell with the unset below. Run builds and benchmarks serially.

```sh
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA
python3 .agents/check_pack.py && npm ci && npm run build
```

The browser owns the change. In `live-terrain.mjs`, `loadLiveTerrain` selects registered elevations through `loadUSElevation` and `compareProjects` or the existing regional fallback. The working dataset feeds `terrain.js` ground sampling, analysis, Map and `app.js` → `terrainView.render`. A Landscape pick in `landscape/index.ts` rebuilds `view.ts` probe rows and calls `profile.ts` with that same sampler. Grade replay keeps the original survey. Keep transient detail downstream of measurements and outside saves, field and Quest under ADRs [003](../decisions/003-live-evidence.md), [004](../decisions/004-project-payload-integrity.md), [005](../decisions/005-geographic-comparison.md) and [006](../decisions/006-imagery-views.md).

Before tuning, reproduce the 750 px raster, 176 interval window and 257 station section on the pristine base. Freeze matched footprints, camera, relief, viewport, input, timing and resource budgets in `docs/terrain-phase-4/`. Require zero added requests, zero changed working values on zoom, no bridged gaps and recovery of one-column features. Compare packaged Transou separately from synthetic ground truth. Keep publisher rights and capability evidence under that directory and synthetic decoding, geodesy, display and interpretation trials under `explorations/terrain-phase-4/`. Record dated primary sources, operation limits and unresolved coverage. Enable no new deliveries.

## Stage 1 — Keep a defensible survey through zoom (1–3)

**Test first.** Extend `tests/terrain-candidates.test.mjs` with “rejected adjacent candidates explain why the cover remains” and `tests/live-terrain.test.mjs` with “a mismatched zoom response cannot replace approved ground”. Exercise a compatible pair against coarse cover, a failed seam, gaps, shifted registration, dates, units, datum, weak overlap, partial search, cancelled decode, outage, cooldown, refusal and retirement.

**Files and reachability.** In `live-terrain.mjs` guard candidate selection and `registerDetail` → `requestPropertyDetail` against unsupported identity or registration. Preserve the existing thresholds, request budgets, global fallback and access cancellation. Keep a valid cover on failed comparison. Convey the observed limits via `source.seamNote` and `fallbackNote` to `app.js` Info rows without fetching on open. Treat shared-source checks as consistency evidence only. Withhold change when dates, references, uncertainty or independent control are inadequate.

**Rollback.** Revert this stage’s selection, explanation and test hunks together. Leave provider routes and imagery intact.

```sh
npm run typecheck && npm run build && node --test tests/{terrain-candidates,live-terrain,global-terrain,provider-response,terrain-model}.test.mjs tests/dem-import.test.cjs tests/browser/terrain-progress.test.mjs
```

## Stage 2 — Inspect every supported station (1, 3, 4)

**Test first.** Add “one-column ditch, gap and subcell outline exit survive the section” to `tests/terrain-inspection.test.mjs` and “keyboard inspection survives a panel rebuild” to `tests/browser/terrain-inspection.test.mjs`. Cover zero, isolated values, between-row and clamped samples, empty and very wide grids, unavailable evidence, units, grade and undo.

**Files and reachability.** In `landscape/profile.ts` intersect the outline once at probe northing. Walk loaded column centers in order with bounded working memory, streaming extrema and splitting strokes and fills at gaps and outline exits. Preserve 44/6 px gutters and soil alignment. In `landscape/index.ts`, `landscape/view.ts` and `landscape.css` route pointer and focused slider keys through the existing pick. Keep missing stations reachable, skip exterior stations and restore focus and scroll. Use both axes to distinguish grid centers from interpolation. Present accessible position, original and proposed heights, returns, canopy and derived slope. Include model, supported source scope, acquisition precision, units, reference, native and effective pitch and unknown accuracy. Keep Plan’s line tool unchanged.

**Rollback.** Restore the previous section, pick bindings and probe markup together with their tests.

```sh
npm run typecheck && npm run build && LANDFORM_OFFLINE_BROWSER=1 node --test tests/{terrain-inspection,grade,property-foundation,offline-browser}.test.mjs tests/browser/{terrain-inspection,grade,workspace}.test.mjs
```

## Stage 3 — Preserve local relief and prove the complete journey (1–4)

**Test first.** Extend both inspection suites with “hillshade retains a single supported column” and “3D resolves centers earlier without changing measurements”. Cover missing neighbors, smooth planes, ridges, steep steps, repeated pan and zoom, maximum zoom, lost WebGL support, stale studies and account changes. Check desktop, 360–375 px phone, 200% zoom, keyboard, touch, focus, status announcements and contrast against the design.

**Files and reachability.** In `terrain.js` feed Map hillshade exact loaded centers up to 1,300,000 cells and 4096 per axis. Bound larger rasters and prevent derivatives crossing holes. In `terrain3d.js` permit 320 detail intervals with `OES_element_index_uint` and matching draw indices. Retain 176 without support and the existing budget when native detail already fits. Check total vertices including margins, shared edges, normals, holes and buffer retirement. Keep display refinement separate from photo requests. Use `app.js` and `landscape/legend.ts` for working versus displayed spacing, partial coverage and temporary status. Update `docs/terrain-model.md` and `docs/landscape.md`.

Use `scripts/benchmark-terrain-inspection.mjs` for matched base and candidate captures, including maximum zoom. Record valid coverage, preserved features, seam steps, independent checkpoint counts, bias, RMSE, percentile and maximum residuals, time to usable and finest terrain, frame times, backend, canvas dimensions, requests, bytes and peak memory. Identify unavailable measures and separate hardware evidence. Check unchanged marks, routing, registration, grade undo, legacy project and offline reopens and export boundaries. Keep images and comparison viewer outside git.

**Rollback.** Revert this stage’s rendering, status, benchmark and related test changes as a unit. Retain the independently tested probe and survey fixes.

**Verification.** Run the focused checks, compare two complete builds and run the profile lanes on the frozen candidate. Record exact SHA, skips and failures. Run collaboration with JDK 17 and Android SDK 36. No native protocol or physical interaction change is planned.

```sh
set -e
npm run test:terrain-detail
node --test tests/{terrain-inspection,legend-study,imagery-grid,imagery-zoom,water-table,flow-*}.test.mjs tests/browser/{terrain-inspection,layer-legend,water-flow,water-table,flow-scenario,drainage-flow,field-ar}.test.mjs
proof=$(mktemp -d)
node scripts/benchmark-terrain-inspection.mjs "$BASELINE" "$proof/before"
node scripts/benchmark-terrain-inspection.mjs . "$proof/after"
for pass in 1 2; do
  npm run build
  find dist -type f -exec shasum -a 256 {} + | LC_ALL=C sort > "$proof/$pass"
done
diff -u "$proof/1" "$proof/2"
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA && npm run test:projects
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA && npm run test:collaboration
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA && npm ci && npm run typecheck && LANDFORM_OFFLINE_BROWSER=1 npm test && npm run check:cloudflare && node scripts/verify-feedback.mjs && npm run test:browser && git diff --check
```

## Cross-cutting work, review and risks

SWIP remains unchanged with no new events or privacy classes. Debug drawer, Product Atlas IDs, platform goldens and migrations are inapplicable. Preserve Worker, shared contracts, imagery, offline format and native clients. No live probes or deployment.

Freeze the design and plan, then the implementation diff and evidence. Obtain separate read-only `adversarial_reviewer`, `privacy_security_reviewer`, `land_steward` and `api_verifier` assessments. Include rendered views for UI review. Resolve findings, rerun affected checks and reconfirm the corrected candidate before independent `simplification_reviewer`. Repeat correctness review for behavioral changes. Record verdicts and limitations against the reviewed bytes. Human review controls landing.

A narrow gap may be invisible at phone scale. Keep a readable gap count and keyboard access. A larger mesh can exceed index or memory limits. Verify both index paths and retain bounded fallback. A missing tile attribution or unsupported accuracy stays unknown. Recheck parallel imagery overlaps before handoff.

## Before-build review corrections

Independent adversarial review of the frozen design, budgets and plan required three changes. On loss of authorization discard cached and installed elevation even while hidden, invalidate pending reads and display the permitted local grid. Test after a successful installation and on a late reply. Include an interpolated probe station or midpoint for clipped intervals with no column center, and test keyboard navigation there. Widen the picker's index contract with the renderer and check a hit beyond index 65,535 and a miss through a gap on both paths. Include these in stages 1–3. The benchmark accepts checkout and output paths as positional arguments.
