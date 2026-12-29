# How a provider becomes evidence

[Decisions and rollout](README.md) · [Evidence and tests](evidence.md)

This is an implementation sketch. Proposed files and examples describe boundaries for the next change. They have no effect on the current API. Keep each existing route working until its replacement passes parity tests.

## 1. Register a product, delivery route and capability separately

The [research catalog](../catalog/sources.csv) contains 219 products and services, with another 56 directories for discovery. The [Atlas directory](../../../landscape/atlas-catalog.json) covers 42 entries with different live, import and review capabilities. Neither list represents all the inputs to terrain, cover or soils. There is no one-to-one mapping.

| Current layer | Research IDs | What the running code actually asks for | Consequence |
| --- | --- | --- | --- |
| [nlcd](../../../worker/atlas-crops.ts#L131) | `usgs-annual-nlcd` | Year-filtered Esri ImageServer TIFF export for a bounding box, 1985–2025 in this implementation | Review this delivery route separately from MRLC file downloads. Record the year and verified release or mark the release unknown. |
| [inat](../../../worker/atlas-life.ts#L153) | `inat-gbif`, `gbif-occurrences` | Counts from GBIF for a selected dataset and reporting cell | Keep the aggregate scope. A direct iNaturalist API, observation media and exact sightings would be separate products and reviews. |
| [hydrobasins](../../../worker/atlas-vectors.ts#L227) | `hydrobasins`, optionally `wbd` | Basin attributes and a US subwatershed lookup | Two independent providers can contribute to one view. Preserve both statuses and credits. |
| [gridmet](../../../worker/atlas-climate.ts#L129) | `gridmet` | Daily values from one 2025 grid cell, aggregated into monthly rain and wettest-day totals | A regional climate cell does not measure every location within a field. Latest available year and supported year can differ. |

Use a static, reviewed registry. A product can have many routes and versions. A route may return several assets. A map layer can combine several products. Local imports can satisfy a domain contract without an external route.

| Proposed owner | Responsibility | Boundary test |
| --- | --- | --- |
| `shared/evidence/` | Small versioned runtime validators, common quantities, support and lineage types. Infer TypeScript types from validators as in [shared/schema.ts](../../../shared/schema.ts). | Browser and Worker parse the same positive and negative fixtures. No renderer, fetch, storage or DOM dependencies. |
| `shared/sources/` | Public descriptors and pure eligibility rules. Stable product and route IDs, supported domains, region, periods, resolution, input shape, sample/import/live capabilities and public notices. | Reject duplicate IDs, invalid date ranges, missing notices and dangling references at build time. Client projection contains no credentials or private endpoints. |
| `worker/providers/` | Private registry keyed by approved route ID. Fixed upstream origin and method, validated parameters, quotas, size bounds, response decoder, per-use policy and error mapping. | Inject fetch, clock and abort signal. Refuse unregistered routes, extra parameters, redirects and over-budget bodies. A caller cannot supply an upstream URL. |
| `landscape/evidence/` | Study lifecycle, scheduling, decoding of bounded raster windows and imports, normalization, dependency tracking and memory release. | Run with fake transport, without UI or D1. Clear pending work and private buffers on access change or study switch. |
| Existing domain modules | Terrain, water, cover, soils, weather and wildlife interpret typed evidence and compute results. | Deterministic functions take values, masks, parameters and references. No provider URLs, CSS or formatted strings. |
| Existing presenters | Atlas, Study, [legend](../../../landscape/legend.ts), print, AR and eligible Quest layers | Derive counts, availability, styles, precision, missing keys and citations from the same result. Rendering cannot promote evidence quality. |

Move one definition at a time behind the old [provider selector](../../../landscape/atlas.ts#L161). A new service for an existing domain adds its descriptor, server adapter or local decoder, policy record and fixtures. A new scientific quantity or type of support requires deliberate domain and presentation work. Do not turn the research CSV into executable configuration. Retire a route by removing it from discovery and dispatch, expiring related entries as required and preserving the identifiers, decoder compatibility and allowed attribution needed by older studies. Never recycle an ID.

## 2. Normalize meaning once

Keep the envelope small and each domain precise. A decoded result has an identity, spatial and temporal support, typed values, quality, provenance and applicable use decisions. A failed attempt has a reason and no invented values. Keep the last successful result and the most recent attempt separately.

Illustrative TypeScript for one part of the contract follows. A real wire shape also needs explicit bounds, runtime validation, versioned fixtures and separate encoders for binary rasters.

```ts
type Measurement =
  | { quantity: "precipitationDepth", unit: "mm", statistic: "sum" | "dailyMax" }
  | { quantity: "rainRate", unit: "mm/h" }
  | { quantity: "elevation", unit: "m", datum: string | null }
  | { quantity: "canopyHeight", unit: "m", reference: "ground" }
  | { quantity: "temperature", unit: "degC" }
  | { quantity: "temperatureDifference", unit: "K" }
  | { quantity: "landCover", codebook: string, edition: string }

type Attempt<T> =
  | { state: "ready", value: T }
  | { state: "partial", value: T, gaps: Gap[] }
  | { state: "empty" | "outside" | "unsupported" | "cancelled" }
  | { state: "failed", reason: Failure, retryAt?: string }
```

Here `Gap` identifies the affected part, cause and missing period or support. Use a closed list of failure reasons only when the state is `failed`. For example, HTTP 429 maps to `{ state: "failed", reason: "throttled", retryAt }` when a retry time is known. Caller cancellation maps directly to `{ state: "cancelled" }`. See the [recovery table](#4-handle-change-as-part-of-the-api) for actions.

Attach a measurement definition to a whole homogeneous band, series, column or scalar. Do not allocate an object for each pixel. A class code refers to a versioned classification. A count carries its counted entity, support and denominator when normalized. Indices, identifiers and array lengths are structural numbers.

### What travels with a validated result

| Record | Minimum fields and invariants |
| --- | --- |
| Source and acquisition | Stable product and route, publisher, distribution, upstream release and asset identifier when known, adapter and schema versions, observation window with precision, publication or revision date, retrieval time, validator or digest where available. Preserve unknowns and distinguish a selected year from a verified release. |
| Spatial support | Point and location uncertainty, footprint, polygon or reporting region, grid transform, CRS, axis order, origin, cell or node registration, dimensions, native and effective resolution, horizontal and vertical units, vertical datum and epoch where relevant. Keep exact study geometry inside its authorized context. |
| Temporal support | Instant, interval or climatology, timezone or calendar, sampling cadence, aggregation window, issue and validity time for forecasts. No invented first-of-month acquisition day for a year-only record. |
| Values and quality | Measurement or codebook per field, source unit, scale and offset, valid range, original fill rule, quality flags, valid count and denominator, gaps, uncertainty method and spatial support. Keep raw, normalized and display precision distinct. |
| Derivation | Result ID and immutable parent references by role, algorithm and parameter versions, transform, resampling, masks, user assumptions and model version if used. Include only contributing sources. Record requested but failed supplements separately. |
| Use | Applicable policy version, attribution, required notices and permissible destinations. Keep physical evidence class distinct from authorization, legal use and freshness. |

Follow the [W3C provenance model](https://www.w3.org/TR/prov-dm/) for entities, activities and responsible agents. Borrow footprint, datetime and asset roles from [STAC](https://stacspec.org/en/about/stac-spec/) where available and variable metadata from [CF conventions](https://cfconventions.org/cf-conventions/cf-conventions.html). No full interchange server is needed. The local [reconstruction lab schema](../../site-reconstruction/provenance/schema.sql) is a precedent for parent edges. Its private records stay in the lab.

**Three useful data shapes** cover the pilot. A raster has a frame, band definition, values and valid mask. A feature collection has a declared geometry type or explicit attributes-only scope, stable identifiers and typed columns. A series has ordered windows, a support reference and typed values. Add profile horizons and imagery mosaics through their own bounded records. Keep a soil map unit, an individual horizon and a modeled depth interval distinct. Separate mapped, observed, derived, simulated, inferred, proposed and appearance-only information. Derived results carry applicable restrictions from their ancestors.

**An example of a join** is the [pond indicator](../../../landscape/atlas-signals.ts#L28). Store the mapped pond polygon, the exact JRC occurrence frame, the OPERA classification date, which point was sampled and the rule version. Present the JRC percentage and OPERA class independently. They are different measurements. If OPERA changes, invalidate that comparison and its descendants only. The pond geometry stays usable. A new legend alone invalidates no numeric computation.

## 3. Put units and references in the domain

Use a small exhaustive table in `shared/evidence/units.ts` and pure conversion functions. Adapt [existing field formatting](../../../field-units.js), [survey axes](../../../shared/survey-axes.js) and [property frames](../../../landscape/property-frame.ts#L6). Use SI-compatible canonical units in new analytical modules. Preserve existing planner feet and version 1 wire values at their boundaries.

| Value | Normal form for new code | Required guard |
| --- | --- | --- |
| Height, depth, distance, area | metres or square metres, with separate quantity tags | Absolute elevation needs a recognized height reference for a cross-source comparison. Canopy above ground and depth below ground use different references. Area squares the linear scale. |
| Rain and temperature | mm for depth, mm/h for rates, °C for absolute temperature and K for differences | Require accumulation period, aggregation and completeness. A temperature difference uses scale only. A mean temperature and a peak temperature cannot substitute for one another. |
| Soil | Depth interval in metres with direction, component or prediction support, statistic, uncertainty type | Keep [SSURGO ranges](../../../worker/soil-profiles.ts#L56) distinct from [SoilGrids quantiles](../../../landscape/soils.ts#L365). No site-specific permeability from a regional cell. |
| Fractions, slope and direction | Unit fraction, gradient as rise/run, angle in degrees with defined reference | Percent uses a factor of 100. Convert gradient and angle trigonometrically. Treat headings as circular. |
| Class, mask and unknown | Exact class and edition, independent mask or typed missing value | Decode fill before scaling. Zero canopy can be valid, while code zero in a particular cover legend may mean unknown. Preserve native precision, never interpolate class IDs. |

A normalization operation should decode source fill and quality flags, apply documented scale and offset, verify range and quantity, convert once, then record the conversion. For example, 1.2 inches of accumulated precipitation becomes 30.48 mm over the same interval. The resulting value is unsuitable as a rate without time support. Aggregate from unrounded data. Round only the display. Use `null` for absent numeric values in JSON and the existing typed-array NaN or an explicit valid mask internally. Preserve the legacy terrain sentinel at its codec boundary.

Replace unrestricted arithmetic on column unit strings with named operations such as `differenceOfElevations` and `sumCompleteRainPeriods`. A producer must issue a new revision whenever it filters or reorders samples. The current helper cannot detect a permutation under a reused revision. Bind any durable column to a digest of the exact ordered layout. Validate sample kind, revision, order, grid registration, support, reference, compatible quantities and window alignment before evaluating. Require an explicit resampling step for differing supports. Record its kernel and masks. Use nearest or a declared area rule for classes and an appropriate, gap-aware operation for continuous values. Resampling to more pixels preserves the limits of the original accuracy.

**Protect the axes.** Local XY increases east and south from the northwest corner. Z is absolute up. Projected easting and northing retain native horizontal units. The comparison frame uses east, up and south in metres. The bundled survey uses 1200/3937 metres per legacy US survey foot. Normalized live and imported lengths use 0.3048 metres per international foot. See [NIST definitions](https://www.nist.gov/pml/us-surveyfoot) and [the implementation](../../../landscape/property-frame.ts#L6). Clarify the blanket wording in [shared/project.ts](../../../shared/project.ts#L4) before reusing it for new arithmetic. Do not reinterpret existing files. A survey round trip checks numerical consistency only. Unknown datum, proposed grades and visual alignment cannot establish survey control.

## 4. Handle change as part of the API

Keep provider requests separate from versioned collaboration routes. Preserve the [hosted Worker gate](../../../worker/index.mjs#L57), including its checks before cache, quota and upstream access. Enforce current project and item authority separately whenever saved state is involved. Clamp every upstream request at the server even if the client has already checked it.

**For the existing crop GET**, keep a successful bounded TIFF response. Validate content type, byte count while reading, dimensions and decompressed size, registration and expected bands. Record the requested year separately from the verified period. The current [year filter](../../../worker/atlas-crops.ts#L141) establishes only what was requested. Verify the returned asset against trustworthy metadata bound to those bytes or a pinned item and edition. Reject a conflicting year. With no independent evidence, label the period unverified and exclude the frame from dated comparisons, trend calculations and time-specific claims in exports. Carry a bounded contract version and confirmed asset metadata in typed headers or a small paired manifest. Never infer a collection version from a year alone. Extend the caller to parse failures before changing the server. Restrict any JSON error to a stable reason, affected scope and optional retry time. Never forward upstream bodies or URLs into the UI.

**For JSON**, offer an explicit new representation alongside the old one until both readers are covered. Validate at provider ingress and again at the consuming boundary. For example, a basin result might have a ready primary and an optional component marked failed with reason `timeout`. A regional weather series needs a cell reference, start and end, quantity, unit, complete or missing intervals and provenance. Preserve old display rounding in the legacy presenter. Do not require a shared network call to normalize a local file.

| Event or reason | Handling and user-visible outcome |
| --- | --- |
| Unsupported region, source retired, unverified coverage | Use known region and edition rules locally. An unknown footprint may merit a bounded check on request. Treat a missing endpoint as a service or version issue until coverage is established. Mark retirement explicitly. |
| Successful empty response or masked cells | Show a valid empty query separately from no usable pixels, valid zero and missing observations. Detail the sampled footprint, time and denominator. |
| Missing optional part or partial year | Set a shorter independent deadline for the supplement inside one parent budget. Preserve the primary and name the gap. Allow a targeted retry. Exclude incomplete periods from calculations that require completeness. |
| 429 or service cooldown | Carry 429 and valid Retry-After through every layer. Stop scheduling requests sharing that limit, including new years. Respect both [HTTP date and delay seconds](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3). Show when the user can retry. Never cache the [429 response](https://www.rfc-editor.org/rfc/rfc6585.html#section-4). |
| Timeout, network, transient 5xx | One owner controls retries. Start with at most one jittered retry for an idempotent read when the provider permits it and the total remaining budget allows. Honor longer server delays by deferring. Provide a manual retry and an eligible dated prior result. |
| Invalid input, too large, unauthorized, revoked | No automatic retry. Explain how to narrow an oversized study. On access loss abort, invalidate outstanding completions, drop affected private state and refetch authority before any reuse. |
| Bad shape, changed unit, unexpected CRS, schema or quality drift | Reject invalid values before promotion, isolate the route and surface a version issue. A harmless new optional field can be ignored at ingestion. Unknown required semantics cannot default. Do not overwrite a known good result. |
| Cancellation or study change | End silently, propagate abort and discard all obsolete completions. No automatic fallback. Allow a fresh request without the previous task clearing its progress. |

**Separate versions.** Track the upstream product release, asset validator or digest, parser version, normalized schema version, derived algorithm and presentation version independently. Keep the date of retrieval separate from the asset version. When the provider supplies no stable version, record that limitation. A digest can identify consumed bytes when lawful. It cannot recreate discarded data.

At a permitted refresh, check the release index or conditional request first. On a valid 304 reuse only the corresponding authorized representation and update the check time. If its body is gone, issue a bounded full request if permitted. Decode new bytes into a candidate, compare expected and actual metadata, bands, class codes, range, sample count and valid fraction. Hard failures prevent promotion. Large plausible shifts merit review against the previous comparable release and an independent fixture. Seasonal change alone is no proof of a bad source. Mark only direct and transitive dependents out of date. Keep previous study assumptions until the user accepts a new survey or reruns a calculation.

For rollout, validate provider-specific fixtures against old and new decoders on the same allowed inputs. Enable the new adapter for a limited internal case, compare summaries and masks and revert the registration if necessary. Prevent a disabled reader from opening a newer format it cannot interpret. Scheduled checks require a permitted automated route, an explicit budget and a non-private reference area. Otherwise use fixtures and a manual metadata review.

### Regional fallback

Before every fallback, authorize the alternate recipient, purpose and minimum necessary location precision independently. If permission is absent, send nothing and offer the user an allowed alternative. Select by intended use, footprint, compatible reference, evidence class, resolution, time and quality. Preserve the distinction between an outage and a confirmed gap. A regional coarse surface can help a visitor orient the map during an outage. Keep its source and coverage labeled and disable fine grading there. Preserve the existing [border checks](../../../live-terrain.mjs#L299). Never fill across unconfirmed vertical datums or extrapolate flow across missing terrain. Crossing a jurisdiction can also change permitted uses.

## 5. Make the first useful result independent

- **Start small.** Render the study frame and usable terrain once validated. Run optional registered imagery separately and install it only if its frame and request still match. For NLCD, start the requested year alone. Expand to selected years on explicit comparison or history requests. Display pending or missing years in the timeline and disable unsupported trend computations.
- **Keep selection stable.** The [current controller](../../../landscape/atlas-controller.ts#L60) selects and pins by array position. Identify each frame by source, asset or request identity, period and revision within the study. Merge late arrivals by identity, sort, then resolve both positions again. Keep the same identities in the inspector, comparison, playback and export. A missing or superseded frame requires an explicit unavailable state or a new selection. Never rerun initial activation for each arrival.
- **Schedule per study.** Key a task by access scope, frame and outline revision, route, release, normalized query and representation. Join identical in-flight work within the same authorized context. Detach one subscriber without cancelling others. Use a bounded queue with visible requests ahead of optional history. Try two concurrent background reads per service initially, subject to stricter terms. Maintain a total request, byte and elapsed-time budget that includes fallback and retries. The server independently enforces service and aggregate limits. A browser queue cannot coordinate a shared provider quota.
- **Commit once.** Stage the entire result locally. Before replacing state check signal, current task identity, study, permissions and input revisions. Update layer, backing data, anchor and status atomically. A finalizer may remove only its own pending entry. Freeze the selected generation before exporting and recheck inclusion rules and access after async steps. A new request must never mix generations in the same export.
- **Do less work.** Reuse [scanline](../../../landscape/terrain-model.ts#L226) for each raster row after parity testing. Reuse masks and positions only for an identical outline, frame, transform, grid and sample convention. Evict by retained bytes and release buffers when a study closes. Avoid cloning a full grid per presenter and recomputing cover on unrelated completions. Keep numeric work independent of PNG encoding. Coalesce redraws to animation frames.
- **Protect interaction.** Chunk remaining expensive decoding or move it into a cancellable browser worker if profiles justify it. Bound decoded dimensions before allocation. Transfer owned buffers deliberately. Keep a yielding fallback for single-file offline studies. No network, parsing or data joins in the headset frame loop.
- **Explain state locally.** In the existing layer inspector show availability here, observation window, resolution or reporting scope, source, validity and missing areas. Retain old results during a failed refresh only where allowed, with date and reason visible. Keep keyboard focus, viewport, active probe and other layers stable. Never reset an entire map to retry one supplement. Pair any UI change with legend, help, onboarding, print and affected client checks.

## 6. Decide what may be stored or shared

Reconcile the [rights review](../catalog/rights.md) against the **exact** product, route, input release, processing and destination. Keep those research decisions as evidence for review. Runtime permission comes from explicit reviewed policy. Separate interactive use, paid use, internal retention, HTTP caching, derived computation, training, offline distribution and sharing. Treat raw, rendered and derived outputs individually. Hold any unresolved use and check notices for every contributing input. An unresolved right does not become permission by refetching.

| Destination | Proposed behavior |
| --- | --- |
| In-flight and memory | Limit to the active authorized scope. Respect service restrictions. Do not persist precise requests for later reuse or diagnostics by default. |
| Worker cache | Preserve private no-store responses to clients. Only allow an internal copy for a reviewed route and representation. Use a canonical key including product, route, release, format, query, projection, dimensions, resampling and decoder or policy version as applicable. Keep private and precise study-specific data out of shared keys. Never coarsen a scientific query just to gain a hit. |
| Dated result | Distinguish a freshness deadline, maximum permitted retention and mandatory revalidation. Serve an older copy only within applicable terms, current access and intended use. Purge withdrawn or expired material under the reviewed policy. Hold stale safety-sensitive decisions. |
| Offline, exports and sharing | Filter each included product, derivative and notice for the destination and recipient before serialization. Explain exclusions. No hidden raw payload or private file handle in a printable, scene, export, model or AI summary. Require an explicit selection where already mandated. A downloaded file cannot be remotely revoked. Exclude material whose terms or access model require that capability. |
| Durable storage, if approved | Scope by project, purpose and version. Set ownership, hard limits, expiry, deletion, attribution and restore behavior before writing. Never store raw provider responses in room updates, logs or project annotations. |

The [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) keeps contents local to a data center. It is unsuitable for an application-wide service lock, a durable archive or proof of retention. For routes with a strict shared quota, use an appropriately coordinated limiter or keep the feature off until the quota can be met.

## 7. Persistence and recovery

**Now** use an in-memory evidence record and test the boundary explicitly. Keep the current D1 snapshot and scene pair bounded. Preserve the server’s revision, nonce, membership and survey checks. An old file without a source manifest should say the earlier release is unknown. If the user needs to reproduce the exact decision, distinguish three levels of support.

1. **Citation** identifies an input and its role.
2. **Verification** checks whether a supplied copy matches the version or digest used.
3. **Replay** requires the exact accessible inputs, transformation versions, parameters and reference. If rights or availability prevent replay, say so and preserve what can lawfully be explained.

**If historical comparison is approved**, begin with a bounded project evidence manifest. A possible relation is `project_evidence(project, revision, result_id, summary_version, summary, expires_at)` with a composite key on the first three fields and cascading project deletion. Bind it to the exact saved survey and payload revision, with explicit rules for metadata-only revisions, pruning and collaborator access. Require the same current access and write fence as the project. Record server-verified facts separately from client-supplied local claims. Treat result IDs, digests and support summaries as potentially identifying. Have the operator review these fields before persistence. Use opaque project-scoped references and keep any integrity digests internal. Never expose equality of results across properties. Store only sanitized identifiers, dates, allowed credits, support summaries, roles, policy and processing versions. Never accept arbitrary URLs, source declarations or client flags as authority.

**Check integrity independently.** A future additive payload manifest could include byte length, ordered chunk count and a digest per representation. Mark each representation as legacy or manifest-required on its owning revision independently of the manifest. Commit the marker, payload and manifest in the same revision-fenced transaction. Carry the marker and manifest forward on metadata-only revisions. Validate continuity, length, digest and schema before exposing or replacing a result. Use the legacy reader only for positively identified legacy rows. A missing marker on a new revision or a missing required manifest is an integrity failure. Missing or corrupt data should trigger a bounded reread followed by an explicit recovery state. Restore the approved matching revision if one exists, or offer reimport as a distinct study. Never reconstruct a survey from the decimated scene or silently replace it with today's terrain.

**Only if larger permitted assets become necessary**, evaluate private object storage for immutable bytes with a separate lifecycle from mark media. Stage a bounded object, verify it, attach its reference using a revision-checked transaction and clean up failed or abandoned writes. Make retries idempotent. Authorize each read, expire references and exercise deletion and restore drills. Do not assume a single atomic transaction across D1 and object storage. A continuous provider mirror, permanent historical archive and externally collected metrics would each require their own decision.
