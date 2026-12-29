# Before adding another data source

Architecture review and recommendations for Landform Planner · 28 December 2026 · application revision `f61e9e0`

**Start with the existing annual land cover layer.** Make one requested year fast, traceable and independently recoverable. Then prove the same foundations work for a weather series and a watershed with an optional second source. This reaches the browser, Worker, storage boundary and offline reader without onboarding another provider.

The main risk today is a plausible map whose inputs changed, disappeared or arrived late. The main measured speed problem is avoidable browser work. Keep the existing application, D1 access model, terrain sampler, domain engines and bounded headset scene. The changes below are proposals. No runtime, retention, schema, authorization or deployment changes accompany this review.

[Technical design and examples](design.md) · [Evidence and reproduction](evidence.md) · [Review record](review.md) · [Source inventory](../catalog/README.md) · [Storage and reuse screening](../catalog/rights.md)

## Decisions in order

| Priority | What to deliver | Why now | How to know it works |
| --- | --- | --- | --- |
| 1 · Before adding sources | Bound requests and commit results atomically | A simulated rate limit produced 41 requests. A late optional watershed request erased a valid primary result. A cancelled import changed the active pack. | One initial raster request for one year. No new attempts after a throttle. A failed supplement has its own status. Cancellation or switching studies leaves all old state intact or clears it on access loss. |
| 2 · In the same pilot | Put typed measurements, lineage and route permissions between adapters and domain code | A two-field climate response passed the client check. Project snapshots omit imagery contributions. Columns permit arithmetic on arbitrary unit strings. | Malformed responses cannot render. Invalid joins fail before calculation. Every pilot value identifies its source, support, time, unit or codebook and transformation. Unverified dates stay explicit. |
| 3 · Before broadening history or imagery | Publish useful results independently and reuse layout work | A 25,600-cell layout took **772.5 ms** on a synthetic 1,024-vertex boundary. Using the existing scanline helper took **5.6 ms** on the same input. Terrain also waits for optional imagery. | Exact cell parity, responsive cancellation and interaction, usable terrain during an imagery stall, visible first year during a history stall. Measure phone and desktop separately. |
| 4 · Before the next adapter ships | Make one reviewed registration sufficient for a source using an existing domain | Discovery, dispatch, scope, transforms, legends and export assumptions live in different modules. | Add and remove a synthetic second regional adapter using only registration, adapter and fixtures. Unrelated renderers, models and host routes stay unchanged. |
| 5 · Before promising reproducible shared results | Design a small versioned evidence summary and test save, reopen, refresh and rollback | A saved project, portable scene and offline study retain different information. Some evidence may be fetched again. | A user can tell what informed the saved decision, what changed and what is unavailable. A legacy file still opens. No new persistence until retention and sharing are approved. |

