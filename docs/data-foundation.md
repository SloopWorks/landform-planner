# How Landform handles live evidence

[Working with sources](property-atlas.md) · [Design and acceptance](data-foundation-plan.md) · [Project integrity and rollout](project-service.md) · [Research inventory](../explorations/data-sources/catalog/README.md)

A source entry describes a possibility. A result belongs to an authorized study. Its source, time, spatial support and missing observations must survive presentation. A saved citation can identify what someone saw even when they cannot reproduce the original service response.

## What a user can do

| In the planner | What to check |
| --- | --- |
| Fields → USGS Annual NLCD | Select one year, inspect the classified count and acquisition period, then choose a second year to compare. Load history fills missing years. Cancel keeps completed maps. A service response without reliable year metadata is a preview. |
| Climate → gridMET | Check the 2025 regional cell, credit, valid days and complete months. A missing daily estimate makes that month and the annual total unknown. An incomplete year can still support individual monthly comparisons. |
| Water → HydroBASINS | Use the basin even if the US supplement fails. Retry subwatersheds requests only WBD. Empty, outside and failed queries have distinct meanings. |
| Terrain and landscape | Inspect elevations as soon as terrain arrives. Imagery can finish later. Cover, soil, flood and geology components report independently. Retry retains completed work, including decoded geology tiles. Regional soil predictions cannot replace survey horizons. |
| Reopen a project | The 2025 weather summary shows the earlier total, coverage and retrieval date if present. Refresh to compare. Equal totals cannot prove identical monthly inputs. A legacy project without that citation cannot identify the previous weather release. |

The annual view keeps the inspected and pinned frames by identity as older years arrive. While the divider or opacity moves in 2D, a temporary canvas avoids encoding each preview as a PNG. Committing the value restores the image. The print sheet has its own static surface. The [layer guide](layer-legends.md) describes shared visual keys.

## Adding or retiring a delivery

1. Review the exact product, distribution service, geographic and temporal limits, terms, recipients, credit, resolution and transformation. Record the source in the [inventory](../explorations/data-sources/catalog/README.md). Research rows do not enable requests.
2. Register the product, stable ID, delivery, region, domain, version, attribution and allowed outputs in [the typed registry](../shared/sources/atlas.ts). Add the user-facing catalog text and lens entry in the [Atlas directory](../landscape/atlas.ts). Reserve retired IDs. Disable a delivery with its enabled flag. Preserve older credits for permitted files.
3. Bind the reviewed adapter in the browser and Worker registration lists. The lists hold executable functions separately so client metadata cannot choose upstream hosts. The selected ID wins in overlapping regions. No implicit fallback to a different recipient. Use the existing domain presenter where possible. The host router, project schema and map renderer need no new control flow for a regional variant.
4. Decode at the service boundary and validate the response again before presenting it. Keep numeric measurements and nullable validity separate from chart strings. Check period, datum, original axes, registration, scale, fill, coverage and truncation. Quarantine unsupported versions. A new report shape needs its own decoder and fixtures.
5. Test removal, disagreement between registries, overlap, empty and partial responses, late completion, throttle, export notices and reopening. Run the focused tests below and the [repository gates](../AGENTS.md). Exercise the app at desktop and phone sizes with synthetic providers.

The registry governs annual NLCD, gridMET, HydroBASINS and the WBD supplement. Other products retain their existing individual rules. The separate [remote routes](project-service.md) handle fixed catalog, regional tile, soil and cover requests. No research endpoint becomes a generic proxy.

## Operations and units

The Atlas controller owns a study scope. Identical in-flight crop, vector and climate GETs share work. A reader has a deadline that includes queueing. Cancelling the last reader cancels the request. The queue permits four concurrent requests, two per service, prioritizes visible work and limits a study to 80 starts and 32 MiB per minute, with 2 MiB per response. Explicit history has a separate two-minute window. The Worker checks access and the shared IP budget independently. A single gridMET read can retry one network or gateway failure with jitter within the same deadline. A 429 stops additional starts for that delivery until the cooldown expires. Missing results can be requested again. Never retry writes as if they were reads.

[Measurement functions](../shared/evidence/units.ts) distinguish absolute temperatures, differences, rates, depths, slopes, percentages and international and US survey feet. Mask fill before scaling. GridMET keeps millimetres in the domain. Existing local map geometry stays east and south in feet. [Sample columns](../landscape/property-fields.ts) require the same sample order, revision and declared quantity. Elevation differences require matching vertical references. Survey low and high ranges are distinct from modeled 5th and 95th percentiles. Unknown values remain gaps. Visual alignment, proposed grade and regional climate are unsuitable as survey control.

## Retention and recovery

| Delivery or representation | What survives |
| --- | --- |
| Live annual NLCD and HydroBASINS including WBD | Interactive study only. The print, export and offline filters remove the underlying layers and recompute derived Atlas outputs from the permitted inputs. These services do not enter the scene or AI input. |
| Live gridMET | Monthly summaries in local files with credit, period and cell. A bounded version 1 citation travels with the current editable project snapshot. The comparison uses the last successful save. Offline files omit the project citation. It includes the route, period, retrieval date, unit, complete month count and nullable total. No raw daily observations, coordinates or service URL in the citation. |
| Imagery | An eligible project grid can retain overview coverage and contributor dates and proportions. This describes the overview, even when a finer display JPEG was requested. Imagery cannot fill elevation gaps. |
| Local material and packaged examples | Keep their existing controls. Selected local drawings and attachments can travel with a private offline file. A packaged example is independent of a live service. Do not distribute a private file just because it can be saved locally. |
| Project data | The current snapshot and portable scene have separate byte counts, ordered chunks and project-specific digests. On corruption the service checks access and rereads once. Restore an authorized, matching backup or reimport as a separate project. Never rebuild a survey from the headset scene. |

The save form explains which summaries travel with the project. The citation records client-reported inputs. It cannot authorize a download or attest that a provider issued a particular value. Current-project metadata adds no historical revisions. No provider archive, new object bucket, telemetry, training use or changes to the Quest scene protocol. Review permitted uses anew before expanding distribution. Migration 0007 needs an authorized rollout with old writers drained. See the [service runbook](project-service.md).

## Local verification

Use Node 24 and the [isolated environment](../AGENTS.md). The benchmarks use synthetic inputs. Report the browser, rendering mode and sample count with timing results.

```sh
npm run build
node --test tests/{source-registry,remote-providers,provider-api,measurement,property-foundation,evidence-*,atlas-*,project-evidence,platform}.test.mjs
LANDFORM_OFFLINE_BROWSER=1 node --test tests/browser/{atlas-annual,terrain-progress,property-atlas}.test.mjs tests/offline-browser.test.mjs
node scripts/benchmark-annual.mjs
node scripts/benchmark-evidence.mjs
```
