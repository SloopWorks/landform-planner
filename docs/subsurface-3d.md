# Reading the 3D soil cutaway

Open **Landscape → Subsurface** and choose **3D**. The property outline trims the model. Drag to orbit, use the wheel or pinch to zoom, and press **Home** to fit the current section. To try the saved study, [open Transou in Subsurface](https://landform-planner-explorer.patjackson52.workers.dev/#subsurface).

## Follow the same section on the map and in 3D

1. Start with **Soil** and **Cutaway**. The amber A–B trace follows the land surface. The cyan line on exposed faces follows the selected depth below the local surface.
2. Tap a wall to inspect that location and depth. A tap on the original ground changes location while keeping the depth selected on the slider.
3. Select **Draw A–B** and mark two points on the map. The cut uses the vertical plane through the two points, extending to the property boundary. The linked profile follows the chosen segment. On irregular fields the visible line can break at the boundary.
4. Expand **3D cut & scale**. Choose the side to keep as seen looking from A toward B, or **Whole property** to keep both. Changing sides turns the camera to face the newly exposed surface. A and B can swap screen positions.
5. Adjust **Underground scale** to make thin layers legible. The wider **Depth window** settings let deeper field records fit. Use 1× for both relief and soil thickness to compare physical dimensions directly.

## Three ways to read the terrain

- **Cutaway** preserves the selected ground imagery or relief. Wall colors follow the active property at each representative depth.
- **By depth** removes the same cover thickness everywhere. The exposed surface follows the terrain. For depth indicators such as seasonal water or a rock contact, the plan color gives the indicator depth, while the wall marks its vertical location.
- **Level** cuts at an absolute elevation in the terrain's vertical reference. Lower ground remains visible. The plane can intersect different horizons on the same slope. For instance, a level one foot below the probe cuts through three feet of soil at a point two feet higher. The exposed cut remains horizontal when relief changes. Underground exaggeration applies to the remaining thickness below that cut.

In **Water**, choose **Storm saturation** to see downward pulses where the storm model supplies water to a soil layer at the selected time. Brighter, wider marks indicate more inflow, on a logarithmic scale up to 100 mm/h. Animation speed is illustrative and cannot predict travel time. **Pause motion** keeps the same saturation colors and depth trace. No pulses appear in unmapped intervals or layers receiving no flow. The animation reuses the wall texture and redraws only the exposed faces and guides.

Gray hatching means missing information, including depths beyond the displayed survey. A wider window does not add soil observations. A sharp edge between colors may be the boundary of a survey map unit. Actual soil transitions can be gradual, irregular, or displaced. The dominant component supplies the survey model. Other components can be inspected separately in the panel. A field log appears as a narrow vertical guide through the overburden at its observed location. Only intervals on the retained side and below the exposed surface are visible. See [local contact estimates](contact-model.md) for the limits of modeling between observations.

## Resolution and limitations

The viewer cuts the current terrain triangles in property coordinates. It interpolates aerial coordinates on those same triangles, including on camera refinement, without filling elevation holes. Colored faces use bounded nearest-neighbor samples. The perimeter has 1,024 sample positions shared across its exposed edges. Each position has 128 depth samples, with the first half reserved for the upper 3 m or half the depth window, whichever is shallower. Depth and level views sample a 384 × 384 grid across the terrain frame. Narrow features may disappear at display scale. The probe consults the underlying profile, so a reading can differ from a nearby display pixel at a contact.

The visual cuts are temporary. Existing terrain, grades and design features are unchanged. The cutaway omits engineering solids, planning strokes and above-ground scenery so they cannot float in the removed portion. After a graphics failure, use **Map** and the A–B profile. If the retained side is empty, change sides or move the line across the study area.

## Prior work

The [British Geological Survey urban models](https://www.bgs.ac.uk/geology-projects/urban-geoscience/3d-urban-geology/) connect sections, horizontal slices and point inspection. The planner uses that linked inspection pattern while exposing the limits of its available survey data. [ArcGIS Pro interactive slices](https://pro.arcgis.com/en/pro-app/3.6/help/mapping/exploratory-analysis/interactive-slice.htm) demonstrate reversible hiding of scene geometry and directional plane selection. Here the retained side is tied to the directed A–B line and stays fixed as the camera orbits.

Run `node --test tests/subsurface-3d.test.mjs tests/scene-landscape.test.mjs` for mesh, depth and pick checks. After building, run `node --test tests/browser/subsurface-3d.test.mjs` to check real WebGL rendering, wall taps, view changes and shader fallback.
