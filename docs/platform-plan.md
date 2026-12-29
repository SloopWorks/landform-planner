# One property across a map, a tabletop and a field

## Boundaries

The browser is the authoring surface for surveys, detailed designs, layer selection and analysis. The Worker stores two representations atomically at each revision. A snapshot preserves editable inputs. A portable scene is a bounded rendering of that same study for headsets. Optional canopy instances, triangulated footprints and representative soil notes reuse browser evidence. A headset drapes the instances over its own terrain mesh. Old scenes remain readable and gain the new data on the next web save. Durable team annotations and short-lived participants live separately so pointing at a ridge does not force another DEM upload. A property link selects a project and still requires an authorized account.

| Responsibility | Shared implementation or contract | Platform-specific work |
| --- | --- | --- |
| Survey and planning | Existing terrain sampling, planning, AR layer extraction and scene builder for web saves and the native demo | Browser imports and analysis UI, native mesh generation |
| Spatial model | Versioned grid, local feet east and south, absolute elevation, nullable gaps, paths, pins, defaults, optional reference flags and JPEG | SVG, WebGL, WebXR or OpenXR. Convert feet to meters at the physical boundary |
| Collaboration | One HTTP API and ACL, immutable annotation IDs, named color markers, room revision | Cookie sign-in on web, explicitly approved short headset session, a per-property WebSocket off the render loop with HTTP fallback |
| Interaction | The same point and polyline semantics and permissions | Pointer and touch, tracked controllers, locally calibrated placement |
| Evidence | Source identifiers, user edits and uncertainty separate from display geometry | Each device may simplify or hide layers within its budget |

Avoid reimplementing hydrology in C++ or putting WebViews in the stereo loop. Only move a measured, performance-critical algorithm into a portable C++/Wasm library if both platforms need local recomputation. Keep fixtures crossing the actual language boundary. Future schema versions need explicit readers and migrations. Preserve the original survey when reducing display resolution.

[ADR-003](decisions/003-live-evidence.md) explains how a live source reaches the study and which evidence can travel with a copy. [ADR-004](decisions/004-project-payload-integrity.md) explains how the Worker verifies the saved snapshot and scene across project revisions.

## Rendering and model review

The [property foundation](property-foundation.md) describes the study frame, per-sample columns, registration gates and cost limits. [Private Gaussian scenes](gaussian.md) use an independent bounded appearance format. A browser-only placement file binds an exact scene digest to a survey transform and fit hull. Camera stops and survey data never enter a project through this path.

[Site model](site-model.md) gives a visit and a study a common inspection workflow. A study has ground support, source labels and a map frame. Photo reconstruction estimates visible surfaces, including plants and structures. The two need different evidence rules even when drawn by the same renderer.

