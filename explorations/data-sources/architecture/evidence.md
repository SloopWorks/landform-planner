# Evidence, limits and acceptance tests

[Architecture review](README.md) · [Proposed contracts](design.md) · [Characterization script](probe.mjs)

Findings describe the application at `f61e9e0`. A fixture can demonstrate how code handles a given input. It cannot establish that an external service is failing, that terms permit use, or that customers see a particular latency.

## Reproduce the experiments

From the repository root with Node 24, installed dependencies and Playwright Chromium, run the following in a separate process.

```sh
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA
node explorations/data-sources/architecture/probe.mjs
```

The script uses synthetic requests and the packaged example. It replaces fetch in this process, injects responses into handlers and opens an offline Chromium page. No provider or production account is needed. It prints observations for comparison. It does not assert that a defect must continue to exist.

| Case | Observed result | Explanation and boundary |
| --- | --- | --- |
| Every upstream NLCD read returns 429 with a 60-second delay | **41 attempts**, peak 4 concurrent. First handler response 502 with no retry header. | [Crop handler](../../../worker/atlas-crops.ts#L15) collapses non-200 results. [Batch](../../../landscape/atlas-crops.ts#L87) continues on non-abort errors. This invokes the handler directly, excluding outer authentication and rate limiting. |
| Good primary HydroBASINS response, optional WBD fails immediately | 200, one record, no supplemental status | [Optional failure](../../../worker/atlas-vectors.ts#L227) is swallowed. A caller cannot distinguish a failed supplement from one that was never applicable. |
| Same primary response, WBD waits for deadline | 502, no primary rows available to caller | The script shortens the shared 14-second timeout to 50 ms. The handler checks the combined signal after both operations finish. Contrast [well levels](../../../worker/groundwater-wells.ts#L221), which can preserve locations. |
| Climate JSON contains only matching ID and credit | [Client loader](../../../landscape/atlas.ts#L149) accepts it | Demonstrates missing response validation at this boundary. No rendering failure was needed to reproduce it. |
| Cancel an AlphaEarth import before delayed text resolves | Earlier layer remains. Pack object replaced and anchor cleared, pending count zero. | [Controller](../../../landscape/atlas-controller.ts#L121) assigns fields before checking cancellation. The same example bytes were used twice. This establishes an inconsistent transition, without claiming visible corruption. |
| Synthetic 2 × 2 grid with four extra metadata fields | Both codecs retained samples, source date and aerial credit. Only the offline codec retained coverage, contributions, source link and a synthetic accuracy field. | [Project grid allowlist](../../../shared/schema.ts#L243) vs [offline encoding](../../../landscape/offline-codec.ts#L147). This compares codecs locally. No server round trip was performed. Preserve safe lineage deliberately. Blindly copying links or arbitrary extras would be inappropriate. |

### Layout timing

One local run used Node 24.13.0, macOS arm64, headless Chromium 159.0.8154.6, a minified in-memory bundle and no network. The synthetic extent was 16,000 × 16,000 planner feet, requested spacing 30 m, capped at 160 × 160 cells. The geographic conversion was deliberately trivial. Five timed iterations per variant followed a warm-up. Results are median milliseconds.

| Outline | Current layout | Scanline trial | Same indices and all positions |
| --- | ---: | ---: | --- |
| 4 vertices | 3.7 | 0.4 | Yes |
| 256 vertices | 196.6 | 1.8 | Yes |
| 1,024 vertices | 772.5 | 5.6 | Yes |
| Concave, repeated endpoint and exact center ties | 4.9 | 0.4 | Yes |
| Same shape reversed | 5.0 | 0.5 | Yes |

[Layout](../../../landscape/atlas-crops-raster.ts#L20) calls [point in ring](../../../landscape/model.ts#L163) for every cell. The largest regular fixture entails 26,214,400 edge checks. The in-memory variant reuses [scanline](../../../landscape/terrain-model.ts#L226) once per row and advances through sorted crossings. This exercise isolates layout. Real projection, network time, GeoTIFF decoding, paint and device thermals are outside the timing. The trial rewrites a specific loop in memory, so revisit the probe when that function changes. Before shipping, compare against the original on narrow, shifted and random valid outlines, boundary ties, empty masks, non-square frames and published projection fixtures.

## Other observations from code inspection

- [Worker dispatch](../../../worker/index.mjs#L81) shares an IP-based raster rate limit across many categories. [Configuration](../../../wrangler.jsonc#L32) specifies 100 per 60 seconds. The 41-year request fan-out alone could consume 41 of those requests. Neither a shared limiter nor browser concurrency establishes compliance with each provider's distinct terms. The USGS cache already includes projection, sampled dimensions, source selection and a contract version.
- [Regional terrain](../../../regional-terrain.mjs#L293) gives a candidate 16 seconds while the [Worker request](../../../worker/field-data.mjs#L207) may allow 17. The [US and global fallback chain](../../../live-terrain.mjs#L363) can retry or advance after an unavailable result. Align one total deadline with shorter nested transport budgets and reserve time for decode and presentation.
- Some requests go directly from the browser, including [SoilGrids](../../../landscape/soils.ts#L314), [Earth Search](../../../global-terrain.mjs#L347), [regional metadata](../../../regional-terrain.mjs#L168) and [OpenFreeMap](../../../landscape/cover-vectors.ts#L74). Inventory the precision transmitted, access check, destination, allowed use, quotas and cancellation for each. Bring hosted live calls under approved bounded provider routes before extending them. Do not create a generic proxy. This is a transport inventory, with no claim of unauthorized access.
- [Terrain waits for imagery](../../../live-terrain.mjs#L417). [Cover](../../../landscape/cover.ts#L31) waits for all three tasks. [Retry](../../../landscape/index.ts#L894) clears evidence broadly. [Atlas rendering](../../../landscape/index.ts#L121) invalidates the surface and [painting](../../../landscape/paint.ts#L386) can encode a fresh PNG. Profile these separately from layout.
- [Offline save](../../../landscape/offline.ts#L187) makes shallow copies, clears Atlas pending state in the copy and awaits other work. [Save handler](../../../landscape/index.ts#L919) does not independently check Atlas pending IDs. Test delayed cross-view saves for mixed generations. This is an identified risk, distinct from the reproduced import cancellation.
- [Atlas export](../../../landscape/atlas-controller.ts#L149) selects loaded layers and joins a directory URL at export time. [Live terrain](../../../live-terrain.mjs#L438) knows a mosaic's contribution dates and percentages. [Restore](../../../landscape/index.ts#L255) can reload site evidence. Test historical lineage separately from refreshed content and exclude private material at every sink.

## Database and capacity

[Initial migration](../../../migrations/0001_landform.sql#L20) defines the project, keyed payload chunks, membership and owner access view. [Project layers](../../../migrations/0004_project_layers.sql) group editable drawings. [Private media](../../../migrations/0005_project_media.sql) has a distinct lifecycle. These serve different purposes from a spatial asset index.

| Path | Finding | Decision |
| --- | --- | --- |
| [Save](../../../worker/platform/projects.ts#L44) | The request is capped at 16 MiB and scene at 6 MiB. A full save replaces both payloads transactionally behind revision and nonce checks. Metadata-only updates can omit them. | Keep provider progress out of saves. Preserve conflict and membership checks. The current survey digest covers selected frame fields and samples. It omits such details as vertical datum and row count. Do not reuse it alone as a universal cache or join identity. |
| [Read](../../../worker/platform/projects.ts#L314) | Access and revision are checked. All chunks for one kind are materialized, joined, parsed and serialized. The current path has no explicit stored part count or digest per payload. | Measure peak memory and response bytes with concurrent large reads before increasing limits. Test a missing middle chunk, a truncated tail and a valid JSON value altered in storage. |
| [Room](../../../worker/platform/projects.ts#L224) | Each refresh reads access, layers, marks and active participants. [Polling](../../../landscape/workspace-client.ts#L126) pauses for hidden tabs and schedules after 4.2 s with presence or 25 s otherwise. [Marks](../../../worker/platform/project-edits.ts) have their own versions. | A project revision alone cannot validate all room state. Keep the live tabletop transient. Never send raster or provider-job progress on each poll. |
| [List](../../../worker/platform/projects.ts#L283) | Lists all accessible projects ordered by update time. Owned projects are capped at 12. Memberships can expand the list. | If accessible rows and latency grow, test bounded pagination ordered by update time with an ID tie-breaker and current access checks. |

At the [maximum grid size](../../../shared/schema.ts#L282), 1,300,000 float32 samples occupy 5,200,000 bytes. Base64 alone takes 6,933,336 characters, spanning at least 15 chunks of 480,000 UTF-16 code units in a snapshot. This excludes JSON, imagery, duplicate in-memory copies and the separate scene. These arithmetic bounds do not estimate D1 billing. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) list 128 MB per isolate, shared across concurrent requests. [D1](https://developers.cloudflare.com/d1/platform/limits/) processes queries serially within each database instance. Avoid new writes proportional to cells or tiles.

**Local query-plan check.** An independent pass used SQLite 3.50.4 in memory, migrations 0001–0005, 1,000 synthetic profiles, two properties per owner, four members, three layers, ten marks, two present sessions and four small chunks per kind per property. With and without ANALYZE, EXPLAIN QUERY PLAN showed indexed payload and membership lookups. Ordered room subsets and the accessible list used temporary sorts. Additional indexes on project and creation order or presence expiry could remove room sorts, but [current bounds](../../../shared/project.ts#L7) are 24 layers and 100 marks. Measure rows read and written, sort cost, response size and tail latency against writes first. This independent local check is separate from the probe. Hosted D1 timings, execution plans, costs and recovery were not tested.

## Acceptance matrix

| Change | Required fixtures or checks | Success criterion |
| --- | --- | --- |
| Add, disable, retire | Two synthetic regions and an overlap, outside coverage, retired route, old saved item, denied access before cache, outage with an unapproved alternate recipient | Deterministic selection, explainable reason and no calls on rejection. Older permitted credits still resolve. |
| Transport | Slow and malformed 200, valid empty, truncated feature response, oversized TIFF, 304 with missing body, 410, 429, 503, cancellation | Bound bytes, retries and elapsed time. No false empties. One initial year, no additional starts after cooldown and no removal of independent successes. |
| History | Pin verified 2023 and select verified 2025. Insert 2020 late, retry it and change sort order. Supply a correctly registered TIFF for the wrong year and another with no bound period. | Rendering, playback and export retain the selected pair until deliberately changed. Reject the conflicting result and exclude unverified dates from comparisons. |
| Privacy | Identical source bytes in two synthetic projects, a member of one only and an unapproved regional fallback | No cross-project identifier, membership disclosure or shared lookup by digest. Zero outbound requests to the unapproved recipient. |
| Scientific meaning | Offset temperature vs delta, precipitation accumulation vs rate, mixed foot definitions, class zero vs missing, gap in terrain, shifted pixels, reordered samples with a new revision, changed datum, regional surface at survey edge | Reject incompatible joins. Verify one asymmetric Transou point independently. Preserve absolute elevation, masks and proposals. No false drainage through missing terrain. |
| Lifecycle | Cancel delayed file, switch property, revoke role, retry one component, save while pending, offline reopen, missing or changed upstream edition | No late mutation or cross-study reuse. No hidden network call offline. Explain dated, changed, unavailable and unreplayable evidence. |
| Runtime and clients | Cold and warm browser, slow imagery, history stall, narrow phone, keyboard, comparison slider, print, offline file, headset scene | Terrain and selected year usable before optional results. Preserve focus, legends, scope, active probe and frame. No private evidence in shared or AI output. |
| Data and protocol | Legacy project, missing marker or required manifest, missing chunk, stale revision, viewer, nonmember, partial save, failed asset staging, expiry and deletion | Fail closed on damage with no legacy fallback. Restore an authorized matching revision or request reimport. Run isolated D1 and R2, generated schema, browser, Java and native tests when those boundaries change. |

**Measure before expansion.** In synthetic runs separately report cold and warm time to usable terrain, first selected layer, time to optional completion, main-thread stalls, decode and paint, requests and bytes per action, peak retained memory and stale-result drops. Start with a proposed desktop target below 50 ms for the 1,024-vertex layout fixture and zero obsolete commits. Use a separate mobile baseline. For repeated performance runs record device, browser, concurrency, sample count and median and p95. A five-run microbenchmark is insufficient for a service target. If approved, aggregate per-route failure reasons, cache hits, version mismatch and recovery counts without coordinates, raw queries, private identifiers or media. No new production instrumentation is part of this study.

## Verification scope

The [review record](review.md) lists commands, results, independent review and remaining limitations. As of the focused run, [workspace.test.mjs line 409](../../../tests/browser/workspace.test.mjs#L409) expected an empty selection after a room refresh and received `line-1`. Reconcile the intended selection behavior with the test before using the full browser suite as a release gate. No application changes were made to address it here.
