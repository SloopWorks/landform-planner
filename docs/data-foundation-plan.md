# Evidence from request to reopening

[Brief](work.md) · [Existing boundaries](platform-plan.md) · [Reviewed architecture](../explorations/data-sources/architecture/README.md) · [Design](../explorations/data-sources/architecture/design.md) · [Failure cases and tests](../explorations/data-sources/architecture/evidence.md)

## Accepted interaction design

Use the existing Property atlas panel next to the desktop map or below the map in portrait. Keep the probe, camera and keyboard focus stable. Before the first live annual layer, offer Year and Load year. Show progress in text, allow cancellation and keep the last completed frame during a failure. Load history is explicit. Keep the selected and pinned frames by identity, only compare verified compatible years and explain unverified dates. Show attribution, retrieval and observation dates, resolution, coverage and restrictions at the source. Unknown values remain unknown. Climate is regional. A failed watershed supplement leaves the basin available with a focused retry. Announce changes inline. Use existing controls, visible focus, 48 px new touch targets, brief status copy and no automatic motion. Make terrain usable while imagery loads. Retain local-only offline and demo behavior.

## Delivery and tests

1. Reproduce interruption, throttle and timing failures with simulated providers. Test unrelated and selected mark removal in the workspace against the documented selection behavior.
2. Exercise dimensions, zeros, masks, references, typed series, source registration and disabled routes in Node before wiring into existing domain code.
3. Exercise the existing Worker paths with controlled upstream clocks and bodies. Preserve current access checks, explicit deadlines and bounded responses. Add browser tests of first load, history, stale results, interruptions and permitted exports.
4. Keep the current snapshot and scene. Verify payload integrity, missing chunks, stale updates and authorization in isolated D1. Keep historical inputs outside the database. A rollback must preserve readers that enforce required manifests.
5. Verify independent terrain and cover completion, labels, offline reopen, project and provider flows. Use published and synthetic studies on desktop and phone. Run the [repository checks](../AGENTS.md), project and collaboration suites and independent correctness, privacy and simplicity reviews. Include API verification for shared changes.

No new subscription, raw archive, credential, production migration, telemetry, device installation or deployment. Storage remains bounded to the current authorized property. Changes to retention or disclosure need operator review. This project has no Product Atlas IDs.
