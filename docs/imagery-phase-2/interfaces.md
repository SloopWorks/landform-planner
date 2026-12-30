# Imagery integration checklist

[Brief](../work.md#choose-imagery-for-a-property--phase-2) · [Plan](plan.md) · [Interaction](design.md) · [Original behavior and budgets](baseline.md) · [Decision](../decisions/006-imagery-views.md)

## Boundaries and ownership

| Owner | Surface | Integration check |
| --- | --- | --- |
| Integration lead | `app.js`, `live-terrain.mjs`, `landscape/index.ts`, shared registry, request and session interfaces | Live sessions have one owner and a cancellation fence. No preview changes the stored image. |
| Jurisdiction researchers, aerial specialist and research verifier | [Jurisdiction review](../../explorations/data-sources/catalog/imagery-jurisdictions.csv) and delivery records | Confirm product, transport, flight precision, sampling, license and the next step separately. |
| GIS and photogrammetry | `shared/evidence/imagery-grid.ts` | Verify local discovery, projected footprints, sample centers, affine and checkpoint tests. |
| Worker | `worker/providers/imagery.ts`, `worker/index.mjs`, `worker/usgs.mjs` and satellite routes | Check current role before quota. Use one server-bound recipient and revalidate each pin and frame before export. |
| Satellite processing | `global-terrain.mjs`, `landscape/imagery-support.ts` and `landscape/imagery-projection*.ts` | Check classification before colour, retained bytes, distinct scenes after coverage and exact-day gaps. Compare browser worker coordinates with local cell centres and test cancellation. |
| Image processing | `landscape/imagery-raster.ts` | Validate a registered response, preserve the footprint, masks, valid neighbors, sample support and uncertainty. |
| Selection | `landscape/imagery-choice.ts` | Replay the recorded candidates by ID in both orders. Explain eligibility, preference and tie decisions. |
| Analytical science | HLS and Atlas comparison modules | Withhold quantitative change without distinct, calibrated common observations. Preserve the earlier display-only readers. |
| Rendering | `terrain-detail.js` and `terrain3d.js` | Share the registered preview and camera with Map. Check the texture budget, incomplete tiles, stale requests and camera restoration. |
| Browser interaction | Info, Layers, Atlas, help, legend and CSS | Match the approved controls with keyboard, phone, print and offline checks. |
| Performance and independent verification | `scripts/benchmark-imagery.mjs`, tests, review evidence | Repeat the same inputs on the base and candidate. Verify proofs and limitations on the submitted commit. |

## Aerial requests

The public registry in `shared/sources/imagery.ts` gives each delivery an ID, a product ID, a release interval, a recipient, an operation, a credit, a region, nominal sampling or unknown, and no output destinations. The Worker alone owns fixed upstream hosts. The registry and `shared/providers/imagery-contract.ts` define v1. Neither a name nor an external URL from a response chooses a route.

- Both sides check `epsg,west,south,east,north,columns,rows`. Use WGS84 UTM metres, west and north at the outer pixel edge. Browser-local coordinates increase east and south in feet. The region gate uses projected window geometry. No address, account, geographic pin, outline or attachment is forwarded.
- `GET /api/us/imagery` accepts one optional `mask=1`. It requests PNG32 at the same size and service even when one record spans the frame. Older clients retain the existing complete-frame JPEG and partial-frame PNG response. An old Worker may ignore the new flag. A response without an alpha-capable image remains viewable as the original, with unknown support. The flag cannot enable another destination, operation or read.
- `GET /api/imagery/{delivery}/catalog` takes `v=1` and a frame. It queries intersections even if a coarse image covers the full frame. Keep sanitized primary records, footprint rings in requested coordinates, date precision, source sampling and an immutable pin revision. Keep exposure polygons separate from tile and edition dates. A truncated result must be identified or refused.
- `GET /api/imagery/{delivery}/image` also takes `pins`. Check the exact eligible record identities, revision, interval, footprint and sample floor again on the same service. A display read uses one pin. An NC analysis window can require several compatible pins and complete coverage. The response must bind the requested pins and match the requested grid. Reject an unproven transform or registration. Treat unavailable, withheld and unsupported data as missing.
- An incomplete NC display catalog can include `X-Imagery-Limits`. The optional `tiles` token identifies a truncated list of 12. Subsequent four-digit years in ascending order identify flight layers that did not answer completely within the common deadline. For example, `tiles,2024,2026` leaves 2025 available for verification. A complete empty layer has no year token. Reject duplicate years, years outside the returned items, tokens contradicted by returned flight data and any limit on a complete response. The strict v1 body, including its combined `limited` flag, stays compatible with older readers. See [date checks](pixels.md).
- A masked US read and a nonempty NAIP intersection catalog can include `X-Imagery-Records`. This optional header has one `id.digest` entry per selected pin, comma-separated in response order. The first route uses the public IDs in `X-Raster-Source-Ids`, including the FPAC high bit. The catalog uses local IDs in `items` order. Each digest covers the registered product, service and raw record fields shared by the two queries. It carries no study geometry. These values bind the two reads and cannot authorize a request. The separate catalog `revision` still covers the projected footprint. Neither header nor raw record enters a saved project. The v1 catalog JSON and unmasked clients are unchanged.
- A masked `/api/us/imagery` recheck with `sourceIds` can return HTTP 404 with `X-Imagery-Pins: empty-v1`. The USGS or FPAC query must have completed with zero records. A smaller view can miss all those pins. Only a recheck covering the whole original frame can use that signal to withdraw the original. Treat an ordinary 404, missing header or interrupted response as inconclusive.
- Stop all related work on terminal denial, expiry, removal or cancellation. A provider refusal does not imply a signed-out account. Ordinary missing imagery can leave permitted same-study coverage in place. No blind retries, public caches or durable content stores. Disclose recipients and study budgets as specified in the interaction design.

## Satellite catalog

The Earth Search route validates each reviewed instant on the UTC day after converting its offset. The [shared reader](../../shared/providers/sentinel-claim.ts) checks scene identity against the TCI and SCL paths, collection, time, grid and band declarations. A conflicting scene cannot enter a date selection even when the day filter would ordinarily skip its ID.

When a catalog page fails the Worker's collection or time check, the reply remains HTTP 502 without a body. Only the Earth Search route can supply these two optional headers.

- `X-Sentinel-Conflicts` holds up to 12 comma-separated canonical IDs for internally inconsistent claims. A verified contradiction withdraws that observation.
- `X-Sentinel-Recheck` carries [versioned comparison records](../../shared/providers/sentinel-recheck.ts) for up to 12 individually coherent entries within the requested period. Its 8,192-byte limit includes each ID, UTC instant, path spelling for zone and month, byte fills and numeric asset grids. A changed time, source object, registration or fill can disprove a previously loaded observation or another page's candidate.

The headers contain no request footprint, external URLs or free text. The browser validates both, never adds a candidate from a rejected page and can cancel an affected staged save. Older clients ignore the headers. A generic failure from an older Worker cannot prove a change.

## Browser lifetime

Keep the original and optional discovery and viewing budgets on the live, nonserialized study. Load eligible observations as temporary registered planes. Hold no more than 24 MiB for retained observations, including quality masks. Track each plane’s real support even on a coarser working grid. The selector compares eligible planes on that common footprint and returns compact contributor indices for probes and display. Use the same rules when re-reading a visible crop. A hole in a dated view must reveal only a neutral background or permitted terrain. The old project refinement request bypasses the display pass. Clear the active view, cached imagery, comparison, probes, URLs and follow-on reads when the owner changes or access ends.

A denial closes all live imagery budgets for this study as soon as the response headers arrive. This includes the direct original, project detail, elevation detail, zoom and catalog. When simultaneous responses are already available, 401 (session expired) takes precedence over 403 (access refused), then 410 (source retired). Abort stalled requests without waiting for them. The Atlas queue separately stops the affected service on 403 or 410 and all services on 401. A session expiry clears the signed-in view even when the subsequent reload fails. See the [study](../../tests/imagery-cooldown.test.mjs) and [Atlas](../../tests/browser/imagery-atlas-access.test.mjs) checks.

[Explorer](../../tests/browser/imagery-explorer-lifetime.test.mjs) binds first-party address searches and survey probes to the tab's expected profile. It sends no profile to an external geocoder. An active first-party 401 cancels the other lookup, closes the dialog and clears the signed-in view. A late answer to a cancelled search cannot expire the next session.

A 429 or a service failure with a valid `Retry-After` stops the budget that received it. The open study also holds the longest retry deadline for that imagery supplier. The original, catalog, image, display and separately authorized project or analysis reads check it before spending a request. NC OneMap editions and four-band analysis share a deadline. Earth Search and Sentinel scene ranges share another. USGS and FPAC remain distinct, including on the original route. Elevation has its own limits. The deadline schedules no retries and never reopens a stopped budget. Eligible cached display samples can remain during a throttle. Refusal or expiry still ends access. [Synthetic cooldown checks](../../tests/imagery-cooldown.test.mjs)

Use [evidence changes](selection.md#when-evidence-changes) to invalidate every view of a withdrawn observation, including already rendered Atlas panels. A new view cancels outstanding display crops. A discovery refresh charges original and replacement planes to the same limit, counting a shared buffer only once. Verify the current owner before applying a correction. A stale crop from a previous selection cannot invalidate the new view.

The older [reference map](controls.md) uses `field-tools.js` and `worker/field-data.mjs`. It shares the profile check with the live imagery viewer. Scope reference choices, loading, print and capture to the current account and study. Keep local rendering controls independent of hosted access.
