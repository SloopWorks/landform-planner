# Next editing tools

These are proposals. For current controls see [Edit and inspect](../docs/workspace.md#edit-and-inspect) and [Propose a grade](../docs/grade.md). Try each experiment on a synthetic hillside with a missing strip of elevation data. Keep expensive calculations on the computer running the planner.

## 1. Compare a proposal with the survey

Show the original and proposed profile along a selected line, plus a difference layer with separate colors for raising and lowering. Report estimated cut and fill separately, the supported area, and how much of the selected area could not be evaluated. Use the native sample grid and clip cells at the outline. Leave missing intervals blank in both the chart and totals. Verify against a flat patch raised by one foot and repeat with a missing strip.

This would be the first experiment. It lets someone see how repeated brush passes changed a slope before sharing it. Later, alternative proposals could live on different layers. The user would choose a single active surface for analysis. Toggling a layer for visibility must never silently stack earthworks.

## 2. Set a fall along a line

Start with a drawn line and inspect its original profile. Enter a target slope, width and edge blend. Preview a corridor and flag any sections that exceed the current height or work limits. Sample along distance so inserting extra vertices cannot increase the change. Require a covered corridor and explicit review. Recheck the profile, runoff and undo after applying it. A proposed grade cannot establish soil permeability, water depth or construction suitability.

## 3. Revisit a flag

Attach dated observations to the same flag. Compare two field visits with a common viewing direction and a short note on what changed. Start with explicit links, then test optional private media on disk, with a clear indication of what other members can see. Keep private photo coordinates, calibration files and registration controls out of the shared note. Test offline reopening and revoked access before adding a gallery.

## 4. Review an assistant suggestion

A user might ask to outline an orchard and flag the low point within it. Have the assistant return a proposed tool, layer and parameters. Resolve the low point locally and explain where terrain coverage is incomplete. Never give the assistant a write credential or allow a link in a note to issue commands.

```mermaid
flowchart LR
    Ask[User request] --> Draft[Typed draft]
    Draft --> Check{Supported and covered?}
    Check -->|No| Clarify[Explain what is missing]
    Clarify --> Ask
    Check -->|Yes| Preview[Local map and change summary]
    Preview -->|Revise| Draft
    Preview -->|Cancel| Discard[Discard draft]
    Preview -->|Approve| Gate{Current role and versions?}
    Gate -->|Changed| Preview
    Gate -->|Valid| Save[Same save action as a manual edit]
```

Test the same request with a viewer, an editor and an owner. Change the property revision while the preview is open. Require a refreshed preview and new approval before writing anything.
