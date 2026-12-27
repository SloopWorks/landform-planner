# Spatial AR for Landform

Use [Field AR](field-ar.md) to choose visible lines, point markers and one optional surface color layer. Open an immersive view from a secure browser after checking the study and legend. You can change vector layers after placement. Choose the surface tint before entry. The regular [phone view](field-ar-phone.md) is available independently of WebXR.

## Choosing a view

**Spatial AR → Low tabletop** opens a miniature 90 cm below eye level and 1.2 m ahead. Face forward as tracking starts, then look down to inspect relief, color and drainage. No surface scan is needed. The model stays in place as you turn your head.

**Place on surface** lets you choose the height and position on a real desk. Slowly look down at a mapped horizontal surface. When a white ring appears and steadies, tap or press the primary select control to place the study center. Parts of the study below the center elevation may extend below the placement surface.

Both tabletops point north away from you at placement. The study's longest side spans 1.2 m. Heights use the same scale as horizontal distances. The miniature uses shaded terrain with the supplied basemap and optional tint.

**Spatial AR → Align to flags** shows the design at actual scale on a compatible phone. Choose two known positions A and B at least 3 m apart horizontally. Confirm the physical bases and the map points refer to the same places. With the ring centered on the ground at A, tap to mark it in amber. Repeat at B for cyan. Aim with the center of the view, even when using a controller. Flags are visual references you identify manually. The app does not recognize markers automatically. Keep still while using the display. Check the result against another known position and reset whenever it drifts. Use field measurements for layout, staking and earthwork.

## Turn the table and inspect a feature

At either tabletop, close the controls and hold two index pinches or both controller triggers over the model. Turn the line between your hands and spread them apart or bring them together. The model turns and scales around its center. Release both hands before the next gesture. On phones, twist and pinch two fingers in the space outside the panels.

For one-handed use, open **Turn & zoom** from the layer controls. Turn left or right in 15° steps, zoom in or out, or select **Reset view** to restore the starting angle and scale at the same location. Tabletop transforms are unavailable during full-scale flag alignment.

Aim the center of the view at a visible line or point. The feature turns gold and its name and a reading appear in the status area. Select once to open its details. A path shows horizontal length, elevation range and relief for the displayed portion. A point shows elevation and its position relative to the grid origin. Use **More** for additional notes and source information when available. **Back to model** resumes inspection.

## Arrange the panels

**In a headset**, look toward the horizon for status. After placement, aim at clear space and press a trigger or use a pinch mapped to select by the browser to open the menu. Turn your head to highlight a button, then select to activate it. Select outside the menu to bring it back in front of you. Choose **Back to model** to close it.

Aim at **Move**, hold select and look toward the new position. Release to save. Hold **Size** and look right to make the panel wider, or down to make it taller. Look left or up to shrink it. The status, expanded controls and floating legend have independent positions and dimensions.

**On a phone**, drag **Move** or the **Size** corner on either panel. With a keyboard, focus either handle and use the arrow keys. Scroll inside to reach more choices. Controls start near the top, or to the side on a short landscape screen. Choose **Layers** or **Layers & tabletop** after placement. **More layers** cycles through groups. Changes also update the phone preview.

**Reset layout** restores default sizes and positions without disturbing the study. The browser remembers offsets, dimensions and the legend pin preference locally for the current profile if storage is available. Phone and headset geometry are separate. The native app and project data are independent of these [preferences](decisions/002-immersive-panel-layouts.md).

**Legend** opens the [key for the current surface and visible features](layer-legends.md). Read four entries at a time with **Previous** and **More**. Choose **Layers** to change groups. The key follows the paths and pins that fit the session's geometry limits. Line and dot samples distinguish a path from a marker of the same color.

Choose **Pin legend** to close the controls and keep the key beside the model. It starts on the right in a headset or near the bottom on a portrait phone. Move, resize or page through it independently. It hides while controls or details are open and returns with the model if there are visible symbols. Choose **Unpin** to put it away.

