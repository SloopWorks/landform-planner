# Field AR

For field photographs and clips, use [Edit → Capture](workspace.md#capture-a-field-observation) on the map. That separate camera has its own controls for permissions, review and sharing. Field AR, headset passthrough, live sessions and guide lessons never supply imagery to a mark or model batch.

Open [Field AR](https://landform-planner-explorer.patjackson52.workers.dev/#ar) or select **AR** beside **Map** and **3D** in an open study. The initial terrain rehearsal uses the study’s elevation, lines and eligible original imagery. Temporary previews and date comparisons remain on the browser map. Camera and location are separate actions. The feature is for inspection and discussion. Confirm layout with appropriate field measurements before staking or earthwork.

## Design decisions

Two designs were considered. A map with a camera tile kept the familiar workspace but left little space for sighting a flag. The chosen design gives the field the full screen and moves less frequent tools to a sheet within thumb reach. A north-up locator links the current viewpoint to the study. Only the selected line carries strong emphasis.

```text
Map with camera tile               Full field view
┌──────────────────────┐           ┌──────────────────────┐
│ Map    │ camera      │           │ ×  Property   Preview│
│ A────B │             │           │     bearing scale    │
│        └─────────────┤           │                      │
│       keyline        │           │   K01   ╲  +         │
│                      │           │          ╲_____      │
├──────────────────────┤           │ map             ╲    │
│ alignment controls   │           │   line and distance  │
│ layer controls       │           │ Camera · Flags · View│
│ guide                │           │ Layers · Guide       │
└──────────────────────┘           └──────────────────────┘
```

The sight and bearing scale are centered. Place names and instructions are left aligned. The system sans family matches Landform controls and uses tabular figures for bearings. The palette uses field ink `#102f31`, cloud `#f7faf6`, selected line `#ffd15a`, water `#54d9ff`, guides `#f6fcfb` and clay `#ff9374`. Stroke halos keep paths legible across bright grass and shadow. Labels are limited near the sight. Inspect a single ground tint alongside any combination of vector lines. Gaps, regional data and unlocated records stay separate from measured ground.

## Guide and details

The first preview offers a tour alongside the locator. Dismiss it, start exploring, or select **Guide** to open the lessons at any time. The guide uses your current study, focused line and available groups. The browser stores only a local dismissal flag for the introduction. If storage is unavailable it can appear again. Lessons never start camera or location access. Choose **About Field AR** for data credits and privacy.

On an open property, choose **Layers → Shared marks** for the team's visible pins and strokes on covered terrain. Use [Edit](workspace.md#edit-and-inspect) on the map to select project layers and read notes. Select a shared stroke in the line list to inspect it. These notes belong to the project. Keep the physical references in **Flags** separate and independently checked.

Choose **Guide → Review a site model** to end field viewing and open [Site model](site-model.md). There you can inspect terrain, compare study layers and review a private capture. With a Gaussian scene, choose [Cameras → Explore](gaussian.md#explore-a-generated-view) for local movement on screen. A referenced study also supports [landmark matching](landmarks.md), a local orthophoto and a patio preview. Choose **Study → Field AR** to start again in preview with the selected group and compatible surface tint. The field preview uses its own basemap. Camera stops, private imagery, reconstruction points and estimated matches stay out of field alignment. A shared proposal outline appears as a project path.

Tap the distance under the line selector for **Line details**. Length follows the displayed segment in plan view. The elevation range and relief come from its sampled ground elevations. **Show line** restores a hidden line and **Recenter preview** points the preview back at the selected route. Neither control moves a physical flag. In Layers, search by title or source note and choose **Visible** to restrict the list to enabled groups. Presets still affect all groups.

Simulated, coarse and [proposed terrain](grade.md) are limited to previews and tabletop. Camera alignment, flag printouts and full-scale placement require a qualifying fine survey. Imported elevations are unverified.

## In the field

1. Open your property and confirm its boundary and elevation source. The direct link opens the example property. Choose **AR** on an open study to use that study. A simulation does not establish the position of a real property.
2. Select a line in the lower bar. Drag to look around, use the arrow keys, or recenter. The readout below the selector is the shortest horizontal distance to the line. A label in the scene measures the distance to that particular point. Preview starts above the terrain to show the passes around the selected line.
3. Choose **Layers**. **Plan** restores keylines, guides, the boundary and the active trace. **Water** highlights modeled drainage, mapped water and checks with terrain wetness when available. **All lines** enables every available vector group. **Clear** hides those groups and the surface tint. The preview background and locator provide orientation independently. Switch on one ground surface, check its source and legend, then adjust opacity. AR changes leave the planner's own layer switches intact.
4. In **Flags**, replace the proposed points with known locations. Select A or B, then tap the north-up map or enter coordinates and choose **Set A** or **Set B**. Check separation and grid bearing. Choose two visible ground points at least 3 m apart. Use **Preview from A** to check the sight line and **Print flags** to download a two-page HTML sheet if useful. Verify a clear path to B on the ground.
5. In **View**, set lens height and adjust field of view to match the rear camera. Use **Camera** or **Align camera at A**. Stand over A and center the base of B in the sight, then choose **Sight B**. Keep the lens over A. Turn in place to inspect the lines. With no orientation sensor, hold still and drag to adjust a single view. If you move to another position, update A and sight again. The phone does not recognize printed targets automatically.
6. On a georeferenced study, **Use GPS** is an alternative for approximate walking reconnaissance with an absolute heading. The camera hides the overlay without a usable heading, current fix and mapped terrain. Fixes older than 15 seconds or reporting uncertainty above 25 m do not qualify. Smaller reported uncertainty still permits substantial error.
7. On devices offering immersive AR, choose **Spatial AR** or **View → Spatial AR**. **Low tabletop** places the miniature 90 cm below your eyes. Choose **Place on surface** to use a detected desk or **Align to flags** for full scale. Use the physical locations defined in Flags, in order. Squeeze or choose **Reset** to start placement again. Change line layers in the session controls. Tabletop also offers solid backgrounds on compatible devices.

In [Spatial AR](field-ar-xr.md), turn and spread two pinches or two fingers to rotate and zoom the tabletop. Push both hands away or pull them closer to adjust distance. On a phone, slide two fingers up to push or down to pull. Select a gold-highlighted line or pin to open its details. Leave the card open while you move the model or select another feature. Look up for controls. Drag **Move** or **Size** to adjust the panel, then release to save. **Reset layout** restores the controls while keeping placement. The browser stores panel dimensions, offsets and the legend pin choice locally, separately from your study.

In **Layers**, scroll the [surface legend](layer-legends.md) for ranges and units. Line and point samples appear beside each group's switch. In a spatial session, open **Legend** once the model is placed. **Pin legend** keeps an adjustable copy visible while exploring.

## Follow runoff

1. Choose **Layers → Water → Inspect runoff**. The preview highlights a long reach with a substantial upstream area. Use the arrows for other drainage segments or choose one from the line selector. Try a lower upstream threshold in **Landscape → Water** if the study has no visible reaches.
2. White crests travel in the modeled direction. Wider blue strokes indicate larger maximum contributing areas. Gold borders show focus. Pale blue and **edge** identify incomplete catchments. **Pause flow** freezes the crests. The speed button cycles through 1×, 2× and 0.5×. The system reduced-motion preference starts the animation paused. Motion is illustrative. Water velocity, depth and discharge remain unknown.
3. Tap the distance beneath the selector to inspect the ground profile. Read it left to right, from the upstream end of the displayed segment. A signed difference between the end elevations appears as **Net ground fall** or **Net ground rise**. A routed path can cross a depression even where the bare ground rises. **Max upstream on reach** applies to the source reach, which can include several visible fragments. It is not a measurement at the viewer’s position. **Continue downstream** appears where one displayed path starts exactly at the selected endpoint. Missing terrain, clipping and display limits can end a segment before a physical outlet.
4. Select **Eye level** for a fixed preview beside that segment. **Next stop** samples another downstream position. Short segments have one stop. **Overview** or the recenter control returns to the elevated view. Drag to look around. These inspection points leave the physical flags unchanged and never activate a sensor. In Camera, the phone viewpoint stays tied to its alignment. The live tint is capped at 45% opacity to preserve camera visibility.
5. Compare the route with mapped channels, drainage crossings and wetness. Verify uncertain crossings on site after rain. If field evidence disagrees, check the ground model, actual structures and culverts before making a design decision.

The **Follow runoff** lesson is always available from **Guide**. The [spatial controls](field-ar-xr.md) share the playback state across the phone and headset.

## What the display represents

The preview, camera and spatial views share the planner's horizontal grid and absolute terrain elevations. The handheld view uses a perspective projection of the bare-earth elevation model with a depth test and the selected line emphasized. The locator points to grid north. The camera lens angle is an estimate. Changes in lens, crop, electronic stabilization, magnetic interference and sensor drift can affect alignment. The mesh simplifies the elevation grid for display. Trees, structures and people in real video cannot hide a virtual line reliably. Use a third known point to check placement and re-align if the view disagrees.

The study map is spatial context for the phone. A compatible immersive session can also use tracked surfaces and session anchors. A phone compass or a single GPS fix alone cannot provide that kind of tracking. Avoid hazards, stay aware of your surroundings and use independent survey and utility checks for physical work.

## Privacy and further reading

Camera and motion start from a gesture. Location requires its own action. Landform does not upload or save camera frames, phone fixes, flag edits, or XR geometry. Ending the view clears the placement. Downloaded flags contain the study name, grid offsets and available coordinates. Normal online study data requests may include the study area. A local elevation file can open AR without triggering those lookups. Choose Landscape separately to request online evidence.

- [Phone setup, permission behavior and printable markers](field-ar-phone.md)
- [Layer availability, evidence and geometry limits](field-ar-layers.md)
- [Android and Quest spatial placement and field trials](field-ar-xr.md)

For browser verification run `LANDFORM_OFFLINE_BROWSER=1 node --test tests/ar-*.test.mjs` and `node --test tests/browser/field-ar.test.mjs` after the build. Set `LANDFORM_URL` to exercise a hosted copy. The automated suite uses simulated device inputs and does not measure placement error on real hardware.

## Inspect shared marks

Open a saved property. Use **Edit → Project layers** on the map to choose which marks are visible, then open AR and enable **Shared marks** under Layers. On the immersive tabletop, select a visible mark to read its layer, author, note excerpt and attachment counts. Return to **Edit** on the web to open the original files. Physical alignment and AR panels stay local. For shared view control, use the [Study tabletop](workspace.md#present-a-tabletop) or the native Quest app.
