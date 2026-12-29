# A property map that improves with each visit

**Design proposal · December 2026** · [Current lab](README.md) · [Visit registration](registration.md) · [Current map imagery](../../docs/imagery-fusion.md) · [Shared design consultations](shared-consultations.md)

## Decision

Open a useful map immediately. Let each visit improve the parts of the property it actually observed. Let a future feature read earlier work without forcing every owner to rebuild a property before opening it.

Keep a small, private catalog of dated observations and separately versioned products. A product can be an image tile, a set of camera poses, a coverage mask, a candidate object, a Gaussian tile or a simulation. The 2D map and 3D viewer ask the same catalog what is available for a place, date and purpose. Either can work without the other.

**Capture time belongs to the observation.** Keep the [capture dates and provenance catalog](provenance/README.md) alongside the products. A model trained in June from March and May images retains both dates and any undated inputs. Publication, download, training and export each have a different meaning. Trace a visible patch to a narrower set of images only where the producer has recorded that association.

**Existing studies remain readable without a bulk rewrite.** Adding an optional feature schedules zero work on unopened studies. A requested result may require new calculations or better observations. A corrected survey or an algorithm with global dependencies can require a wider rebuild. Show that scope and cost before running it.

## What the owner experiences

1. **Start with the map.** Open the packaged example, an existing offline study or the study's authorized public layers. Show the public aerial, terrain, mapped cover and soils where available. Retain hillshade and explicit gaps elsewhere. No capture, account for offline use, GPU training or live provider call is required to browse the example.
2. **Add a visit.** The owner chooses local photos or clips. Group by visit and camera, skip duplicates, extract sharp frames and show the result of matching. An unplaced clip can still support a private walkthrough. It contributes no geographic coverage.
3. **Review alignment.** Show the frame, independent check errors, old and new dates, and the area proposed for inclusion. Compare both images at the same scale. Keep rejected scenes separate. Only explicit confirmation enables a private map comparison.
4. **Explore.** Choose Public, Best available or a visit date. A swipe reveals changes. A tap identifies the selected source, pixel spacing, uncertainty, other visits and the reason for a fallback. A pin can open a matching original view. The same selection in 3D points to the same feature.
5. **Choose a goal.** Coverage might mean detailed overhead imagery, seeing the ground, being able to walk around an object in 3D, or checking a drainage connection. Switch goals without recapturing anything.

## What to keep from day one

Keep files outside the checkout in an owner-controlled local library, separate from saved studies. A local SQLite catalog with a spatial index and files addressed by content digest is sufficient for a first implementation. Keep a portable inventory so the index can be rebuilt. Scope both lookups and deduplication to the local privacy boundary.

| Record | Durable contents | Reason to keep it |
| --- | --- | --- |
| Source or visit | Stable revision, individual image or frame dates with precision and basis, unknowns, original bytes if retained, digest, publisher, rights, native resolution and validity mask | A future decoder can revisit one source. A URL alone cannot reproduce an acquisition. |
| Camera work | Original frame IDs and timestamps, lens calibration, selected frames, image features, matching database, sparse tracks, poses and rejected frames | New views can be matched to a frozen reference. Reuse the original feature order and image geometry. |
| Registration | Versioned transform to the study, control and independent check reports, valid footprint, horizontal and vertical references, units and uncertainty | Correct alignment separately from image decoding. Record the transform used by each output. |
| Observation or proposal | Stable feature ID, dated geometry, evidence status, source references, superseded revision, reviewer and conflicts | A reviewed drain remains identifiable after retraining or changing zoom. |
| Derived product | Type and schema, exact input revisions and roles, algorithm and parameters, spatial and temporal scope, quality masks, optional pixel or splat source index, output digest and location | Replay one calculation, inspect its lineage or discard a cache. |
| Accepted selection | A small revision listing compatible product references and display policy | Publish changes atomically. A failed job leaves the previous view intact. |

Keep original media only by explicit choice. Explain which future operations become impossible if the owner keeps previews alone. A centered point export or Gaussian viewer cannot recover source photos, independent control, the original feature database or a missing geographic transform. Keep provider bytes only where terms permit. Record an unavailable source as unavailable.

Respect the [existing coordinate conventions](../../docs/platform-plan.md). Store the source CRS, epoch if relevant, height datum, axes, unit definition, origin, cell-center convention and no-data rules. Convert checked east/up/south metres explicitly to the study's east/south offsets and absolute elevations in feet. Reuse the current confirmation boundary. A guessed origin, a matching name or a camera position alone cannot register a visit.

