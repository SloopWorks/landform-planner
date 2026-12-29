# Propose a grade

1. Open **Edit → Grade** on a fine elevation grid. Set the radius and change in the current display units. A positive change raises ground and a negative value lowers it.
2. Use the curve to check the width and center change for one full pass. This shows the brush shape with an exaggerated vertical scale. Draw one continuous stroke on covered ground. Move back across it to add another pass. Release to see the footprint and choose **Finish**. The line shows where the brush moved. Its band shows the radius of influence.
3. Choose **Apply grade**. Inspect the change range, contours and profiles. Check modeled runoff in **Landscape → Water**. Very small edits may fall between analysis or display samples.
4. **Undo stroke** removes the latest pass group. **Reset terrain** removes every grade stroke. Either action recomputes the working terrain from the original elevation grid.
5. Save the property to share it. Other members and paired headsets see the new surface when they reopen that revision. **Save offline** also keeps the original grid and proposals for later revision in the downloaded study.

A grade applies across the property. Showing or hiding a project layer changes the marks in view and leaves the ground alone. Changing the outline requires first clearing the proposal. The original survey remains intact. The separate **Field design → Drainage → Shape terrain** tools modify the field calculation on top of this working surface. Avoid applying one proposal twice.

Applying a grade closes the live imagery session. The original survey keeps its eligible overview. Undo restores the survey without reopening provider access. [Save a sharper view](workspace.md#save-a-sharper-view-for-quest) before grading if the project needs that extra detail.

A proposal is a planning scenario. Soil evidence, imagery and observed water levels are unchanged. Inspect reduced-resolution flow, grades and quantities on site before making decisions. Proposed heights are unsuitable for registration or field alignment. Field AR supports preview and tabletop, with camera alignment disabled. Applying or undoing a grade closes private Site model imports. Reopen those files on original terrain to compare against a surveyed reference.

## Model and limits

The optional `gradeStrokes` array in a version 1 snapshot stores local east and south point pairs, radius and signed change per pass, all in feet. For example, a stroke on a synthetic fine grid can be represented by the following entry.

```json
{"points":[[30,50],[90,50],[30,50]],"radius":12,"delta":0.5}
```

The brush integrates a smooth radial weight along each segment. One straight pass through the center adds the chosen change. Contributions taper toward the edge and fall to zero outside the radius. Short strokes apply a fraction of a full pass. Reversals and overlapping strokes accumulate independently of the number of pointer events.

- Use a radius from 5 to 200 feet, at least twice the grid spacing rounded up to a whole foot. Each pass changes elevation by 0.05 to 5 feet in either direction. The total change at a cell must remain within 20 feet of the source.
- A proposal admits up to 32 strokes with 2 to 256 points each. The sum of the radius-expanded segment rectangles has a 24 million cell processing budget. Smaller brushes and shorter paths reduce work on high-resolution surveys.
- Brush paths must stay within the outline without crossing missing elevations. Only valid cell centers inside the outline can change. The same interpolation and no-data rules apply to the original and working grids.
- The browser rebuilds the working grid locally, invalidates terrain-dependent analyses and creates the portable scene from that surface. The Worker stores the source snapshot and scene at the same revision. No additional elevation service, remote computation or paid AI is involved.

Portable v1 scenes carry `proposedGrade` as a boolean. The Worker checks it against the snapshot's grade strokes and supplies it for older writers. A proposed surface cannot have `fieldEligible` set to true. The original survey keeps its native samples and offsets. The browser uses a separate double-precision working grid for the proposal.

Run `node --test tests/grade.test.mjs`, then build and run `LANDFORM_OFFLINE_BROWSER=1 node --test tests/browser/grade.test.mjs`. Verify field alignment separately on physical hardware after returning to original terrain.
