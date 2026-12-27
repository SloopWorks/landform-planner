# Spatial AR for Landform

Use [Field AR](field-ar.md) to choose visible lines, point markers and one optional surface color layer. Open an immersive view from a secure browser after checking the study and legend. You can change vector layers after placement. Choose the surface tint before entry. The regular [phone view](field-ar-phone.md) is available independently of WebXR.

## Choosing a view

**Spatial AR → Place model** lets you inspect relief, color and drainage patterns at a desk. Slowly look down at a mapped horizontal surface. When a white ring appears and steadies, tap or press the primary select control to place the study center. North points away from you at placement. The study's longest side spans 1.2 m. Heights use the same scale as horizontal distances. The miniature uses shaded terrain with the supplied basemap and optional tint. Parts of the study below the center elevation may extend below the placement surface.

**Spatial AR → Align to flags** shows the design at actual scale on a compatible phone. Choose two known positions A and B at least 3 m apart horizontally. Confirm the physical bases and the map points refer to the same places. With the ring centered on the ground at A, tap to mark it in amber. Repeat at B for cyan. Aim with the center of the view, even when using a controller. Flags are visual references you identify manually. The app does not recognize markers automatically. Keep still while using the display. Check the result against another known position and reset whenever it drifts. Use field measurements for layout, staking and earthwork.

**After placement** select **Layers** or **Layers & background** on the phone. On a headset without on-screen buttons, use primary select (trigger or a pinch mapped to select by the browser). A menu opens where you were looking. Turn your head to highlight a button, then select to activate it. Select outside to bring the menu in front again. **More layers** cycles through groups. Changes also update the phone preview. Use **Back to model** to close controls.

**Legend** opens the [key for the current surface and visible features](layer-legends.md). Read four entries at a time with **Previous** and **More**. Choose **Layers** to change groups. The key follows the paths and pins that fit the session's geometry limits. Line and dot samples distinguish a path from a marker of the same color.

**Tabletop backgrounds** work on displays with alpha-blended passthrough. **Black VR** and **Pine VR** cover your surroundings in a solid color. Stay stationary and keep the system boundary active. **Show room** restores the room without moving the model. This changes the backdrop in the same spatial session. Field placement always keeps passthrough visible. Tracking loss, suspension and reset restore the room.

**Reset or exit** using the on-screen controls when available. Without [DOM overlays](https://www.w3.org/TR/webxr-dom-overlays-1/), guidance appears in the headset. Use a controller squeeze to clear placement when supported, or use the system exit control and re-enter. Keep headset use to a clear, controlled space within the device's configured boundary. Follow [Meta's headset safety guidance](https://www.meta.com/legal/quest/health-and-safety-warnings/).

## Requirements and limits

- Android Chrome requires a compatible device and Google Play Services for AR. Check [Google's WebXR requirements](https://developers.google.com/ar/develop/webxr/requirements) and [feature comparison](https://developers.google.com/ar/develop/webxr/arcore-comparison). Other Android browsers and headsets must expose immersive AR, WebGL and suitable surface data. A successful [WebXR support check](https://www.w3.org/TR/webxr/) alone cannot guarantee those permissions or surfaces.
- [Meta Browser](https://developers.meta.com/vr/documentation/web/webxr-mixed-reality/) can provide room planes after room setup. For Quest, start with tabletop. The app first tries a viewer-centered [hit test](https://www.w3.org/TR/webxr-hit-test-1/), then intersects the center ray with bounded [detected planes](https://immersive-web.github.io/plane-detection/). Hits must be below the viewer, within 0.2–8 m, sufficiently level and within 10 cm between successive samples. When no usable surface appears, check room mapping and permissions, or exit to the phone view.
- Placement uses [session anchors](https://immersive-web.github.io/anchors/) where available. Otherwise the display says **Local tracking** and retains coordinates in the current reference space. This module never requests raw camera pixels or uploads or saves room geometry, positions or anchors. It clears the drawing on lost tracking. Loss lasting over 1.2 seconds, a reference-space reset or losing session visibility clears alignment.
- The field transform translates to A and rotates about vertical using the A–B direction. One foot stays 0.3048 m. The spacing check allows 3% difference with a minimum tolerance of 0.25 m and maximum of 0.65 m. Relative elevation must agree within 0.5 m. These rejection thresholds do not measure accuracy. A swapped pair or different pair with similar spacing can still pass. Elevation data, flag location and tracking errors accumulate away from the anchors.
- Each eye uses its own projection. The shared terrain mesh skips cells with missing corner heights. In field mode the tint is limited to 45% opacity and fades between 8 and 45 m of viewing depth to keep passthrough visible. Lines and pins are drawn over the scene and can appear through terrain or real objects. They do not indicate a clear route. The renderer reserves up to 30,000 line segments with keylines first and 300 pins independently. A status message indicates truncation. Choose fewer layers to reduce clutter.

## Reproducible checks

Run from the repository root with Node and Playwright Chromium installed.

```sh
node --test tests/ar-xr.test.mjs
LANDFORM_OFFLINE_BROWSER=1 node --test tests/ar-xr-browser.test.mjs
```

The browser test supplies synthetic session events, poses and room geometry to real WebGL shaders. It reads both eye viewports, checks translucent and opaque terrain, menu aiming, background changes, layer toggles and passthrough recovery, rejects mis-spaced flags and verifies tracking loss, reset, headset guidance and cleanup. Hardware checks remain necessary for passthrough, permissions, tracking drift and frame rate. On Android, try a known pair and deliberately miss B. On Quest, try placement inside and outside a mapped desk. On both, verify reset, visibility interruption, system exit and a clean second launch.
