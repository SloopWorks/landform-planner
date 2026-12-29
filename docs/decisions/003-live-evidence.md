# ADR-003 · Register each live delivery and check what can leave the study

**Accepted · December 28, 2026**

## Decision

Keep the [research inventory](../../explorations/data-sources/catalog/README.md) separate from the [live Atlas registry](../../shared/sources/atlas.ts). Register a specific product and delivery route together with its region, spatial support, version, credit and permitted outputs. The browser and Worker bind their own adapters to that definition. The Worker controls upstream destinations and checks access before using quotas, caches or providers.

The initial scope covered Annual NLCD, gridMET, HydroBASINS and its WBD supplement. A disabled, retired or mismatched registration must stop that delivery. Reserve retired IDs so an older handler cannot take over. Overlapping coverage never authorizes sending the study to a different recipient.

**Scope update · December 29, 2026.** [Phase 2](006-imagery-views.md) adds HLS (scenes, hls-native and hls) and OPERA (radar and opera) to the registry. These live results stay in the current study. Packaged examples retain their [separate permissions](../data-foundation.md#retention-and-recovery).

## Why

A public product can reach the planner through services with different recipients and reuse terms. A catalog entry cannot establish permission for a particular request or export. Letting the client supply upstream URLs would also bypass the Worker's choice of recipients. Keeping executable adapters separate costs an extra registration check on each side, but gives both sides an independent way to reject an unsupported delivery.

A single table of numbers and labels would lose distinctions needed for analysis. A land cover class belongs to a codebook and year. Rainfall has a period, unit and regional cell. The adapters use [domain contracts](../../shared/evidence/) and common measurement conversions. Mask missing values before scaling, retain valid zeros and check quantities and sample layout before combining columns. Elevation differences require matching vertical references. Existing map axes and foot conventions stay intact.

## Consequences and checks

Share identical in-flight Atlas reads within the active study. Bound work and cancel obsolete requests. Keep a completed basin usable when the supplement fails. Avoid a shared cache for precise crops and searches because even the lookup key can identify a property. Repeated requests can cost time and provider quota. The [hosted data guide](../project-service.md#hosted-live-data) lists the affected routes and cache exceptions.

Check origin and destination again when producing a copy. Exclude live NLCD, watershed, HLS and OPERA layers from downloads and print, and recompute derived Atlas outputs from the permitted inputs. A credited gridMET monthly summary can travel in a local file. A project can retain a [limited citation](../../shared/evidence/receipt.ts) of the result. It cannot reconstruct the daily series or prove what the provider returned.

Use the [source and recovery tests](../data-foundation.md#local-verification) to exercise removal, overlapping regions, missing observations, partial failure, cancellation and export. Recheck the delivery terms before enabling another destination.
