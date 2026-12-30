# Read a layer legend

Open **Legend & sources** on the map or 3D terrain. Each active layer has a heading. Collapse a group to keep the ones you want together. The key stays open when you change the layer controls. Focus the scroll area for keyboard scrolling, or press Escape to return to the legend button. The field sheet expands the keys for its printed map.

Read a sample in the context of its heading. Blue can mean mapped water, simulated depth, or proposed fill. Swatches show the source colors. Opacity, overlapping surfaces, shadows and 3D lighting change what you see. To check an ambiguous color, hide the layers above it and use the probe or the source record. Missing measurements remain unknown. On transparent layers the map underneath shows through.

- On a live Map or 3D view, check the image label and credit. Open [**Layers → Imagery choices**](imagery-phase-2/controls.md) and tap the map or choose **Inspect map center** to check the contributor, date and available quality flags. A tile date can leave the local flight day unknown. A mixed view can show coarser or older coverage through gaps in a preferred image. When you choose an exact day, terrain shows through gaps in that day’s coverage. Sentinel-2 gaps can mean cloud, shadow, snow, invalid pixels or missing coverage.
- In the [Property atlas](property-atlas.md#compare-two-dates), **Left** identifies the pinned frame. Each visible side has its own key. Moving **Divider** to an endpoint removes the hidden side from the key. Other enabled layers keep their own groups. The short preview in the atlas can omit classes.
- In **Fields → Study imagery**, **Footprints** traces contributors in turquoise. **Quality** marks gaps with diagonal stripes and fallback within the selected date or edition with dots. A dashed comparison boundary previews the area. A solid one marks the applied area. Zero opacity hides the image keys and map credits. You can still read both sides at the probe.
- In [Field AR](field-ar.md), open **Layers**. Choose one ground tint and any available line and point groups. In [Spatial AR](field-ar-xr.md), open **Legend** after placement, then choose **Pin legend**. Use **More** and **Previous**. The key updates when you change the visible groups.
- On [native Quest](quest.md#read-the-tabletop-legend), use **Legend** on the strip to toggle the floating key or **Layers → Legend** to browse inside the menu. On a topic page, **Details** opens the individual layer key and source note.

The **Field map** builds a separate key from the layers it can print. Choose US Letter in portrait orientation. Extra legend entries can move the field checks, source credits and warning to a second page. Check the full print preview before leaving for the field. With aerial imagery on, the sheet uses the permitted original overview when available. If a correction leaves the original for visual reference only, the sheet shows relief and explains the omission. Check the overview attribution under **Terrain & data quality** on live studies and the Transou sheet. Transou credits NC OneMap. Its 2026 tile labels leave the exposure day unverified. The printed key omits the temporary image, its dates, masks and comparison area. [Live Atlas exclusions](data-foundation.md#retention-and-recovery) also apply to print.

Both immersive clients let you move and resize the floating key independently. Pin it while comparing the colors with the map. The key steps aside when the menu opens. The pin choice and layout stay local.

## Color and value inventory

These are the planner's display rules. The studies, dates and source coverage vary. Numeric bands below include their lower edge unless marked otherwise. End colors on a continuous scale can represent a range of values beyond the display limits.

| Layer | How to read it |
| --- | --- |
| Aerial, reference maps, shaded relief | Photographs and publisher-rendered maps retain the source's colors. Hillshade brightness shows terrain shape. Compare the working grid with the Map shading pitch or 3D mesh target. Finer temporary heights change the view only. In 3D, relief also mixes green and tan across the mesh elevation range. Read contour intervals and heights in the selected display units. A striped gap or missing mesh indicates absent elevation. |
| Slope | Rise per 100 horizontal units. Below 5% the base shows through. Missing neighboring heights can also leave the base untinted. The 2D tints are gold `#e6b852` from 5 to <12%, orange `#bf7731` from 12 to <25%, and rust `#aa5230` at 25% and above. The lit mesh uses its own tints at the same breaks. Field shaded slope adds a green band below 5%. |
| Field elevation and relief | Five colors from blue-green through tan to brown track the chosen low and high elevations. The key follows brightness, opacity and changes to the range. Grayscale uses lighting alone. |
| Landforms | Relative relief classes run from valley bottom, lower slope and hollow through nearly level and open slope to local rise, upper slope and ridge. Each category present has a swatch. |
| Terrain wetness index | Brown below 4, sand from 4, pale teal from 6, blue from 8, dark blue at 10 and above. This dimensionless terrain index suggests accumulation. Actual soil moisture and water depth remain unknown. |
| Relative greenness | The [NC four-band view](imagery-phase-2/nc-analysis.md) uses uncalibrated red and near-infrared values. Violet below zero, tan from 0, then three greens starting at 0.2, 0.4 and 0.6. Undefined ratios are transparent. The [HLS greenness map](imagery-phase-2/indices.md) has its own NDVI scale. |
| LiDAR and canopy | Point colors distinguish ground, vegetation, buildings, other returns and source-specific classes. The 2D canopy tint begins at 10 ft for LiDAR or 5 m for the mapped model. Green `#477848` changes to dark green `#204639` above 60 ft. In 3D, crowns represent clusters and vary in size with height. Blue-gray roofs use estimated heights and cream roofs use reported heights. |
| Cover and image review | The key uses classes present in the grid. ESA WorldCover 2021 code 80 means permanent water. A single-image interpretation says open water. Photo annotations, mapped roads, parking, water, flood screening, user observations, review outlines and numbered checks keep their own labels. |
| Soil drainage | A (gold), B (green), C (orange) and D (purple) indicate increasing runoff potential for thoroughly wet soil. Blue dual groups give drained / undrained conditions. Gray marks an unknown group. Field infiltration needs verification. See the [USDA NRCS hydrologic soil groups chapter](https://directives.nrcs.usda.gov/sites/default/files2/1720460843/Chapter%207%20-%20Hydrologic%20Soil%20Groups.pdf). |
| Geology, sections and wells | Geologic units use the source names. Boundaries are approximate. The [subsurface](subsurface.md) scale follows the property and slice. The [well](groundwater.md) inset, selected well, casing, reported bore depth and selected water reading use separate symbols. The shaft scale indicates vertical exaggeration. |
| Atlas grids and vectors | Each displayed frame supplies its own class names or **inclusive upper** limits (≤), units, date and evidence type. Color may repeat. Imported points, lines and polygons follow the feature style. Regional summaries without map geometry have no map scale. Mapped channels are cyan and routing connectors are violet, dashed on the main map. [USGS describes the flowline types](https://www.usgs.gov/ngp-standards-and-specifications/3d-hydrography-program-3dhpall-flowline). |
| Plans and annotations | Line style and point shape separate boundary, parcels, contours, candidate keylines and valley breaks, guides, graded lines, scan grids, manual traces, field checks, planting proposals and shared paths or pins. Project colors follow the current participants and annotations. On the map, a flag marks a saved point and a plain dot identifies a live pointer. The 3D view uses pins. Project paths include closed circle and rectangle outlines. |
| Drainage and storm | Check the heading for study routing across filled terrain, field routes after interventions or simulated transfers at the selected storm minute. Width represents relative contributing area. White pulses show direction. Neither speed nor discharge can be read from them. Seven colors repeat across modeled outlet groups. Gray marks an unknown outlet at a terrain gap. |
| Depth and ponding | Potential ponding uses depression depth greater than 0.1 ft to the modeled spill level. Simulated surface water appears above 0.00005 ft. Blue opacity increases with the square root of depth and saturates near 3.40 in. Pond colors distinguish embankment over 0.1 ft above grade from pool extent at a given level. The pool color alone gives no depth. |
| Grading and irrigation | Brown indicates cut and blue indicates fill. Zero is pale blue and both ends saturate at about 3.09 ft magnitude. Paddy depth shows above 0.001 ft and saturates at 1.25 ft. Tile recovery shows the fraction of storm water remaining above 0.1% through 100%. Design routes, structures, outlets and modeled water surfaces have separate keys. |

The [North Carolina Phase Four LiDAR metadata](https://www.fisheries.noaa.gov/inport/item/62362) identifies class 13 as state-maintained road and gives vegetation ranges of 0.5–3, 3–10 and 10–220 ft. These labels require that survey's source identity. Other surveys retain a generic class 13 label. The legend does not alter source coordinates, vertical datum or units. Check the study's source, coverage, date and license before field use or redistribution.

### Soil color breaks

The first color covers values below the first break. Each subsequent color starts at the listed break. Texture has named classes. Unknown and out-of-layer samples have a separate symbol. Representative profiles, logged contacts and simulated storage carry different evidence notes.

| Property | Breaks |
| --- | --- |
| Clay (%) | 10, 20, 35, 45, 60 |
| Sand or silt (%) | 10, 25, 40, 55, 75 |
| Saturated conductivity (µm/s) | 0.1, 1, 4, 10, 30 |
| Available water (cm/cm) | 0.05, 0.08, 0.12, 0.16, 0.20 |
| Organic matter (%) | 0.25, 0.5, 1, 2, 4 |
| Rock fragments (%) | 1, 5, 15, 35, 60 |
| pH | 4.5, 5, 5.5, 6.5, 7.5 |
| Bulk density (g/cm³) | 1, 1.2, 1.4, 1.6, 1.8 |
| Seasonal water depth (cm) | 15, 30, 60, 100, 150 |
| Shallowest rock in unit or logged weathered rock (cm) | 25, 50, 75, 100, 150 |
| Logged hard rock (cm) | 50, 100, 150, 200, 500 |
| Simulated storm saturation (%) | 20, 40, 60, 80, 95 |

## What the tabletop clients share

Field AR and WebXR read the geometry built by `landscape/ar-layers.ts`. The exported scene comes from that same extraction after privacy filtering and size limits. A saved path or pin can override the layer's default color. The clients group symbols by shape and actual color, keeping the feature names available for inspection.

The two runtimes share `shared/legend-symbols.json`. Each rule identifies a layer, line or point, optional specific color and meaning. A specific color takes precedence over `*`. For example, the same gold can identify a keyline or its valley keypoint. On a runoff line, pale blue indicates an incomplete catchment. Both clients test every rule. Field AR imports the file and the Quest build compiles it into a table. Existing saves work offline. This table contains no study data and adds no project fields.

Rendering and visibility stay with each client. Browser controls render HTML and WebXR draws its own menu. Quest uses C++ for scene state and the Android panel for text and symbols. Its key reflects the saved vectors, available model geometry and the current session. The browser's analytical rasters do not travel with the saved scene. Native terrain relief uses lighting on a uniform tint. Read ground elevation by selecting a point.

## Adding a layer

1. Keep the color function, breakpoints, units and visibility decision with the renderer. Expose a short presentation model from the relevant provider in `landscape/legend-study*.ts`, `field-workspace.js` or `landscape/legend.ts`. Use the current drawing pass, including hidden objects, clipping, zero opacity, time and fallback imagery. Avoid sampling composited pixels.
2. Return a `LegendSection` with a stable unique ID and a title. Use labeled items for classes, lines, dashes, points or gaps. For continuous quantities supply ordered stops with fractional positions, including saturation limits. Use notes for data quality and interpretation. Pair color with text and shape following [W3C guidance on use of color](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html).
3. Let `renderLegend` update the map and field sheet. It inserts labels as text and preserves open groups through redraws. Keep grids and observations outside the model. Cache class scans by immutable grid identity. Refresh when layers or data change, outside camera and animation loops.
4. Supply the isolated surface key to Field AR. Build spatial samples from retained paths and pins after the geometry budget is applied. Register any shared spatial meaning in `shared/legend-symbols.json`. Native Quest uses scene-local symbols in `Legend.hpp`. No legend metadata needs to travel through a project, permission request or account.
5. Exercise class boundaries, missing data and simultaneous layers. After building, run `node --test tests/legend-study.test.mjs tests/browser/{layer-legend,legend-field,field-ar}.test.mjs`, the offline AR suite and the [Quest checks](quest.md#build-and-verify) for the affected views.
