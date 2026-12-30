# Work list

For new briefs include the decision, evidence and missing data, affected surfaces, acceptance tests, cost of any external service, and operator approvals. Use synthetic data. Keep actual locations and property records private. Link the [platform plan](platform-plan.md) and the applicable [decisions](decisions/).

## Now

### Choose imagery for a property · Phase 2

A grower should be able to find the finest eligible detail, choose a clear recent view or a particular day or season, and tell which observations support a measurement. A complete coarse image can hide better local coverage, and the first four satellite scenes can miss a clear acquisition. Explain the winner, alternatives, gaps and search limits for the requested area.

Extend [WI-637](geographic-comparison.md) in Map, 3D, Layers, Info and Property atlas across `landscape/`, `shared/` and `worker/`. No Product Atlas IDs are assigned. Follow the [platform plan](platform-plan.md), [delivery rules](decisions/003-live-evidence.md), [project integrity](decisions/004-project-payload-integrity.md) and [comparison decision](decisions/005-geographic-comparison.md).

**Acceptance**

1. Record dated publisher evidence, allowed uses and gaps for all 56 US jurisdictions. Verify NC display and analysis, a second regional delivery if eligible, international and sparse coverage. Identify actual deliveries separately from fixtures.
2. Zoom from overview to adjacent finer tiles. A failed tile preserves valid neighbors and labeled fallback. Changing priorities can favor a newer, coarser image. Survey, drainage, marks and saved overview stay fixed.
3. Find a clear fifth or later scene within stated limits. Compare dated views over a selected area, probe source, date and quality, and preserve single-day gaps. Withhold measurement for misalignment, unsupported bands, incompatible seasons or inadequate distinct common samples.
4. Stop disclosure on access loss. Exercise outages, cancellation, account changes, source removal, offline reopen and export. New saved imagery requires explicit selection and destination rights.
5. Reproduce failures first. Compare identical inputs for detail, coverage, registration, responsiveness and resource costs. Independently replay selection, inspect desktop and phone, and verify the final revision against the full profile and [test plan](imagery-phase-2/plan.md).

**Gates and cost** · Review the [design](imagery-phase-2/design.md) before building. Require independent correctness, privacy, land, API and subsequent simplification reviews. Use the published example and synthetic fixtures. No blocking questions for local work. Leave unclear permissions disabled. No new charges, retention, private property use, device installation, merge or rollout. Submit for human review.

### Compare geographic evidence

[WI-637](geography-plan.md) builds on the geographic foundation. A grower should be able to see why fine tiles cover the study, inspect clear imagery for a single day and decide whether changed cover warrants a visit. Verify displacement, incompatible references, source outages, holes, saved copies and held-out predictions. See [the design](geography-design.md), [decision](decisions/005-geographic-comparison.md) and [measurements](geography-benchmark.md). No incremental paid service, new archive or production rollout.

### Reliable geographic evidence

Implement the [data foundation plan](data-foundation-plan.md) with annual land cover, gridMET and HydroBASINS. A grower must be able to inspect a path crossing while optional layers load, identify the support and origin of every pilot result, retry a missing source and distinguish saved evidence from a fresh request. Preserve the [platform boundaries](platform-plan.md) and [immersive panel decision](decisions/002-immersive-panel-layouts.md). Acceptance covers the [test matrix](../explorations/data-sources/architecture/evidence.md#acceptance-matrix), including cancellation, storage and regional gaps. No new paid service or retention policy.

### Invited browser feedback

Use the shared SWIP panel from Info and Profile. Preserve the map and return focus on close. Let guests review locally. Invitees can choose a bug or change, review a formatted note and optional PNG, and retry a lost reply without duplicating a report. Deliver only safe categories to automation. Provide general updates for the installed build and keep private evidence separate. See [the flow](feedback.md) and [checks](prompts/wi-policy.md).

The operator approved invited production submissions, a dedicated private store, seven-day access with daily removal and up to 90 days for private references. The approved automation scope is one runner for reproducible browser changes with verification, guarded landing and deployment. Use bounded synthetic checks. No provider spend increase is approved. At 50 accepted submissions a day the image budget is 100 MiB per day. Check cleanup and available capacity before expanding the pilot.

### Review a property together on Quest and desktop

An invited team should be able to point out a feature, show the same part of the terrain and attach evidence while everyone stays in the study. Today's [session](workspace.md#plan-together) polls every few seconds and the [Quest view](quest.md#work-together) stays independent. Extend the [shared project](platform-plan.md#ownership-and-safety) across `landscape/`, `quest/`, `shared/` and `worker/`. This project has no Product Atlas IDs.

**Acceptance**

1. Join a saved property from a browser and Quest. Distinguish two devices on one account and two collaborators on separate accounts. Opening the browser study alone shares no pointer.
2. Present, follow, take turns and return to independent exploration. Both devices can follow the same terrain focus, heading, zoom and relief. Matching project layers is optional. Keep local visibility choices recoverable. [Panel layout](decisions/002-immersive-panel-layouts.md), physical placement, field alignment and tracking stay private.
3. See pointers and explicitly shared sketch previews move during a gesture. Cancel clears the preview. Completing a reviewed edit leaves one persistent mark. Measure update delay and smoothness in both directions against polling.
4. Inspect, hide and restore a named project layer across desktop, phone, AR and VR tabletops. Keep visible geometry, hit targets, legends and help consistent. Read a mark's note and discover its resources in context. Add and open a photo or video on the web. Show several pointers together and demonstrate actual use of drawing tools. Read a formatted note and inspect a selected uploaded photo directly on both native Quest and desktop tabletops. Identify linked resources and web playback on Quest. Keep original files out of the room and graphics bridge.
5. Exercise viewer, editor, owner, nonmember, stale revision, revocation and reconnect cases. Clear stale presence and inaccessible content. A live connection failure preserves authorized polling and local drafts. The offline demo still works.
6. Verify the hosted setup with the published Transou example, fictional participants and synthetic media. Deliver a product video showing two views, a presenter handoff, editing, layers and resource review. Identify simulated views and record actual headset checks separately.

**Gates and cost** · Obtain design acceptance and a test plan before implementation. Run the project, collaboration, browser, AR, native and full verification lanes, inspect desktop and phone, then complete privacy, adversarial and simplification reviews. Check current Cloudflare allowances and measured usage against a $0 incremental target. Account headroom and device availability remain unverified. Use the authorized SloopWorks setup within scope. Separate approval applies to new spending, changes to account or retention policy, device installation and public release. No shared physical anchors, voice chat or private capture streaming.

## Next
