# Inspect imagery in a live study

Open **Layers → Imagery choices**. The planner opens **Info → Terrain & data quality** and focuses **Imagery priority**. Turn on **Aerial imagery** in Layers to see the result. Opening the controls leaves hidden layers off. Without a live imagery session, use the original study information in Info.

## Choose a view

1. **Finest detail** and **Most recent clear view** rank eligible samples inside the outline. Aerial clarity can be unknown. **Scientific analysis** explains why ordinary display images cannot support measurements. For a loaded NC four-band window, choose **Best available coverage** and **Scientific analysis** to inspect uncalibrated relative greenness. Use **Property atlas → Fields** for supported analytical comparisons.
2. **Acquisition** filters the loaded images before ranking. Choose a day, individual record, or group of tiles. Satellite days use UTC. **Choose a season** applies both endpoint months. A priority change keeps the chosen filter. If a date leaves a gap, inspect the gap or choose a different date.
3. Open **Why this image?** to check the search history, remaining budgets, alternatives, exclusions, credits and sampling. The original overview, composed preview and four-band window have separate grids. Finer sampling alone cannot establish sharpness or ground accuracy.
4. Tap the map or use **Inspect map center**. Read the acquisition and quality at that location. For the original live aerial image, a probe requires an opaque sample in the delivered image. A gap cannot inherit a tile date from a nearby pixel. Even at an opaque sample a tile record may leave the local exposure day unknown. **How to compare imagery** repeats the steps and points to **Property atlas → Fields → Study imagery** when alternatives are loaded.
5. Choose **Original overview** to clear the date and return to the credited original. **Preview loaded imagery** resumes the default detail choice. A live preview stays separate from print, project imagery and offline studies. Loss of access clears open viewers and unsaved 3D recordings, including the replay and download link. Return to the original only while access is available. Closing the Atlas view clears its composite. Returning through browser history cannot restore a temporary preview or its comparison controls.

## Review a lookup

The property explorer names the initial imagery recipients before loading. Additional aerial and Sentinel-2 services appear in **Review lookup**. Check the recipient, bounds, purpose, period, remaining allowance and potential zoom reads. A Sentinel-2 search accepts up to 370 inclusive UTC days. Use the named **Search** button to send the request. Opening the disclosure, choosing a recipient or cancelling before Search sends nothing.

**Cancel** stops a pending search. Changing the outline closes the review and refreshes eligible services. Changing a date, panning or opening the disclosure does not renew the study budgets. Search and acquisition share 32 reads and 40 MiB. Zoom has a separate 32 reads and 64 MiB. The NC four-band window uses up to two search reads totaling at most 5.25 MiB and has no zoom requests.

In **Property atlas**, open **Fields → NASA HLS vegetation indices** or **Water → NASA OPERA DSWx-S1**. Read **Source & access** before loading or refreshing. HLS sends the study bounds to Microsoft Planetary Computer for evaluation with a non-sensitive area. OPERA sends bounds to NASA CMR for dates and NASA GIBS for previews. Both live results stay in the current study. A requested radar date can return the nearest preview. See [delivery decisions](sources.md#satellites-and-archives).

## Browser checks

After a coordinated build, run `node --test tests/browser/imagery-controls.test.mjs`. The tests use the published example and synthetic transports. They cover the 375 px overlap regression, keyboard focus, local changes without lookups, interrupted requests, an edited outline, DC attribution and independent sample spacing. The map spans both layout rows so wrapping a credit moves the controls without resizing the underlying image.

For a rendered review, check 360 and 375 px portrait, 1280 and 1440 px desktop, light and dark mode, and a 720 × 450 CSS px viewport at 2× device scale. The last case models a 1440 × 900 display at 200% zoom. These Chromium checks do not establish physical device behavior, provider availability or field accuracy. See the [interaction design](design.md) and [verification plan](plan.md).
