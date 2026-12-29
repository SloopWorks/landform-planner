# Design round · Review a property together

## Brief

An invited planner on a laptop and a teammate wearing a Quest need to inspect the same slope and discuss evidence. A single planner may also use both devices. In the current [session](workspace.md#plan-together) they can see marks, but a pointer lags, duplicate identities collapse and each person must find the same spot again. Extend the existing session so either device can show the terrain to the other and each person can return to private exploration immediately.

The [work item](work.md#review-a-property-together-on-quest-and-desktop) covers desktop and phone, browser AR, and native Quest. Keep field placement, hands, camera tracking, [panel arrangements](decisions/002-immersive-panel-layouts.md) and private reconstructions outside the shared view. No room alignment, voice service or file streaming through the session.

## Design prompt

> Design the review of a saved terrain study by two people, or one person using two devices. The browser has a green live strip, Projects drawer, Edit inspector, Site model with the terrain beside a scrolling tool column, and a narrow phone layout with controls below. Native Quest has a low tabletop, a movable horizon panel with pages of six buttons, Team, Edit, Layers and nonmodal Details. Browser AR uses a sheet or movable panels. Reuse these controls and hit regions. Preserve the user's local arrangement and uninterrupted exit from presenter motion.
>
> Show who can see a pointer or sketch before it leaves a device. Distinguish accounts from connections without revealing a device identifier. Cover presenting, following, switching presenters, exploring alone and optionally matching project layers. Clarify who can edit and when marks persist. Keep sight lines, picking, legend and details consistent when a layer is hidden. On selection show the note and available resources. Load a file only after a permitted web action. Give a headset user a useful route to that resource. Cover interruption, lost access, stale data and a slower fallback without losing a local draft.
>
> Use paper, ink, muted text, primary blue, active green and warning amber on light surfaces. Use bright type and strong focus outlines against dark surfaces. Preserve the planner's display headings, body type at 14–16 px and short status text. Use 4 px increments with 8–12 px group gaps. New touch targets should be at least 48 dp with equivalent generous ray targets. Require WCAG AA contrast, keyboard and controller operation, labels independent of color, and status announcements only when state changes. Interpolate deliberate motion, use no decorative camera moves and offer a reduced-motion path. Include replayable help.
>
> Return a standalone markdown spec with overview, **states (empty/loading/error/populated)**, interactions, copy, edge cases, acceptance criteria; optionally one self-contained HTML mockup, no external assets.

## Design inputs

The current controls are in [Projects](../landscape/workspace-ui.ts), [Site model](../landscape/site-model-panel.ts), [AR](../landscape/ar-xr-menu.ts) and [Quest](../quest/app/src/main/cpp/World.hpp). Landform uses browser and native OpenXR elements. Its project profile registers no external design system or Product Atlas IDs. The design round uses the assigned UX designer's [returned specification](live-tabletop-design.md).

## Verdict · ACCEPT for implementation

The revised spec keeps follower choices private and identifies the single presenter. It retains the existing blue browser action, green strip, dark headset controls, mint selection and gold aim. Both corrections are resolved. Empty, connecting, connected, competing presenter, interrupted, polling and access-loss states have explicit exits. The design preserves direct manipulation, local panels and control over publishing drafts. It needs no new design-system primitives.

Implementation must keep **Explore freely** available without leaving the project. Release control before handoff and require followers to opt in again. Only the project-layer visibility choice is matched temporarily. Preserve each person's editing destination. A reader can inspect a note without following or broadcasting a selection.

This verdict covers the specification. Check focus, contrast, target size, text fit and motion in the delivered UI on desktop, narrow phone and both immersive surfaces. Record host checks and physical wearer checks separately.
