# How Landform handles live evidence

[Working with sources](property-atlas.md) · [Design and acceptance](data-foundation-plan.md) · [Project integrity and rollout](project-service.md) · [Research inventory](../explorations/data-sources/catalog/README.md)

A source entry describes a possibility. A result belongs to an authorized study. Its source, time, spatial support and missing observations must survive presentation. A saved citation can identify what someone saw even when they cannot reproduce the original service response.

## What a user can do

| In the planner | What to check |
| --- | --- |
| Layers → Imagery choices | Check the [priority, date filter and search history](imagery-phase-2/controls.md). Inspect a point to tell a valid contributor from fallback or a gap. **Review lookup** explains where an optional search would send the study extent. |
| Fields → Study imagery | [Compare loaded images](imagery-phase-2/timeline.md) with one camera. **Use this area** fixes a clipped square for coverage counts. Photographs support visual inspection only. |
| Fields → NASA HLS vegetation indices | Check the mask and the [verified bands](imagery-phase-2/indices.md) at the probe. A paired NDVI estimate needs sufficient common native pixels. A legacy resized view cannot prove which pixels contributed. |
| Fields → USGS Annual NLCD | Select one year, inspect the classified count and acquisition period, then choose a second year to compare. Load history fills missing years. Cancel keeps completed maps. A service response without reliable year metadata is a preview. |
| Climate → gridMET | Check the 2025 regional cell, credit, valid days and complete months. A missing daily estimate makes that month and the annual total unknown. An incomplete year can still support individual monthly comparisons. |
| Water → HydroBASINS | Use the basin even if the US supplement fails. After a temporary failure, **Retry subwatersheds** requests only WBD. A refusal or retirement stops both the supplement and combined refresh in this study. Empty, outside and failed queries have distinct meanings. |
| Terrain and landscape | Inspect elevations as soon as terrain arrives. Imagery can finish later. Cover, soil, flood and geology components report independently. Retry retains completed work, including decoded geology tiles. Regional soil predictions cannot replace survey horizons. |
| Reopen a project | The 2025 weather summary shows the earlier total, coverage and retrieval date if present. Refresh to compare. Equal totals cannot prove identical monthly inputs. A legacy project without that citation cannot identify the previous weather release. |

The annual view keeps the inspected and pinned frames by identity as older years arrive. While the divider or opacity moves in 2D, a temporary canvas avoids encoding each preview as a PNG. Committing the value restores the image. The print sheet has its own static surface. The [layer guide](layer-legends.md) describes shared visual keys.

## Adding or retiring a delivery

1. Review the exact product, distribution service, geographic and temporal limits, terms, recipients, credit, resolution and transformation. Record the source in the [inventory](../explorations/data-sources/catalog/README.md). Research rows do not enable requests.
2. For an Atlas layer, register the product, stable ID, delivery, region, domain, version, attribution and allowed outputs in [the Atlas registry](../shared/sources/atlas.ts). Maintain the source name, access disclosure and interpretation limits in the [Atlas catalog](../landscape/atlas-catalog.json). Add the source to its lens menu in the [Atlas directory](../landscape/atlas.ts). For aerial previews, use [the imagery registry](../shared/sources/imagery.ts) and [window contract](../shared/providers/imagery-contract.ts). Keep the display and four-band operations separate and leave the destination list empty. Reserve retired IDs. Disable a delivery with its enabled flag. Preserve older credits for permitted files.
3. Bind the reviewed adapter in the browser and Worker registration lists. The lists hold executable functions separately so client metadata cannot choose upstream hosts. The selected ID wins in overlapping regions. No implicit fallback to a different recipient. Use the existing domain presenter where possible. The host router, project schema and map renderer need no new control flow for a regional variant.
4. Decode at the service boundary and validate the response again before presenting it. Keep numeric measurements and nullable validity separate from chart strings. Check period, datum, original axes, registration, scale, fill, coverage and truncation. Quarantine unsupported versions. A new report shape needs its own decoder and fixtures.
5. Test removal, disagreement between registries, overlap, empty and partial responses, late completion, throttle, export notices and reopening. Run the focused tests below and the [repository gates](../AGENTS.md). Exercise the app at desktop and phone sizes with synthetic providers.

