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

## Ownership and safety

- The account owns an immutable identity, Landform handle, display name, marker color and preferred units. Keep OAuth grants separate from property rights. Signing in never uploads the open study.
- The owner creates a private property, grants read or edit access to an existing handle, revokes access and deletes the property. Editors can update shared plans. Viewers can explore, point and inspect. A second save based on an older revision must preserve the local draft and report a conflict.
- Property scope includes the survey frame, outline, plan inputs, layer choices, notes and shared annotations. Session scope includes a cursor in model coordinates. Physical room transforms, precise device position, camera frames and credentials stay on the device. Joining a project does not align two physical rooms.
- Use name and color for an interoperable avatar. A future [Meta avatar integration](https://developers.meta.com/vr/documentation/unity/meta-avatars-config-project/) needs a supported runtime, permissions and a fallback for non-Meta participants. Revisit co-located shared spatial anchors separately. A current-session flag alignment is approximate and must be checked in the field.

## Release sequence

1. Define source review, coordinate contracts and fixtures. Exercise gaps, changes of site and disconnected use.
2. Deploy an additive D1 schema, invitation-based email, GitHub, Google and Apple sign-in and private projects. Keep anonymous exploration available. Use a single Worker and bounded storage, with no paid model dependency.
3. Pair a Quest by a short-lived code. Check that a web edit and a headset edit meet in the same place. Exercise rejection, conflicts, token expiry, headset unpair and removal during a session.
4. Profile on both Quest models and real mobile networks. Measure frame timing, scene parse and upload time, polling volume, D1 writes, cold start and storage before raising limits. Move large immutable payloads to object storage if needed. Consider WebSocket rooms only when polling latency or traffic warrants it. Keep authorization on every reconnect.
5. Before wider release add recovery history, export and account erasure flows, abuse monitoring with no location logs, quota alerts, signed headset distribution and field trials across known control points. Validate a second region and sparse coverage with the land steward before adding a new data source.
