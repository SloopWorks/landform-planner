# Which image should I use here?

**Phase 2 · Interaction design** · [Work item](../work.md#choose-imagery-for-a-property--phase-2) · [Browser design](../../DESIGN.md) · [WI-637](../geography-design.md) · [Evidence rules](../decisions/003-live-evidence.md) · [Comparison rules](../decisions/005-geographic-comparison.md)

## Brief

A grower tracing a ditch needs detail at the crossing. After a storm the same grower may prefer a newer, coarser view. Measuring a vegetation change requires different evidence again. Make the reason for the current choice, its date, its gaps and the next useful action visible at the point of inspection.

In the WI-637 views, Info already switches Sentinel-2 days on Map and prints the original overview. The Fields timeline compares annual maps and vegetation indices. Extend these controls to regional detail and eligible dated photographs. Keep the study navigable while detail arrives. Leave the survey, drainage, edits, original overview, project controls, feedback and field workflows intact. New imagery previews live only in the open study. No new design primitive, Product Atlas identifier, saved media, external account or remote design submission is assumed.

## Design prompt

> Design the imagery workflow in Landform Planner, a browser map for growers. A coarse aerial image covers a field. Two finer local tiles cover part of it, one may fail, and a more recent satellite observation may be clearer. Help a grower choose fine detail, recent clear coverage, a specific day or season, or analytical evidence. Explain the winner, alternative, exclusion, searched extent, limits, native versus displayed sampling and unknown accuracy without a score. Preserve the original credited overview with one action. Show visible detail progressively in Map and 3D. Keep exact dates free of other imagery through gaps and during zoom. Separate a provider failure from revoked access, which must clear inaccessible content. Discovery is bounded by existing request and byte budgets. Switching loaded dates is local. Do not change saved studies, print imagery, projects, feedback, field placement or survey results.
>
> Keep one map on the left and a scrolling inspector on the right at desktop widths. At 360–375 CSS px, keep the touch map above tabs and a single scrolling column. Reuse Layers → Aerial imagery, the small map status, Info → Terrain & data quality, labeled native selects, details, definition rows, inline status, checkboxes and buttons. In Landscape → Property atlas → Fields, reuse the date slider, Previous and Next, Compare, Left side, Right side, Divider, Single, Opacity, probe and Legend & sources. Show both dates with one camera, footprints, quality, a selected area and reasons for withholding change. Display RGB supports visual inspection only. Quantify only compatible analytical pairs with sufficient distinct common observations. Keep unregistered archives separate. Include onboarding, keyboard use, cancellation, missing evidence, offline copies and long credits. Use fictional examples without coordinates.
>
> Follow the existing paper surface, ink text, muted secondary text, blue action, green selection and amber caution or Atlas accent roles. Keep the serif display heading, 14–16 px body, 4 px spacing increments and 8–12 px group gaps. Use opaque, high-contrast controls above light and dark imagery. Retain the same hierarchy with dark surfaces and light text where supported. WCAG AA contrast, visible focus, text alternatives to color and at least 48 × 48 CSS px targets for new actions. Preserve the camera and update immediately. Playback requires an explicit action. No decorative motion or new primitives.
>
> Return a standalone markdown spec with overview, **states (empty/loading/error/populated)**, interactions, copy, edge cases, acceptance criteria; optionally one self-contained HTML mockup, no external assets.

## Returned design · Interactions and copy

### Map and 3D

- Keep **Layers → Aerial imagery** and **3D surface → Aerial** as visibility controls. Place **Imagery choices** beside the layer or on the next line. It closes Layers, opens Info’s **Terrain & data quality** and focuses the first relevant control. Opening this section issues no request. If hidden, explain “Turn on Aerial imagery in Layers to see this preview.” Respect **Hide all layers**.
- Show the original overview as soon as it is ready. Refine visible ground in place. Keep the existing status short, for example “Mixed detail · Multiple dates”. In a mixed view, a missing fine tile leaves valid neighbors and the permitted coarse image underneath. Label that area “Overview fallback” with its own date and spacing. Distinguish an uncovered area from a failed request.
- For a selected acquisition, day or season, suppress every conflicting base, detail or fallback pixel, including while loading. Reveal terrain or a neutral gap. If the selected mask cannot render, leave terrain visible and say “Open Map for the selected date.” Suppress the original until the user explicitly restores it. Test conflicting pixels during zoom, surface switches and WebGL restoration. Switching views preserves the choice for return. **Original overview** restores the credited original in one action, including from a comparison.

### Info → Terrain & data quality

Keep preview controls above the unchanged terrain rows, outside any list replaced on repaint. Lead with the image actually shown, acquisition date or “Date unknown”, and a short reason. For example, “The county image shows finer detail here. The newer image covers more of the outline.” Use this wording only when the evidence supports both claims.

| Control or readout | Behavior |
| --- | --- |
| **Imagery priority** | Offer **Finest detail** by default among eligible alternatives, **Most recent clear view** and **Scientific analysis**. Mark uncertain clarity explicitly. Analysis identifies eligible evidence or gives a specific reason and points to the relevant Atlas source. It never treats display pixels as measurements. |
| **Acquisition** | Keep **Best available coverage** scoped to loaded observations. Offer verified days, individual acquisitions where distinguishable and a clearly labeled month range for a seasonal choice. State UTC for satellite days. Show the actual acquisition precision. A seasonal mosaic lists its contributing dates. Filter observations by this choice before ranking. Keep the filter when the priority changes. If no observation matches, leave the image empty and say “No loaded image matches these dates.” |
| **Why this image?** | Within a native disclosure, show chosen source and credit, dated alternatives, exclusions and any tie-break. Distinguish coverage inside the outline from visible detail. Report valid and clear coverage where known, native and displayed spacing with units, resolved detail and alignment evidence separately. Use “Unknown” where unsupported. State the search period, number checked, budget and stopping reason, for example “Checked 6 scenes. Request limit reached. More may exist.” |
| **At the probe** | Tap a point, or use the keyboard to activate **Inspect map center** beside the readout. Show the actual contributor, date, quality class or mask reason, fallback and sampling at that point. Where only overview records exist, label the readout “Overview pixel”. For unknown masks say “No clear sample”. Never substitute a nearby sample or assume cloud. |

Before opening a live study, name the initial imagery recipient by region and explain what the planner sends. The US overview uses USGS. International Sentinel-2 uses Earth Search and its named image host. An empty, delayed or failed US lookup cannot start FPAC, Sentinel-2 or a regional service. Include NC four-band preparation in the named review flow. Choosing a loaded date or changing priority is local and leaves the saved overview intact. For an additional provider lookup, offer an inline **Review lookup** disclosure only when the service and operation are eligible.

1. Name the recipient, data sent, geographic scope, date range, purpose, remaining request and byte limits and any follow-on detail requests during zoom. Describe the location data in words. Avoid displaying precise coordinates.
2. **Search [provider]** starts the reviewed lookup. Substitute the actual recipient in the button label. Closing the disclosure or choosing **Cancel** before search sends nothing. Once started, **Cancel** stops pending work and ignores late replies.
3. Show separate, nonrenewing limits per open study. Discovery and acquisition share 32 reads and 40 MiB with the original lookup. Visible-window refinement shares a second 32 reads and 64 MiB. Neither changing dates nor panning replenishes them. When exhausted, keep the loaded view and identify the limit. Keep all requests within the reviewed scope and remaining study budget. Recheck authorization for every request. A scope or recipient change requires another review and explicit search. Never substitute a provider when a request fails.

### Property atlas → Fields

1. Offer **Study imagery** alongside existing sources for loaded, registered aerial and satellite frames. Show **Date**, **Previous date** and **Next date**. With two eligible frames, **Compare** pins the left frame and exposes **Left side**, **Right side** and **Divider**. Distinguish same-day frames by source or acquisition. **Single** keeps the right frame. **Play** starts only on request and becomes **Pause**. Support arrows for steps and Home and End for limits on each slider. Never invent an acquisition date for a mixed image.
2. Use one camera and one probe. Pan and zoom both sides together. **Divider** starts at 50% and controls the left share from 0% to 100%. Only clipping changes. **Opacity** applies equally to both sides over terrain. At zero show “Imagery hidden”. Neither slider changes the comparison area or measurements. Keep exact-date gaps free of unrelated imagery at every opacity. **Footprints** outlines coverage and **Quality** marks gaps and fallback with distinct patterns and text. Present both probe values in left-to-right order even when the divider hides one.
3. **Comparison area** starts at **Study outline**. Offer **Around probe** with a labeled size in display units. Preview the box clipped to the outline as size or probe changes. **Use this area** fixes that selection and updates the comparison. Moving the probe or divider cannot move that selection. **Study outline** resets it. Reject an empty intersection. Keep selection temporary and independent of property geometry.
4. For photographs say “Visual comparison only. Lighting and season can change how the field looks.” Provide coverage by side and common support where verified. Keep unregistered archive references separate from the map. For compatible analytical pairs, report the area, paired count and denominator, distinct common native pixels verified on each date, units and direction of change. Apply the [existing support and season checks](../property-atlas.md#compare-two-dates) within the selected area. Repeated samples cannot create additional independent pixels. On failure replace the result with a reason such as “Too few distinct clear pixels in both images” or “Different growing seasons”. Suggest checking a fixed landmark or matching crop stages.

### Legend, help and destinations

Use [Legend & sources](../layer-legends.md) for the actual visible passes. Label clipped sides, acquisition dates, credits, footprint, quality patterns, fallback, missing imagery, comparison boundary and probe as applicable. Remove hidden and zero-opacity entries. On phones reserve a row for wrapped attribution at the bottom of the map. Place the compact date key and legend above that row, clear of the scale, probe readout and zoom controls. Allow the row to grow with the credit. Print the permitted original with its own legend and attribution. Do not copy new imagery, preview controls, area selections or preview lineage into exports, offline files, projects, AI, AR or Quest. Preserve the existing separate opt-in for eligible project refinement.

Use the same words in help and any applicable replayable lesson. “Open Layers and turn on Aerial imagery. In Info, choose a date and inspect a gap. Compare two dates in Property atlas → Fields. Return to Original overview when you finish.” Adapt steps to available data. Guidance never starts a lookup or changes a layer.

## States and acceptance

| State | Reachable behavior |
| --- | --- |
| Empty, guest, offline or older response | Keep the authorized original and its attribution when available. Otherwise show terrain. Explain “No dated images in this study” or “Only the saved overview is available.” Omit unsupported choices. |
| Loading or cancelled | Use existing progress and **Cancel** for discovery. Keep completed authorized observations. Cancel pending work, ignore late replies and retain a truthful active label. Announce completion once, never once per tile. |
| Error or partial coverage | Explain “Provider declined this request”, “Request limit reached” or “Detail unavailable here” as appropriate. Offer **Retry** only for recoverable failures within budget. Keep permitted same-study fallback only in compatible modes. |
| Session expiry, access loss or source removal | Stop affected requests and clear inaccessible previews, pixels, readouts, alternatives and credits before further display. On expiry use the existing sign-in path. On revocation explain “Access ended.” Never automatically send the study elsewhere. Reset on account or study replacement. |
| Populated | Show the chosen source, reason, support, dates, active preview scope and one-step return. Preserve focus, panel scroll, camera and unrelated layer choices through updates. |

Inspect at 1280 and 1440 px and at 360 and 375 px portrait. Keep one scrollable panel beside or below the map. Stack long labels, wrap IDs and credits and repeat a truncated selector value as readable text. Check keyboard-only operation, touch, visible focus, 200% zoom and light and dark map backgrounds. Use native labels, range values with dates or percentages, polite status and text equivalents for patterns. Meet 4.5:1 body text and 3:1 control and focus contrast. Avoid automatic playback and animated camera transitions.

Exercise a partial fine mosaic, a failed tile, a later clear scene, an exact-day hole during zoom, a withheld measurement and a valid analytical pair. Change priority on an unmatched day. Compare a center tap with **Inspect map center**. Test both divider endpoints and zero opacity. Preview and apply an area, then move the probe and return to the overview. Verify no request on disclosure open, close, cancellation before search or date changes. Verify a new review before sending an expanded search or contacting a different provider. Check printed credit, offline reopen, cancellation, access loss, study replacement and a late response. Inspect Map and 3D separately. Record rendered evidence and unanswered hardware checks separately from design review.

## Design review · 29 December 2026

**Verdict · ACCEPT for implementation.** The independent local browser interaction designer reviewed the WI-637 desktop and phone views and returned the proposal with the following changes, incorporated above.

1. Separate acquisition filtering from priority so a change of task cannot silently switch dates.
2. Disclose the recipient, scope, limits and zoom behavior before an optional lookup. Require a named search action and renewed review for changed scope or recipient.
3. Reserve space for wrapped credits. The previous 375 px layout allowed the legend to overlap attribution.
4. Add a keyboard equivalent for probing, define slider extremes and playback, and preview the comparison area before applying it.

**New primitives needed · None.** The existing browser controls, map drawing passes and legend model support the design. The returned interaction rules preserve the prompt’s color roles, light and dark surface contrast, spacing, touch targets, motion and keyboard requirements. Empty, loading, error and populated states each have a recovery or inspection path.

**Build notes.** Keep acquisition constraints, consent scope and export boundaries intact across every redraw. Never infer change from RGB or label an overview as a dated preview. This verdict covers the local design response only. Rendered layouts, contrast, accessibility and behavior require separate verification.