**Defer** a new spatial database, permanent raw-data mirror, global job queue, universal geospatial schema, bulk migration of all adapters and a headset protocol change. Reconsider them when a measured workload or a concrete shared-use requirement demands them. [Database findings and thresholds](evidence.md#database-and-capacity) explain why.

## Where the system works and where it breaks

The [property foundation](../../../docs/property-foundation.md) already separates the study frame, a catalog of loaded evidence, column operations and the rendering clients. The [platform plan](../../../docs/platform-plan.md) separates an editable project from its portable scene and collaborative marks. Extend those boundaries.

| Current route | Useful existing safeguard | Gap that grows with more sources |
| --- | --- | --- |
| [Browser discovery and dispatch](../../../landscape/atlas.ts#L149) → [Worker provider routes](../../../worker/index.mjs#L57) → [crop decoding](../../../landscape/atlas-crops-raster.ts#L77) | Hosted access check before Worker cache, quota and provider calls. Bounded raster reads and projection checks. | Four-way batches span all years, some errors become generic failures, and capability is only a weak indication of availability at this place and time. |
| [Climate adapter](../../../worker/atlas-climate.ts#L1) → [browser](../../../landscape/atlas.ts#L149) | Server can limit an expensive upstream lookup to a compact summary. | Worker constructs a presentation-shaped Atlas layer. Display labels, formatted values and provider decoding change together. |
| [Terrain selection](../../../live-terrain.mjs#L363) → [map](../../../app.js#L1823) → [study evidence](../../../landscape/index.ts#L311) | Border terrain checks datum, quality, overlap and continuity. Imagery and measurements have distinct roles. | Optional work delays initial use. Broad retry can clear independent successes. Some browser requests bypass the common Worker path. |
| [Site and sample columns](../../../landscape/property-fields.ts#L13) → [derived signals](../../../landscape/atlas-signals.ts#L28) → [available layers](../../../landscape/property-catalog.ts#L35) | Checks sample kind, revision, count and array lengths. Preserves unknown cells and visual-only evidence. | Source strings and one navigation target cannot reconstruct multi-input results. Compatible arrays can still represent incompatible quantities, dates or spatial support. |
| [Save and restore](../../../landscape/project-bridge.ts#L214) → [runtime validators](../../../shared/schema.ts#L243) → [project API](../../../worker/platform/projects.ts#L44) | Transactional revision check, immutable survey guard and distinct snapshot and scene. | Whole payload replacements, limited provenance and no application-level history of prior payloads. |
| [Offline study](../../../landscape/offline.ts#L187) and [portable scene](../../../landscape/project-scene.ts#L120) | Offline typed arrays preserve gaps. Scene has bounded geometry. Private reconstruction stays local. | Different representations need explicit inclusion decisions. A valid in-memory layer has no automatic right to travel with a download or be shared. |

## Proposed flow

```mermaid
flowchart TD
  R[Reviewed product and delivery definitions] --> D[Directory and eligibility]
  R --> W[Authorized Worker adapter]
  D --> Q[Explicit selection and study request queue]
  Q --> W
  W --> V[Validated response or typed failure]
  L[Local file or packaged example] --> N[Domain decoder and unit conversion]
  V --> N
  N --> E[Validated evidence and provenance in memory]
  E --> A[Domain calculations with named inputs]
  E --> P[Map, legend, inspector and comparison]
  A --> P
  E --> G[Check rights, audience, size and access]
  A --> G
  G --> O[Selected offline study]
  G --> S[Editable snapshot and separate portable scene]
```

The directory describes possibilities. The loaded catalog describes what this study actually has. The project service owns access, revisions and sharing. A live request never starts just because a directory entry is visible. Local evidence follows local-only rules. No new upload path is implied.

## One testable delivery sequence

Each step can ship independently once its own gates pass. Keep existing routes readable throughout. Use the [design](design.md) for ownership and data contracts and the [test matrix](evidence.md#acceptance-matrix) for expected behavior.

1. **Capture the failures.** Turn [the probe](probe.mjs) into focused regression assertions in the existing Atlas, property and browser suites as each fix lands. Add deterministic delayed promises, a controllable clock, request counters and synthetic fixtures. Record current case counts, time to first usable result, main-thread work and peak bytes. Triage the existing [workspace test failure](evidence.md#verification-scope) separately.
2. **Make existing operations safe.** Preserve upstream throttling information. Bound optional work separately. Commit pack, anchor, layer and status together after checking the active request. Snapshot only settled studies or an explicitly frozen generation. Test cancellation, revocation and delayed completions first. These fixes do not need a new database.
3. **Pilot one mapped frame.** Move NLCD metadata and validation behind a typed adapter. Keep the existing TIFF transport. Request the selected year first, offer additional years explicitly and show exactly which verified years support comparisons. Keep selected and pinned frames stable as more dates arrive. Reuse the scanline calculation after parity tests. Keep old output fixtures for the same complete year sets.
4. **Prove reuse across shapes and regions.** Decode gridMET into typed monthly quantities with missing-day rules. Keep a compatibility presenter for existing consumers. Return the US watershed supplement independently from the primary basin. Run a synthetic regional provider through the same contract and remove it. Promote shared logic only after two real callers use it.
5. **Resolve persistence intentionally.** Design the minimum historical receipt for the user decision, including rights and expiry. First test it in memory. If approved, add a compatible reader, enable writes selectively, exercise recovery and deletion, then enable a second client. Keep the original survey, legacy readers and current offline behavior usable throughout.

**A practical acceptance journey** is a grower deciding where to inspect a path crossing after rain. Open terrain while imagery is still loading. Inspect a year of land cover, identify the local terrain coverage and the wider support of the precipitation data. A missing watershed supplement should leave the main basin visible. Change year and see which results depend on that year. Save a proposed inspection pin, reopen and compare the earlier evidence with a refresh. A mapped channel, simulated flow and an observed culvert remain distinct. A terrain gap stops the route. Nothing here authorizes grading or field placement.

The first implementation should finish steps 1–4 on existing data before expanding the source list. Step 5 needs a specific sharing requirement and the project’s human review for property data and retention. Treat screen and protocol changes as separate design and verification work under the [project guide](../../../AGENTS.md).
