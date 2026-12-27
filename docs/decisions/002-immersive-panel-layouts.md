# ADR-002 · Let people arrange and keep their immersive panels

**Accepted · December 26, 2026**

## Decision

Start the study below eye level and put controls near the horizon. Give each independently visible panel **Move** and **Size** handles. Keep the most recent completed adjustment on this device. Let the user pin a separate legend so they can compare a symbol and the terrain without opening the menu repeatedly.

This applies to the native Quest app and the headset and phone presentations of Spatial AR. It covers the strip or status, the expanded controls including Details, and the floating legend. On phones, status and controls share one sheet. Tabs within one panel use that panel's layout. The standalone reconstruction viewer has no study panels.

## Why

A fixed panel competes with the tabletop for the center of the view. Moving the model to see a covered feature is especially disruptive when comparing alignment or inspecting a draft. A layout that works standing may be hard to reach while seated. A legend inside the menu alone also forces the wearer to remember symbols between views.

We considered attaching the panels to the model. This would rotate text with the land and scale hit targets during a spread. A panel that follows every glance would move while the wearer tried to aim at its edge. Instead, headset panels use a level frame established from the viewer. Recenter can recover the controls while retaining the user's offsets. The phone overlay uses bounded screen coordinates.

## Interaction and storage

- Draw and hit-test the same visible rectangles. A panel consumes input over its background as well as its buttons. The topmost panel wins where panels overlap. A drag belongs to its initiating input until release or cancellation.
- Treat Details as a nonmodal inspector during ordinary map viewing. Outside the card, aiming previews another feature, selecting replaces the record and two hands can still move the table. Keep the current record while the user aims away or adjusts the view. Editing, alignment and panel-only head aim retain their own input rules.
- Preview movement or independent width and height changes while held. Save on a completed release. Discard an interrupted drag. Keep handles reachable after resizing, rotation of the phone and recentering. **Reset layout** restores geometry independently of model placement and legend visibility.
- The legend starts unpinned. Pinning closes the menu. Opening controls or Details temporarily hides the floating copy. Both presentations read the same visible symbols and follow layer changes. Page numbers are transient.
- Store bounded offsets, dimensions and the pin preference locally. Quest uses app preferences. WebXR uses browser storage scoped to the current profile, with separate headset and phone geometry. Old layouts retain their existing panels. Missing or invalid preferences fall back to usable bounds or defaults. If browser storage is unavailable the session remains usable.
- Keep hand poses, room coordinates, alignment, selections and project content out of these preferences. No scene schema, project revision or teammate's view changes when arranging panels.

## Consequences and checks

Users arrange each device separately. A small screen can still require moving a panel or unpinning the key. The extra surface needs its own hit tests, render order and input cancellation. Keep the pin control reachable from the main interface.

Test moving and resizing each panel, switching input sources, interrupting a drag, reopening the session and resetting layout. Position Details over a feature. Press its text, then move the card aside and select the exposed feature. Push, pull, turn and scale the table with the card open and again with the key pinned. Verify that only the study moves. Change visible layers and check both versions of the key. Verify seated and standing reach, legibility and tracking on hardware using the [Quest](../quest.md) and [Spatial AR](../field-ar-xr.md) guides.
