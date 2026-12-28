# Quest tabletop exploration

The [native Quest implementation](../docs/quest.md) now complements the web prototype. The [platform plan](../docs/platform-plan.md) identifies shared scene, permission and annotation contracts. The following comparison is a research plan. Headset performance and physical accuracy still need measurement.

## What to try today

Open [Field AR](https://landform-planner-explorer.patjackson52.workers.dev/#ar) on a compatible device. Choose the surface tint before entering **Spatial AR → Low tabletop**. After placement, use **Layers** to switch vector layers. To zoom in, hold two pinches and spread your hands or use **Turn & zoom**. Look down at the model and up for controls. For a physical desk, choose **Place on surface** and select when the placement ring stabilizes. Check the shape of a valley from above and then at eye level. At the initial zoom, the longest side spans 1.2 m and vertical and horizontal scales match. See [placement and tracking limits](../docs/field-ar-xr.md).

## Which improvements need a native app?

One WebXR experiment could test adaptive terrain detail as you zoom. The bundled study spans 2,010 feet on its longest side. The tabletop renderer samples up to 252 intervals along that axis, approximately eight feet per interval. Its source elevation grid has a 3.125 foot spacing. A closer view could use more of those samples on either platform. A larger image or finer mesh cannot recover unmeasured elevations.

Profile the existing implementation on a physical Quest first. Browser sessions can [change the requested frame rate](https://developers.meta.com/vr/documentation/web/webxr-frames/) and [use persistent anchors](https://developers.meta.com/vr/documentation/web/webxr-mixed-reality/). The current planner uses session anchors where supported. Saving a placement for later would require an explicit user choice and a way to clear it.

A native prototype would be most useful for testing [real-world depth occlusion](https://developers.meta.com/vr/documentation/unity/unity-customize-passthrough-passthrough-occlusions/), [camera-based target recognition](https://developers.meta.com/vr/documentation/android-apps/spatial-sdk/spatial-sdk-pca-overview/) and [shared spatial anchors](https://developers.meta.com/vr/documentation/unity/unity-spatial-anchors-overview/). Keep the same terrain, coordinate transforms, layer identities and data provenance across the clients.

## Comparison plan

1. Run the same study with keylines alone, with contours and water, and with the densest layer selection on the same headset. Record render resolution, frame time, dropped frames and temperature after sustained use. A target of 90 frames per second provides about 11.1 ms per frame. See [Meta’s profiling workflow](https://developers.meta.com/vr/documentation/web/webxr-perf-workflow/).
2. Compare detail at a fixed viewing distance. Look for shimmering, unreadable labels, omitted features and alignments that disappear behind the simplified mesh.
3. Place and restore the model repeatedly. Measure how far it shifts relative to a fixed physical reference. Check the overlay against independent known locations in the study separately. A stable model can still contain mapping errors.
4. Compare time and errors when selecting a drainage crossing and following a proposed pass. Evaluate whether a second client would make these tasks easier.

These are proposed experiments. No physical headset benchmark or survey accuracy claim is implied.
