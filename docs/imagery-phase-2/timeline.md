# Compare imagery on one map

Open **Landscape → Property atlas → Fields** and choose **Study imagery** under **Source**. This choice appears when a live study has usable, registered images with a known day, eligible program interval or NAIP tile date. To review another provider or look for other dates, use [Imagery choices in Info](controls.md). The timeline uses the images already in memory. Stepping through it, inspecting a point and zooming the comparison require no imagery lookup.

## Read the two sides

1. Use **Date**, **Previous date** or **Next date**. A day can combine several overlapping tiles. When several acquisitions share a day, the list also offers them individually by ID. Satellite dates use UTC. A mapped flight day includes only the matching portions of each tile. An edition with only a date interval, such as the Connecticut example, says **day unknown**. Separate years stay selectable even when they share a source. If the flight map covers only part of a tile, the interval choice shows the remaining samples with a known interval. They stay blank on an exact-day map. NAIP groups identify the tile date and say **local day unknown**. They cannot demonstrate a same-day change.
2. With at least two choices, select **Compare** to hold the current image on the left. Choose **Left side** and **Right side** independently. **Play** steps through the right side until paused. **Single** keeps the right image. Use the arrow keys on a slider to step, or Home and End to reach its limits.
3. Pan or zoom either side. Map and 3D use one study frame. The **Divider** starts halfway across the outline. At 0% only the right image shows and at 100% only the left shows. **Opacity** blends both over terrain. Zero hides the imagery. Neither control changes the observations or the comparison area.
4. Tap a point or activate **Inspect map center** with the keyboard. In 3D, this reads the camera’s ground target. Pan and inspect again to move the probe. If the camera is unavailable, the previous selection stays in place. Read both dates under **At the probe**, including a gap or cloud class when available. The readout keeps both sides even at a divider endpoint. **Sources & sampling** gives the full IDs, credits, spacing and available alignment evidence. Zoom enlarges these loaded images. Use Info for finer detail where available.
5. **Original overview** leaves the comparison and restores the permitted overview or terrain if the study has no original aerial.

**Footprints** outlines the contributing regions in turquoise. **Quality** uses diagonal stripes for missing samples and dots for lower-ranked coverage within the chosen date or edition. A different day cannot replace a missing sample on an exact day. The map credits, [legend](../layer-legends.md) and **Sources & sampling** follow the visible sides. Even a narrow strip of a cell inside the outline gets credit where it shows. A cell that just touches the outline or divider adds no credit on the other side. Where DC imagery contributes, the credit includes links to its source and license.

## Check the comparison area

**Study outline** uses the whole outline. Choose **Around probe** and adjust **Side length** in the current display units. The dashed preview follows the probe and clips to the study, including disconnected pieces. **Use this area** fixes the solid boundary. Moving the probe, changing dates or sliding the divider leaves it in place. If a preview misses the study or contains no sample centers, move it or enlarge it. A failed attempt keeps the previous selection. Select **Study outline** to reset.

In **Greenness** and **Land cover**, the timeline hides comparison results during a preview and names the area that remains selected. Choose **Use this area** to see results for the new square.

The displayed area measures the clipped polygon. Coverage counts grid centers inside the outline and, for a fixed area, inside the square. The west and north edges are inclusive and the east and south edges are exclusive. Each side reports valid display samples over all selected centers. A visible strip can contribute imagery without adding a center to this count. If a narrow study falls entirely between centers, the timeline still shows its imagery and reports **No sample centers**. **Both** counts centers with valid imagery on both sides, independent of the divider. Several samples can come from one source pixel. The percentage uses `<0.1%` for a small nonzero share and `>99.9%` for almost complete coverage. One valid center in 10,000 or one gap in 10,000 remains visible in the count. Overview contributions use the same endpoint rule.

**Visual comparison only.** Lighting, shadows, season, crop stage and [alignment](registration.md) can change how a field looks. Check a fixed landmark. **Unregistered archive photos** opens public USGS EROS references for single frames and the National Aerial Photography Program. These static links omit study details and send no referrer. The planner never fetches or places the scans.

## Measure only with compatible maps

In [Fields](../property-atlas.md#compare-two-dates), **Compare** offers the same area controls on paired grids. The [comparison code](../../landscape/atlas-comparison.ts) uses each registered grid’s own centers.

- HLS requires compatible native S30 evidence from the same tile and calendar month, with day numbers at most 14 apart. At least half the selected centers must have valid pairs across four or more distinct native pixels. The result is the mean right-minus-left NDVI, counting each paired pixel once. Check the band and mask evidence at the probe.
- Annual land cover requires two verified years and different assets from the same release to report display centers classified on both maps. In a [46 m square](../../tests/atlas-comparison.test.mjs), four 23 m display pixels can come from one 30 m source cell or four. The resized maps omit the original cell identifiers, so the comparison stays visual.

A missing registration, incompatible pair or inadequate sample count leaves a reason in place of a change estimate. RGB photographs never supply those measurements.

During a drag the date label and the probe refer to the same acquisition. Values that need recalculation disappear until you release the slider or return to the previous observation. Annual charts highlight the selected year only when that year appears on the chart. HLS can include multiple acquisitions in a year and highlights the selected observation.

## Session and checks

The [timeline](../../landscape/atlas-imagery.ts) and [temporary area](../../landscape/atlas-imagery-area.ts) belong to the active browser view. At most two comparison canvases are retained. Replacing the study or losing access clears the review. Preview images, date pins, quality masks and temporary boundaries stay out of printed maps, atlas downloads, saved studies, shared projects, AI, AR and Quest. The [original overview and separate project refinement](../decisions/006-imagery-views.md) keep their own destination rules.

If a provider declines a refresh or retires a live HLS, OPERA or Annual NLCD map, the planner removes that map from the study and its layer menus. A browser Field AR or Site model view displaying that map closes, including any spatial session using it. Reopen the viewer to inspect another layer. Your planner account stays signed in and local captures remain available.

From a Node 24 checkout with dependencies and Chromium installed, run the focused checks after the [isolation setup](plan.md).

```sh
npm run build
node --test --test-concurrency=1 tests/atlas-imagery.test.mjs tests/legend-study.test.mjs tests/browser/atlas-imagery.test.mjs tests/browser/imagery-area-draft.test.mjs tests/browser/property-atlas.test.mjs tests/browser/atlas-annual.test.mjs
```

The imagery journeys use synthetic, routed responses, including split flight days, two satellite scenes on one UTC day, cloud masks, interval-only editions, clipped credit and access loss. They check rendered pixels, keyboard interaction, narrow layouts, map and 3D switching, print and an offline reopen. The [area preview test](../../tests/browser/imagery-area-draft.test.mjs) moves between squares with opposite NDVI changes (+0.500 and −0.500) and checks that an unsuccessful attempt to apply the preview keeps the first selection. These fixtures cannot establish provider coverage, local ground accuracy or physical phone and headset behavior.
