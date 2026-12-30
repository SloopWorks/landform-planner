# Which changes are worth a field visit?

> **WI-637 record.** These decisions and measurements describe the earlier revision. See [Phase 2 imagery](imagery-phase-2/README.md) for current selection, service boundaries and test results.

**WI-637 · Design verdict · ACCEPT for implementation.** A grower comparing two maps needs to see which samples support the comparison and where a visit would resolve a gap. Extend the existing [map workspace](../DESIGN.md), [Property atlas](property-atlas.md) and [imagery controls](imagery-fusion.md). Keep the current map, timeline and inspection point. No additional modal, design primitive, remote request on selection or location disclosure is needed.

## Design prompt

> Design a browser planner that puts a map beside a scrolling desktop panel and above a single column of phone controls. A grower needs to distinguish terrain spacing from survey accuracy, inspect a dated satellite image with holes and compare land cover or vegetation over time. Reuse Info’s native Terrain & data quality disclosure, definition rows, labeled native select and the Atlas date slider, Compare button, left date, divider, probe, legend and field checks. Show which data is missing, what the dates mean and when to visit. Avoid precise coordinates and combined confidence scores.
>
> Use paper, ink, muted text, blue actions, green selection and amber caution. Retain strong text and focus contrast on dark surfaces. Match display headings and 14–16 px body text with 4 px spacing increments and 8–12 px group gaps. Provide 48 px touch targets for new controls, WCAG AA contrast, keyboard use and text alternatives to color. Keep the camera still and use immediate updates without decorative motion.
>
> Return a standalone markdown spec with overview, **states (empty/loading/error/populated)**, interactions, copy, edge cases, acceptance criteria; optionally one self-contained HTML mockup, no external assets.

## Interaction and copy

- **Info → Terrain & data quality.** Keep the selected survey, source date, native spacing, delivered spacing, vertical reference and known accuracy together. Label the area behind each count, such as “Within outline” or “Overview pixels”. Where two surveys overlap, report measured disagreement in distance units and how many samples were compared. If references differ, explain why the surfaces were kept separate. If coverage runs out, suggest “Check the crossing and outlet after rain.” Zoom changes display detail only.
- **Sentinel-2 overview.** Default to best available coverage. Identify mixed dates before the user reads a change into a seam. Offer loaded dates in a labeled native selector when alternatives exist. Keep it outside the replaced definition rows so keyboard focus survives a repaint. If filtering only the winning contributions, call them “Pixels from this date” and explain that another acquisition may have won elsewhere. A full single-date view must include every valid loaded sample from that date. Leave holes transparent and prevent other dates or zoom detail from covering them. Show the source, date and available quality class at the inspected sample. A blank pixel with no recorded reason means “No clear sample”. Never guess a cloud class.
- **Property atlas → Compare.** Keep the pinned date on the left and the current date on the right. Add the paired count and eligible denominator beside the timeline, with the change direction labeled left to right. The divider only moves the seam. Verified Annual NLCD years support mapped class differences on a common layout. HLS greenness maps support paired NDVI differences for compatible dates and clear samples. Match seasons and check crop stage. Study medians cannot fill a missing probe. Never derive vegetation indices from the display photo.
- **Field checks.** Explain the source of uncertainty and give a check the user can perform, such as “Walk the field edge to check whether the canopy changed.” Keep modeled flow, mapped cover, observed pixels and proposed edits distinct. Do not add a note or marker automatically.

## States and acceptance

| State | Expected behavior |
| --- | --- |
| Empty or unavailable | Leave terrain usable. Omit unavailable date controls. Describe unknown accuracy as unknown. Older studies without per-pixel records keep their original attribution. |
| Loading | Show terrain first. Use the current progress and cancel affordances. Preserve completed authorized dates and pinned selections as later years arrive. |
| Error or interruption | Keep a usable same-study overview and show the existing retry or fallback explanation. Clear obsolete choices, samples and results on study replacement or access loss. |
| Populated | Show source, dates, units, scoped coverage, legend and probe. Switching dates uses local samples and preserves the camera. Returning to the mixed view restores the original overview. |
| Unsupported comparison | Explain the specific cause, such as “Too few clear samples in both images” or “Different growing seasons”. Allow a visual reference where permitted. Withhold a numerical change when registration, release compatibility, dates or overlap fail. |

Check the map and current panel at desktop and narrow phone widths. Long credits wrap. Tab focus stays visible and selection works without dragging. Verify missing pixels, a displaced pair, a seasonal pair and a known change. Test cancel, replacement, repeated switching and return to Single. Preserve the [existing destination rules](decisions/003-live-evidence.md) for print, downloads and projects. This verdict covers the supplied design and existing controls. Rendered views require separate inspection.
