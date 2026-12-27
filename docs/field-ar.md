# Field AR

For field photographs and clips, use [Edit → Capture](workspace.md#capture-a-field-observation) on the map. That separate camera has its own controls for permissions, review and sharing. Field AR, headset passthrough, live sessions and guide lessons never supply imagery to a mark or model batch.

Open [Field AR](https://landform-planner-explorer.patjackson52.workers.dev/#ar) or select **AR** beside **Map** and **3D** in an open study. The initial view is a terrain rehearsal, built from the same elevation, imagery and lines as the planner. Camera and location are separate actions. The feature is for inspection and discussion. Confirm layout with appropriate field measurements before staking or earthwork.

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

For project layers, shared marks, notes and files, use [Edit on the map](workspace.md#edit-and-inspect). A [grade proposal](grade.md) supports tabletop preview and disables field alignment.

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

## What the display represents

The preview, camera and spatial views share the planner's horizontal grid and absolute terrain elevations. The handheld view uses a perspective projection of the bare-earth elevation model with a depth test and the selected line emphasized. The locator points to grid north. The camera lens angle is an estimate. Changes in lens, crop, electronic stabilization, magnetic interference and sensor drift can affect alignment. The mesh simplifies the elevation grid for display. Trees, structures and people in real video cannot hide a virtual line reliably. Use a third known point to check placement and re-align if the view disagrees.

The study map is spatial context for the phone. A compatible immersive session can also use tracked surfaces and session anchors. A phone compass or a single GPS fix alone cannot provide that kind of tracking. Avoid hazards, stay aware of your surroundings and use independent survey and utility checks for physical work.

## Privacy and further reading

Camera and motion start from a gesture. Location requires its own action. Landform does not upload or save camera frames, phone fixes, flag edits, or XR geometry. Ending the view clears the placement. Downloaded flags contain the study name, grid offsets and available coordinates. Normal online study data requests may include the study area. A local elevation file can open AR without triggering those lookups. Choose Landscape separately to request online evidence.

- [Phone setup, permission behavior and printable markers](field-ar-phone.md)
- [Layer availability, evidence and geometry limits](field-ar-layers.md)
- [Android and Quest spatial placement and field trials](field-ar-xr.md)

For browser verification run `LANDFORM_OFFLINE_BROWSER=1 node --test tests/ar-*.test.mjs` and `node --test tests/browser/field-ar.test.mjs` after the build. Set `LANDFORM_URL` to exercise a hosted copy. The automated suite uses simulated device inputs and does not measure placement error on real hardware.
