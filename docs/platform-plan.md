# One property across a map, a tabletop and a field

## Boundaries

The browser is the authoring surface for surveys, detailed designs, layer selection and analysis. The Worker stores two representations atomically at each revision. A snapshot preserves editable inputs. A portable scene is a bounded rendering of that same study for headsets. Optional canopy instances, triangulated footprints and representative soil notes reuse browser evidence. A headset drapes the instances over its own terrain mesh. Old scenes remain readable and gain the new data on the next web save. Durable team annotations and short-lived participants live separately so pointing at a ridge does not force another DEM upload. A property link selects a project and still requires an authorized account.

| Responsibility | Shared implementation or contract | Platform-specific work |
| --- | --- | --- |
| Survey and planning | Existing terrain sampling, planning, AR layer extraction and scene builder for web saves and the native demo | Browser imports and analysis UI, native mesh generation |
| Spatial model | Versioned grid, local feet east and south, absolute elevation, nullable gaps, paths, pins, defaults, optional reference flags and JPEG | SVG, WebGL, WebXR or OpenXR. Convert feet to meters at the physical boundary |
| Collaboration | One HTTP API and ACL, immutable annotation IDs, named color markers, room revision | Cookie sign-in on web, explicitly approved short headset session, native polling outside the render loop |
| Interaction | The same point and polyline semantics and permissions | Pointer and touch, tracked controllers, locally calibrated placement |
| Evidence | Source identifiers, user edits and uncertainty separate from display geometry | Each device may simplify or hide layers within its budget |

Avoid reimplementing hydrology in C++ or putting WebViews in the stereo loop. Only move a measured, performance-critical algorithm into a portable C++/Wasm library if both platforms need local recomputation. Keep fixtures crossing the actual language boundary. Future schema versions need explicit readers and migrations. Preserve the original survey when reducing display resolution.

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

A file can belong to only one mark. Switching accounts or properties clears previews and pending file handles. Closing or hiding the panel stops playback. The mark editor checks permissions again after upload. A stale item requires fresh review. Shared files stay outside the survey snapshot, portable scene, offline exports, room presence, AI and capture workflows. The Quest rendering bridge sees only attachment types. External links still require explicit loading.

## Ownership and safety

- The account owns an immutable identity, Landform handle, display name, marker color and preferred units. Keep OAuth grants separate from property rights. Signing in never uploads the open study.
- The owner creates a private property, grants read or edit access to an existing handle, revokes access and deletes the property. Editors can update shared plans. Viewers can explore, point and inspect. A second save based on an older revision must preserve the local draft and report a conflict.
- Property scope includes the survey frame, outline, plan inputs, layer choices, notes and shared annotations. Session scope includes a cursor in model coordinates. Physical room transforms, precise device position, camera frames and credentials stay on the device. Joining a project does not align two physical rooms.
- Use name and color for an interoperable avatar. A future [Meta avatar integration](https://developers.meta.com/vr/documentation/unity/meta-avatars-config-project/) needs a supported runtime, permissions and a fallback for non-Meta participants. Revisit co-located shared spatial anchors separately. A current-session flag alignment is approximate and must be checked in the field.

## Before wider release

1. Verify the [guest demo and invited sign-in](project-service.md#run-and-deploy). Exercise gaps in terrain, changes of study and disconnected use. Before adding a data source, validate a second region and sparse coverage with the land steward.
2. [Test a shared session](project-service.md#verify-the-shared-session) and repeat on a [paired Quest](workspace.md#connect-a-quest). Check that web and headset edits line up. Exercise denial, conflicts, token expiry, unpairing and loss of access during a session.
3. [Profile Quest 3 and 3S](quest.md#build-and-verify) on real mobile networks. Measure frame timing, scene parsing and upload time, polling volume, D1 writes, cold starts and storage before raising limits. Use these measurements to decide whether large immutable scenes need object storage or polling latency and traffic justify WebSocket rooms. Keep authorization on every reconnect.
4. Add revision recovery, account data export and self-service erasure. [Account erasure currently requires an operator](project-service.md#what-is-saved). Add abuse monitoring without location logs and set quota alerts. Prepare signed headset distribution and run [field trials](quest.md#field-alignment) against independent control points.
