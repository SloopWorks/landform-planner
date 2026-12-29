# Live tabletop implementation plan

Use the [six acceptance criteria](work.md#review-a-property-together-on-quest-and-desktop), [accepted design](live-tabletop-design-review.md), [interaction states](live-tabletop-design.md) and [local panel decision](decisions/002-immersive-panel-layouts.md). Start on `feature/live-tabletop` preserving the working tree. Use Node 24, Chromium, JDK 17 and the [Quest prerequisites](quest.md#build-and-verify). Before each verification lane run

```sh
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA
```

## Shared contract

Upgrade `GET /api/v1/projects/{id}/live?revision=1` with the actual saved revision. Require a same-origin browser Origin and session cookie or a paired native bearer. Never send credentials in a URL. Keep HTTP room reads, versioned saves, marks and file handling authoritative. The following lines illustrate independent client frames.

```jsonl
{"type":"present"}
{"type":"motion","point":[110,85,72],"view":{"x":110,"y":85,"yaw":45,"zoom":1.5,"relief":2,"hidden":[""]}}
{"type":"motion","sketch":[[110,85,72],[113,85,72]]}
{"type":"motion","point":null,"sketch":null}
{"type":"stop"}
{"type":"ping"}
{"type":"refresh"}
```

Use existing survey feet east, south and absolute elevation for points. Focus uses the same horizontal axes. Clockwise yaw in degrees spans −180 to 180, zoom relative to fit 0.25 to 8 and relief 0.5 to 5. Hidden IDs are unique project layer UUIDs or the empty string for General. Omission preserves the previous field. Null clears the pointer or preview. Cap previews at 32 covered samples with explicit sharing enabled. Reject unknown keys, oversized or nonfinite data and out-of-frame coordinates. Coalesce changes to at most 20 motion messages per second per connection. Server frames use temporary connection IDs and authenticated profile metadata. IDs below are illustrative.

```jsonl
{"type":"roster","self":"b","presenter":"a","epoch":"round1","peers":[{"id":"a","user":"p","name":"Sam","color":"#446688","device":"web"},{"id":"b","user":"p","name":"Sam","color":"#446688","device":"quest"}]}
{"type":"motion","id":"a","point":[110,85,72]}
{"type":"refresh"}
```

The server answers ping with pong. Each presentation has a fresh epoch. The epoch and presenter are null when idle. Only one presenter can supply a view. First accepted claim wins. Stop or departure releases it. A new participant needs the current view even when the presenter is still. Following stays local. Refresh triggers a bounded HTTP reread. Disconnect, expiry, stale revision or loss of authority clears transient state and ends following. Never restore a previous socket's data into a new visit.

## Build and verification

1. **Transport and policy · criteria 1–3, 5.** Begin with failing shared fixture and Miniflare tests in `tests/platform-live.test.mjs` covering both credential types, wrong origin, absent membership, simultaneous devices, presenter race, viewer sketch rejection, quota, expiry, revocation, role change and stale revision. Implement runtime validation in `shared/live.ts`, Worker export in `worker/index.mjs`, routing through `worker/platform/api.ts` and existing project authorization, and a hibernatable SQLite-backed Durable Object per property. Add a forward-only class migration and binding in both Wrangler configurations. Revalidate session and membership on a short lease, invalidate access changes immediately and keep motion out of D1 and logs. Gate with `npm run typecheck && npm run test:projects && npm run check:cloudflare`. Roll back by disabling the upgrade and preserving storage.
2. **Browser and AR · criteria 1–5.** First extend `tests/browser/{workspace,site-model,edit-layers,mark-files,field-ar}.test.mjs` for passive open, explicit join, same user twice, interrupted sketch, follow, breakaway, layer restoration and revoked media. Connect Projects through `landscape/workspace{,-client,-ui}.ts`, `project-bridge.ts` and `app.js`. Keep motion separate from saved overlays. Bind Study controls and interpolated orbit in `site-model*.ts` and `capture-view.ts`. Update the existing editor, AR selection, legends, guide and styles. Keep mark details in authorized UI state, outside exported scenes. Test keyboard, touch, reduced motion, loss of tracking, pause and polling fallback. Gate with `npm run build && LANDFORM_OFFLINE_BROWSER=1 node --test tests/ar-*.test.mjs tests/offline*.test.mjs && npm run test:browser`. Inspect desktop and 360 px screenshots. Roll back by using the existing room link alone.
3. **Native · criteria 1–5.** First extend `LandformRoomTest.java`, `SpatialTests.cpp` and `InspectionTests.cpp`. Connect Team through `LandformApi.java`, `LandformRoom.java` and `LandformSync.java` off the render thread. Fence callbacks by visit. In `World.hpp`, `Spatial.hpp`, `ProjectLayers.hpp` and `FieldGuide.hpp` wire pointer, opt-in preview, view conversion, hide/restore, Details and help. Preserve anchors, panel input, headset pose and field alignment locally. Expose only attachment types. Gate from `quest/` with

   ```sh
   ./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
   cmake -S app/src/main/cpp -B app/build/host -G Ninja -DCMAKE_BUILD_TYPE=Release
   cmake --build app/build/host && ctest --test-dir app/build/host -V
   node app/src/test/shaders.mjs && node app/src/test/gaussian-stereo.mjs
   ```

   Roll back to the HTTP room client and local table controls.
4. **Integration and delivery · criteria 1–6.** Begin with a failure in `tests/integration/collaboration.mjs` or a paired isolated journey proving bidirectional handoff, pointer delay against polling, one durable mark, layer visibility, resources and removal. Use the published Transou study with fictional identities and synthetic media. Update workspace, service, AR and Quest guides. Gate from the repository root with

   ```sh
   npm ci && npm run typecheck && npm test && npm run check:cloudflare && npm run test:browser && git diff --check
   npm run test:projects && npm run test:collaboration
   ```

   Measure inbound rate, active duration and account headroom. Rehearse reconnect and fallback. Keep the original HTTP route available for older clients. Record a private product video from verified flows. Label simulations and host renders. Report physical wearer coverage separately.

## Inline evidence and simultaneous pointers · criteria 1, 3–6

Use the [approved extension](live-tabletop-design.md#inspect-evidence-together). The attachment-type restriction in stage 3 still applies to the graphics bridge. Keep media lookup in the authenticated HTTP client, separate from live motion. No new sharing permission, provider or persistent copy is needed.

1. **Browser.** Start with a failing Study journey for a visible mark with a formatted note, uploaded photo, video and external link. Prove that selecting a mark opens no file request. Open the photo, switch to the clip, start and stop playback, then return to the mark without losing the view. Reuse the note renderer in `landscape/edit-view.ts` and selected-file handling in `mark-attachments.ts` from Study. Check keyboard focus, narrow and wide layouts, escaped text and an editor's route back to Edit. Assert zero external requests, no autoplay and cleanup of object URLs. Run

   ```sh
   npm run build && node --test tests/platform-live.test.mjs tests/live-study.test.mjs tests/browser/live-*.test.mjs
   LANDFORM_OFFLINE_BROWSER=1 node --test tests/mark-media.test.mjs tests/browser/mark-files.test.mjs tests/offline*.test.mjs
   ```

2. **Quest.** First test a selection switch during download, a late reply after pause and a revoked file. In Java bind requests to the current visit, property, visible mark version and chosen attachment. Use the existing authenticated file route. Bound transferred bytes and decoded dimensions before allocation. Fetch and downsample off the frame loop. Draw the current in-memory preview only within `XrHud.java`. Keep original bytes, paths, URLs and file identifiers out of native scene data and commands. Clear stale panel pixels as well as pending reads. Test long notes, portrait and landscape photos, malformed or oversized data and offline access. Run the stage 3 gates with SDK 36. Check either trigger, tracked hands, two-hand manipulation outside Details, interruption and recenter in passthrough and VR on hardware separately.

3. **Joint session.** Run `npm run test:projects && npm run test:collaboration` and repeat stage 4. Show two independently moving remote pointers on a third view. Include same-profile devices, crossing labels, active drawing tools, preview cancellation, switching marks, hiding the selected layer, stale edits, access removal and reconnect. Check that the other clients never open the reader's media. Record the published study with fictional participants, generated resources and visible tool changes. Show both tabletop inspectors. Label host renders separately from headset footage. Roll back inline actions to resource counts and the existing web Edit route if needed.

## Review and release

No SWIP, DebugDrawer, Atlas, golden or D1 schema change is planned. The Durable Object namespace is additive. Freeze the candidate and test evidence. Run independent `adversarial_reviewer` and `privacy_security_reviewer`, correct and recheck, then run `simplification_reviewer`. Record verdicts and limitations for that revision using the repository review skill. Keep identifiers, production logs, codes and media out of version control. Verify only the authorized SloopWorks setup within the zero incremental cost target. Preserve operator gates for spend, changes to auth or retention, production release, installation and publishing. If a quota or connection fails, keep authorized HTTP editing available and indicate periodic updates.