**Tabletop backgrounds** work on displays with alpha-blended passthrough. **Black VR** and **Pine VR** cover your surroundings in a solid color. Stay stationary and keep the system boundary active. **Show room** restores the room without moving the model. This changes the backdrop in the same spatial session. Field placement always keeps passthrough visible. Tracking loss, suspension and reset restore the room.

**Reset**, **Place again** or a supported controller squeeze restarts the chosen placement mode. Low tabletop recenters in front of you. Manual placement and field alignment require fresh targets. Without [DOM overlays](https://www.w3.org/TR/webxr-dom-overlays-1/), guidance appears in the headset. Choose **Exit AR** or use the system exit control to leave. Keep headset use to a clear, controlled space within the device's configured boundary. Follow [Meta's headset safety guidance](https://www.meta.com/legal/quest/health-and-safety-warnings/).

## Requirements and limits

- Android Chrome requires a compatible device and Google Play Services for AR. Check [Google's WebXR requirements](https://developers.google.com/ar/develop/webxr/requirements) and [feature comparison](https://developers.google.com/ar/develop/webxr/arcore-comparison). Other Android browsers and headsets must expose immersive AR, positional tracking and WebGL. Only desk and flag placement require surface data. A successful [WebXR support check](https://www.w3.org/TR/webxr/) alone cannot guarantee those permissions or surfaces.
- [Meta Browser](https://developers.meta.com/vr/documentation/web/webxr-mixed-reality/) can provide room planes after room setup. For Quest, start with tabletop. The app first tries a viewer-centered [hit test](https://www.w3.org/TR/webxr-hit-test-1/), then intersects the center ray with bounded [detected planes](https://immersive-web.github.io/plane-detection/). Hits must be below the viewer, within 0.2–8 m, sufficiently level and within 10 cm between successive samples. When no usable surface appears, check room mapping and permissions, or exit to the phone view.
- Placement uses [session anchors](https://immersive-web.github.io/anchors/) where available. Otherwise the display says **Local tracking** and retains coordinates in the current reference space. This module never requests raw camera pixels or uploads or saves room geometry, positions or anchors. It clears the drawing on lost tracking. Loss lasting over 1.2 seconds, a reference-space reset or losing session visibility clears alignment.
- The field transform translates to A and rotates about vertical using the A–B direction. One foot stays 0.3048 m. The spacing check allows 3% difference with a minimum tolerance of 0.25 m and maximum of 0.65 m. Relative elevation must agree within 0.5 m. These rejection thresholds do not measure accuracy. A swapped pair or different pair with similar spacing can still pass. Elevation data, flag location and tracking errors accumulate away from the anchors.
- Each eye uses its own projection. The shared terrain mesh skips cells with missing corner heights. In field mode the tint is limited to 45% opacity and fades between 8 and 45 m of viewing depth to keep passthrough visible. Lines and pins are drawn over the scene and can appear through terrain or real objects. They do not indicate a clear route. The renderer reserves up to 30,000 line segments with keylines first and 300 pins independently. A status message indicates truncation. Choose fewer layers to reduce clutter.

## Reproducible checks

Run from the repository root with Node and Playwright Chromium installed.

```sh
npm run build
LANDFORM_OFFLINE_BROWSER=1 node --test tests/ar-xr*.test.mjs tests/ar-guide.test.mjs
node --test tests/browser/field-ar.test.mjs
```

The browser tests supply synthetic session events, poses and room geometry to real WebGL shaders. They check both eye viewports, translucent and opaque terrain, menu aiming, background changes, layer toggles and passthrough recovery, reject mis-spaced flags and verify tracking loss, reset, headset guidance and cleanup. They also exercise two-hand and touch gestures, highlight and selection, independent adjustments, cancellation, phone rotation and saved layouts after reentry.

Hardware checks remain necessary for passthrough, permissions, tracking drift and frame rate. On Android, try a known pair and deliberately miss B. On Quest, try the low table and a mapped desk. On both, turn while spreading, release in either order and verify no menu opens. Inspect a line, switch layers and compare both keys. Move and resize the floating legend, check targeting at its edges, interrupt tracking, exit and relaunch. Confirm **Reset layout** keeps the study in place.