The Atlas registry governs annual NLCD, HLS, OPERA, gridMET, HydroBASINS and the WBD supplement. Reserve aliases for every catalog, native and legacy route when retiring a delivery. See [imagery routes and access](project-service.md#imagery-routes-and-access) for provider checks and [ADR-006](decisions/006-imagery-views.md) for the separation between live views and the original survey.

## Operations and units

The [imagery session](../landscape/imagery-session.ts) shares **32 reads and 40 MiB** across the original lookup, automatic discovery and reviewed searches. Visible detail in Map and 3D shares a separate **32 reads and 64 MiB** per open study. The initial lookup and each additional search have a 35-second outer deadline. Sentinel processing has 34 seconds and the NC four-band lookup has 15 seconds. Panning, changing dates and cancelling never restore spent requests or bytes. Retained imagery, classification, flight-day and NC analysis arrays share a **24 MiB** limit. Temporary decode buffers, canvases and graphics memory are additional.

[Sentinel-2](imagery-phase-2/sentinel.md) checks up to 12 distinct candidates per search and reads classification before color. The first complete image can still improve. Where regional imagery is eligible, automatic discovery leaves room for reviewed searches. The [selection rules](imagery-phase-2/selection.md) compare loaded observations and count eligible centers within the outline. A valid aerial sample can still have unknown clarity. Imagery leaves the survey unchanged.

The [Landscape readers](imagery-phase-2/interfaces.md) maintain separate retry state for cover, soil, flood, geology, well and aquifer services. A refusal or retirement stops that source for the study, including pending work that has yet to start. A finite delay still allows recovery. Retrying unrelated layers must preserve those decisions.

The Atlas controller owns a separate study scope. Identical in-flight crop, life, vector and climate GETs share work. CSB and JRC use separate byte ranges bound to the current profile. Denial and cooldowns for those reads survive cancellation and grading. A session expiry ends all reads, including when a simultaneous service refusal would otherwise stop only that supplier. [How the study and Atlas handle concurrent replies](imagery-phase-2/interfaces.md#browser-lifetime). Offline saves recheck each included layer, its origin and its offline permission after packaging the application. A reader has a deadline that includes queueing. Cancelling the last reader cancels the request. The queue permits four concurrent requests, two per service, prioritizes visible work and limits a study to 80 starts and 32 MiB per minute, with 2 MiB per response. Explicit history has a separate two-minute window. The Worker checks access and the shared IP budget independently. A single gridMET read can retry one network or gateway failure with jitter within the same deadline. A 429 stops additional starts for that delivery until the cooldown expires. Missing results can be requested again. Never retry writes as if they were reads.

The Sentinel-2 overview reports clear coverage and contributor shares over the entire rectangular image, including padding and gaps. The live preview counts centers inside the outline. The [Fields comparison](property-atlas.md#which-observations-count) uses its own grid and the applied area. Those percentages can differ for the same study.

[Measurement functions](../shared/evidence/units.ts) distinguish absolute temperatures, differences, rates, depths, slopes, percentages and international and US survey feet. Mask fill before scaling. GridMET keeps millimetres in the domain. Existing local map geometry stays east and south in feet. [Sample columns](../landscape/property-fields.ts) require the same sample order, revision and declared quantity. Elevation differences require matching vertical references. Survey low and high ranges are distinct from modeled 5th and 95th percentiles. Unknown values remain gaps. Visual alignment, proposed grade and regional climate are unsuitable as survey control.

## Retention and recovery

| Delivery or representation | What survives |
| --- | --- |
| Live annual NLCD, HLS, OPERA and HydroBASINS including WBD | Interactive study only. The print, export and offline filters remove the underlying layers and recompute derived Atlas outputs from the permitted inputs. These services do not enter the scene or AI input. |
| Live gridMET | Monthly summaries in local files with credit, period and cell. A bounded version 1 citation travels with the current editable project snapshot. The comparison uses the last successful save. Offline files omit the project citation. It includes the route, period, retrieval date, unit, complete month count and nullable total. No raw daily observations, coordinates or service URL in the citation. |
| Original imagery | An eligible project grid can retain overview coverage and contributor dates and proportions. This describes the overview, even after [a separate opt-in for a finer project JPEG](workspace.md#save-a-sharper-view-for-quest). Offline files use the permitted overview. |
| Temporary imagery | Alternative images, zoom patches, NC four-band previews, timeline selections, masks and comparison areas stay in the open view. They stay out of print, exports, offline copies, shared projects, live sessions, AI, Field AR and Quest. Changing studies or losing access clears the affected view. |
| Local material and packaged examples | Keep their existing controls. Selected local drawings and attachments can travel with a private offline file. A packaged example is independent of a live service. Do not distribute a private file just because it can be saved locally. |
| Project data | The current snapshot and portable scene have separate byte counts, ordered chunks and project-specific digests. On corruption the service checks access and rereads once. Restore an authorized, matching backup or reimport as a separate project. Never rebuild a survey from the headset scene. |

The save form explains which summaries travel with the project. The citation records client-reported inputs. It cannot authorize a download or attest that a provider issued a particular value. Current-project metadata adds no historical revisions. No provider archive, new object bucket, telemetry, training use or changes to the Quest scene protocol. Review permitted uses anew before expanding distribution. Migration 0007 needs an authorized rollout with old writers drained. See the [service runbook](project-service.md).

## Local verification

Use Node 24 and the [isolated environment](../AGENTS.md). The benchmarks use synthetic inputs. Report the browser, rendering mode and sample count with timing results.

```sh
npm run build
node --test tests/{source-registry,remote-providers,provider-api,measurement,property-foundation,evidence-*,atlas-*,project-evidence,platform}.test.mjs
LANDFORM_OFFLINE_BROWSER=1 node --test tests/browser/{atlas-annual,terrain-progress,property-atlas}.test.mjs tests/offline-browser.test.mjs
node --test tests/imagery-*.test.mjs tests/atlas-imagery.test.mjs tests/nc-imagery.test.mjs
node --test --test-concurrency=1 tests/browser/imagery-*.test.mjs tests/browser/{atlas-imagery,nc-imagery,terrain-detail-imagery}.test.mjs
node scripts/benchmark-annual.mjs
node scripts/benchmark-evidence.mjs
```