## Adding capabilities without rewriting old data

Treat each product as an independent contract. An illustrative catalog entry might be a ground-visibility mask, version 1, for a single tile and visit. Its producer might be version 3 of the visibility algorithm. Changing the algorithm and changing the data format are separate events.

- Give each product type its own validator and supported reader versions. New code can adapt old products on read. A breaking change gets a new type version alongside the old one. Unknown optional products remain intact when an older client saves its own edits. Unsupported required inputs block only their dependents.
- Each producer declares input types, spatial scope, time window, boundary needs, parameters, model or code version, outputs and validation. Declare queries for nearby observations as dependencies too. A newly arrived photo could satisfy a formerly empty query.
- Anchor tiles to an immutable projected grid with a fixed origin and level. Changing the outline changes the clip. It should not renumber the grid. Include adjacent pixels for matching, seams or filtering, then crop to the requested interior. Keep native observations at their original resolution.
- Build a key from product kind and schema, producer version, settings, tile or connected region, frame revision and sorted relevant input digests. Include the actual selected source set and relevant mask revisions. Avoid a global application version, whole-catalog timestamp or camera zoom in that key.
- Resolve only requested products. First check the accepted result, then a compatible cached result, then the least expensive missing prerequisite. Deduplicate work, checkpoint long jobs and support cancellation. Show a usable dated fallback during processing. Never use obsolete inputs for a new analysis without disclosure.
- Validate staged outputs and check that the input selection still matches before switching the accepted revision. Keep old runs reproducible while their inputs are retained. On deletion, remove dependent private copies, masks, previews and indexes, rebuild mixed products from survivors and invalidate outstanding jobs.

### What changes when something arrives?

| Event | Compute or review | Reuse |
| --- | --- | --- |
| Another copy of a clip | Record the visit reference if useful. Count identical observations once. | All existing products |
| A walk along the east ditch | Match new frames to nearby reference tracks. Update visible patches, neighboring seams and coarser overview tiles. | West field, soil units, terrain and existing storm |
| New vegetation classifier | On request, classify supported imagery in the selected area. Store a new prediction layer beside the old one. | Poses, aerial tiles, previous predictions and human labels |
| New splat renderer | Read or transcode compatible appearance tiles on demand. Rebuild object links for changed splat indexes. | Stable feature IDs, map imagery and all hydrology |
| Corrected camera alignment | Reproject all affected footprints and rebuild dependent products at both old and new positions. Recheck affected visits. | Original media, unchanged computations in camera coordinates |
| Confirmed change to a culvert | Create a separate scenario. Recompute the connected drainage domain including upstream ponding and downstream transfers. Use the full modeled domain if the dependency limit is uncertain. | Public imagery, camera matches and appearance |

An update to a physical process can affect distant cells. A new camera can also move every pose in a joint reconstruction. Start with [localization against a frozen reference](registration.md). Escalate to a new component or explicit joint solve if validation fails. Never invent a connection between disjoint captures.

## One map, several image products

Extend the registered window requests in [terrain-detail.js](../../terrain-detail.js) with a local composition step shared by the SVG map and WebGL terrain. Request the visible bounds and target pixel size. Return image, source index, date, spacing and coverage masks together. Clip to the study and preserve transparency. Keep the public source accessible in one action.

| Product | Appropriate use |
| --- | --- |
| Public orthophoto, dated satellite composite or owner-supplied checked orthomosaic | North-up map and terrain texture with source-specific limits |
| Local original pixels projected from calibrated views onto independently checked surfaces | Sharper patches where visibility, viewing angle, sampling and alignment pass checks |
| Overhead render of a Gaussian reconstruction | Optional visual comparison. Exclude inferred pixels from coverage, classification inputs, measurements and survey exports. |
| Ground-level clip with a good view of a bank and no usable overhead pixels | Ground inspection and 3D context. Keep the public overhead image. |