[Explore](gaussian.md#explore-a-generated-view) holds a bounded displacement relative to one Gaussian camera in the browser. It shares the view matrix with confirmed overlays. A repaint of the same scene can restore that displacement. Original-photo inspection, alignment and XR use saved cameras. No navigation offsets enter a file, request, survey transform or headset pose.

| Area reviewed | Decision and verification |
| --- | --- |
| Map, 3D terrain, water, soil and field design | Keep computations, grades and simulation state in the existing planning engines. Site model reads the same survey sampler, surface catalog and clipped AR groups. Test missing elevations, concave outlines, overlay colors and the return to Field AR. |
| Browser tabletop and WebXR | `study-table.ts` samples at most 448 × 448 locations. It bins boundary edges by row to bound repeat work. `study-layers.ts` paints color only. `capture-view.ts` renders the same positions, colors and camera stops on screen and in both eyes. Changing a layer preserves the viewpoint. Confirmed comparisons use a smaller terrain window and cap the combined display at 240,000 points. |
| Physical placement | Keep the existing hit-test and flag flow in Field AR. The quick viewer resets its room-relative miniature when tracking drops. End a field session before opening a capture. Test missing hardware, lost tracking, reset and session teardown. |
| Native OpenXR | Build area-weighted normals from valid terrain faces. Use bounds on 12 × 12 cell patches to reject ray misses, then intersect the same triangles the GPU draws. Parse centered imports off the render loop, clear pending requests on departure and keep field and team controls separate. Compare ray results and exercise production shaders in the host harness. |
| Reconstruction and guide | The local lab owns frame selection, camera matching, registration, held-out checks and optional Gaussian training. The planner owns handoff, bounded validation and presentation. The desktop guide can select existing lessons from an approved summary. It cannot provide geometry, elevations or field registration. |

The centered point view contains little-endian float32 triples in centered east, up, south metres followed by RGB8 triples. `landscape/capture-model.ts` and native `SiteModel.hpp` validate the centered shape. Only the browser reads the additional `landform-study-view-1` file defined in `shared/study-view.ts`. Its double precision center restores coordinates in the declared survey frame for an explicit local comparison. Neither file changes the project wire format. `landscape/site-model.ts` owns the tab's private state and cancels obsolete imports. `site-model-panel.ts` owns the controls and guidance.

Review changes in a loop. Start with the study and capture journeys on desktop and a narrow phone. Reproduce failures with synthetic fixtures, fix the responsible boundary and rerun the full journey. Exercise the [lab round trip](../explorations/site-reconstruction/README.md#verify), [Quest host checks](quest.md#build-and-verify), saved study reopening and project role tests before testing real devices. Keep physical tracking, comfort, frame timing and independent survey checks separate from browser and host results.

### Site model verification

During integration, Chromium retained the selected viewpoint across 20 bundled surfaces and 18 overlay choices. The synthetic mixed-media journey registered 16 views from an MP4 and five stills, returned a centered model and reopened a separate comparison on a synthetic elevation grid. Saving and reopening an offline study excluded the imported view. The native host parser also opened a synthetic lab export with 175,417 points and 16 cameras. The standalone GPU training check produced an offline Gaussian viewer.

These checks used synthetic visits and the published example. The AI consent journey used a simulated response. Physical headset tracking, document picker behavior, field placement and real-world accuracy remain unverified for this change.

### Water analysis and rendering

The browser keeps model results separate from presentation. `analysis.ts` checks the filled field graph against source elevation support, stops at gaps and indexes upstream cells in memory. `flow-network.ts` joins exact directed endpoints. `flow-trace.ts` uses that topology for projected picks, profile stations and contributing areas. Gaps, conflicts and cycles cannot create a downstream route. Width indicates relative area and the animation clock carries no velocity units.

The map and 3D atlas share the study or active design frame. `water-table.ts` intersects the study or field mesh triangles with those lines and reuses the atlas stroke shader in perspective. `flow-inspector.ts` owns the study controls and `flow-scenario.ts` reads a paused field result, including dry frames. The separate Field AR renderer uses the clipped and budgeted reach metadata from `ar-flow.ts`. Quest reads directed paths and labels from the existing scene format. Its display mesh and profile are for inspection. Catchment computations and storm simulation remain in the browser. A saved scene needs another browser save to include updated reach labels.

## Editing a property

The original project ID identifies a saved property. It owns a single survey, membership list, scene and map revision. Named project layers live inside this boundary. The server never groups properties by name, location or survey digest. Layer visibility and the selected destination belong to each user's current view.

```mermaid
flowchart LR
    Pick[Map or headset selection] --> Read[Inspect visible data]
    Pick --> Draft[Tool draft]
    Draft --> Review[Review geometry and notes]
    Review -->|Revise| Draft
    Review -->|Local| Tab[Local drawings]
    Tab -->|Opt in| File[Offline study]
    Tab -->|Opt in on creation| Property[Saved property]
    Review -->|Shared edit| Gate{Membership and versions}
    Gate -->|Conflict| Review
    Gate -->|Accepted| Marks[Layer catalog and marks]
    Property --> Marks
    Marks --> View[Visible map and headset marks]
    Base[Original elevation grid] --> Surface[Working terrain]
    Brush[Reviewed grade strokes] --> Surface
    Surface --> Analysis[Contours, plans, water and display]
    Analysis -->|Save revision| Property
    Property --> Quest[Portable scene]
    Surface -->|Undo and replay| Surface
```

The browser checks the study outline and terrain coverage before committing drawings. Paths are redraped for the current terrain. The Worker checks frame bounds, membership, role, version and layer ownership. Each item has its own version so two people can mark different places without replacing a DEM. The browser polls for mark changes separately from opting into live presence. The model is recomputed locally. [Grade proposals](grade.md) preserve the original grid and disable surveyed comparisons and physical alignment. Soil, measured water levels, image dates and Gaussian camera observations retain their original provenance.

A new tool should produce a preview and a typed edit through the same commands used by the UI. For a future assistant, validate a proposed edit against the open property, display the affected layer or terrain and request review. Keep the signed-in actor and the server's current permissions and versions. No autonomous editor or model execution endpoint is enabled.

### Field observations

Edit opens a user-controlled camera. A new flag can reuse the field survey transform and a fresh in-bounds fix with valid ground. A file on an existing path retains the path. Capture freezes only the requested location and direction at the shutter. Review can replace or remove those details. Only a sampled flag and optional bounded observation data accompany the file. Project authorization and uploads use the existing mark path. Camera observations never modify terrain.

An independent in-memory batch accepts selected JPEG originals and produces a local ZIP. The reconstruction lab checks the archive, extracts the photos and runs the existing controls, pose recovery and training export. The lab receives no app-supplied position or orientation. This keeps reconstruction optional, privately processed on a Mac and independent of the production Worker.

### Private mark files

A first-party file is identified by a UUID, its media kind, MIME type and byte count. This keeps data in the mark and room responses small. Previewing a picked file uses a browser object URL. No sharing or external request occurs when selecting a file. A shared write follows the [project service](project-service.md#private-media-setup-and-cleanup) path below.

```mermaid
flowchart LR
    Pick[Pick photo or video] --> Preview[Local preview]
    Preview -->|Explicit offline export| File[Private study with local originals]
    Preview -->|Explicit share| Stage[Stage file privately in R2]
    Stage --> Guard{Current account, role, revision and file scope?}
    Guard -->|Conflict| Preview
    Guard -->|Accepted| Link[Attach to mark in D1]
    Stage -->|Unattached for 24 hours| Queue[Deletion queue]
    Link -->|Member selects mark| Read[Authorized image or video range]
    Link -->|Detach or delete| Queue
    Queue --> Cleanup[Scheduled R2 cleanup]
```

A file can belong to only one mark. Switching accounts or properties clears previews and pending file handles. Closing or hiding the panel stops playback. The mark editor checks permissions again after upload. A stale item requires fresh review. Shared files stay outside the survey snapshot, portable scene, offline exports, room presence, AI and capture workflows. On Quest, Java keeps file references out of the graphics bridge. An explicit request in Details can load one authenticated photo on a background thread. Android renders a bounded preview in the panel. Study can open an uploaded photo or play a video alongside the terrain. Each selection and its playback stay local. External links still require explicit loading in Edit.

## Ownership and safety

- The account owns an immutable identity, Landform handle, display name, marker color and preferred units. Keep OAuth grants separate from property rights. Signing in never uploads the open study.
- The owner creates a private property, grants read or edit access to an existing handle, revokes access and deletes the property. Editors can update shared plans. Viewers can explore, point and inspect. A second save based on an older revision must preserve the local draft and report a conflict.
- Property scope includes the survey frame, outline, plan inputs, layer choices, notes and shared annotations. Session scope includes a cursor, optional preview and presenter view in model coordinates. See [Live tabletop](workspace.md#present-a-tabletop). Physical room transforms, precise device position, camera frames and credentials stay on the device. Joining a project does not align two physical rooms.
- Use name and color for an interoperable avatar. A future [Meta avatar integration](https://developers.meta.com/vr/documentation/unity/meta-avatars-config-project/) needs a supported runtime, permissions and a fallback for non-Meta participants. Revisit co-located shared spatial anchors separately. A current-session flag alignment is approximate and must be checked in the field.

## Before wider release

1. Verify the [guest demo and invited sign-in](project-service.md#run-and-deploy). Exercise gaps in terrain, changes of study and disconnected use. Before adding a data source, validate a second region and sparse coverage with the land steward.
2. [Test a shared session](project-service.md#verify-the-shared-session) and repeat on a [paired Quest](workspace.md#connect-a-quest). Check that web and headset edits line up. Exercise denial, conflicts, token expiry, unpairing and loss of access during a session.
3. [Profile Quest 3 and 3S](quest.md#build-and-verify) on real mobile networks. Measure frame timing, scene parsing and upload time, polling volume, D1 writes, cold starts and storage before raising limits. Use these measurements to decide whether large immutable scenes need object storage and to tune WebSocket traffic and polling fallback. Keep authorization on every reconnect.
4. Add recovery history, export and account erasure flows, abuse monitoring with no location logs and quota alerts. Prepare signed headset distribution and run [field trials](quest.md#field-alignment) against independent control points.