Correct camera tilt and terrain relief for an orthophoto. Choose the appropriate visible surface for roofs and canopy. A tree crown cannot supply an image of the soil beneath it. Test withheld ground marks, seam displacement, blur, occlusion and effective detail in both pixel directions. **Finer sampling and better positional accuracy are separate claims.** See [USGS on orthoimagery](https://www.usgs.gov/faqs/what-a-digital-orthophoto-quadrangle-doq-or-orthoimage) and [camera calibration and control](https://pubs.usgs.gov/publication/ofr20231033/full).

For Best available, first reject incompatible frames, unsupported pixels and dates outside the selected period. Rank eligible observations by the purpose, check quality, usable detail and freshness. Avoid averaging across a changed ditch or a seasonal boundary. Mark mixed dates and offer a single-date view. Keep analytically valid pixels separate from display fallbacks. A tiled [Cloud Optimized GeoTIFF](https://www.ogc.org/standards/ogc-cloud-optimized-geotiff/) is a useful import format for reading small windows of a large mosaic.

## Coverage that suggests the next visit

The camera summary in `landscape/capture-coverage.ts` counts bearings around a center. Geographic coverage needs a visibility test. Project the target surface into calibrated original frames. Exclude off-image, occluded, masked, blurred and unsupported samples. Group nearly identical video frames into one observation. Store independent directions, effective sampling, last seen date and registration quality separately by surface. A route drawn from GPS fixes grants no coverage.

Use a light veil over the public map for missing local evidence. Clear it where the chosen goal is met. Hatch weak views and flag conflicting or stale observations. Keep the source image visible. The headline percentage is the union of qualifying areas clipped to the selected target divided by the full target area. Count overlap once. If a denominator is undefined, show unknown. Count discrete checks like outlets separately.

| Goal | Evidence that counts | Example advice |
| --- | --- | --- |
| Ground inspection | Direct view of the ground at useful detail | Photograph the bank from a second accessible angle with fixed landmarks in common. |
| Overhead detail | Accepted original pixels finer than the local base with adequate registration | Extend overlapping downward views across the edge of the existing strip. |
| 3D inspection | Multiple distinct directions with enough parallax and a successful geometry check | Move sideways and include the far side of the structure. |
| Drainage | Dated review of a specified inlet, outlet or ponding location | Check the outlet after rain. Record uncertainty if the connection is hidden. |

Rank suggestions by the additional goal area or important unchecked features likely to be resolved, expected view quality, and effort. Avoid recommending restricted or inaccessible positions. Explain why each suggestion matters. A new visit can reveal change and reduce current confidence. Keep past coverage retrievable.

## Boundaries and delivery order

1. **Read-only map comparison first.** Use synthetic masked tiles and an owner-supplied registered orthomosaic. Verify the same source is selected at a probe in 2D and 3D. Keep the lab and library local. The private study envelope in `shared/study-view.ts` stays unchanged.
2. **Incremental visits.** Save reusable registration inputs by consent. Add visibility masks, date comparison, gap suggestions and a reversible tile review. The [existing merger](registration.md) uses common overlap. Expansion needs separately validated footprints and their union.
3. **Independent derived layers.** Add optional splat tiles, candidate surface classifications and stable object references. Bind per-splat indexes to a specific model digest. Use explicit, separate field records for verified observations. A private visit never silently alters evidence or routing.
4. **Scenario modeling.** Compare reviewed spatial inputs against the current uniform [field storm assumptions](../../earthworks.js). Preserve filled study routing separately. Test conservation of rainfall, infiltration, storage, measured or assumed transfers and unknown exits. Keep visual playback independent of storm time.

Keep personal imagery, locations, masks, camera work and derived models out of project saves, existing offline packages, guide payloads and field alignment. Isolate local state by profile and study, clear it on switch and require reconfirmation. Keep guest and live-provider gates unchanged. Native Quest retains its centered local import. Future sharing would require a separate reviewed contract and server authorization.

## Acceptance checks

- Open a legacy study offline. Verify zero new jobs and unchanged exports. Add a new producer and verify the first request computes only the absent dependencies. Log counts of decoded frames, matched pairs and rebuilt tiles in synthetic tests.
- Ingest the same clip twice. Coverage and work counts stay fixed. Add a narrow overlapping strip. Check new area once, untouched tile digests, seams, updated overview ancestors and both views at a known point.
- Place canopy above a path. A downward view covers the crown only. A side view reveals the path without replacing the aerial. Missing height stays unknown. An attractive splat render alone adds zero measured area.
- Change the datum, move a control or provide conflicting dates. Reject an unsafe alignment and preserve both dates. Cancel an update, switch accounts and erase a visit during rendering. No old image may reappear after the switch or deletion.
- Reproduce an old scenario from pinned inputs. Confirm that changing a renderer, zoom level, recognition model or private photo leaves it unchanged. Test a verified drainage change across a tile edge and stop transfers at terrain gaps.
