# Reading a landscape

Select **Explore 3D landscape** in the Plan panel to start with the Transou study. Guests can explore the bundled terrain and completed image review. To load live terrain or prepare a new review, [sign in with an invitation](workspace.md#sign-in-and-manage-your-account) or start the local preview with `npm run dev`.

In **Landscape → Find address**, search by address, enter a latitude and longitude or select a point. Check the pin before loading. Boundary tools let you choose a square from 200 m to 20 km, draw or edit an outline, or use an imported field. Check **Open in 3D Landscape** to go straight to the scene.

The outline defines the study. A pin is a location, and a square around it can cross many property lines. Photon results distinguish addresses from streets and places. **Try US Census address search** submits the query to the [Census Geocoder](https://geocoding.geo.census.gov/geocoder/Geocoding_Services_API.html/), which can return an interpolated street position. The bundled Transou result uses the county address point.

See [terrain derivatives and GIS export](terrain-model.md), [regional geology](geology.md), [source pixel analysis](imagery-fusion.md) and [optional online image review](intelligence.md) for the additional Landscape modes.

## Inspect one place across layers

Click on the map or 3D ground, or use **Inspect** to move the probe. Click the west–east section to move along it. **Trace** displays the section on the terrain. Surface height, ground elevation, grade, and soil refer to different quantities. At 1× exaggeration the heights share a physical scale. Exaggeration changes the terrain relief and leaves building and canopy heights at their modeled size.

| View | Use | Limits |
| --- | --- | --- |
| Property atlas | [Compare water, crop history, climate, wildlife, planting scenarios and AI change](property-atlas.md). | Read the date and study, nearby or regional scope before combining results. |
| Scene | Inspect crowns, buildings, imagery, contours and mapped surface features together. | Crown shapes represent height samples. They cannot be counted as trees. Building heights may be estimated. |
| Cover | Compare classified cover with roads, parking, water and user outlines. | A 10 m pixel can contain many materials. Approximate shares include unknown cells within the study. |
| Subsurface | [Cut the terrain](subsurface.md), inspect soil properties by depth, compare components, import field logs and model a storm. | Survey, field, regional and modeled evidence have different spatial support. |
| Soil | Read the mapped hydrologic group, representative horizons, seasonal water and drainage where available. | Ksat in µm/s describes saturated hydraulic conductivity. Compaction, paving, shallow restrictions and water tables affect infiltration. |
| Water | Set the upstream area threshold, visit crossings, screen flood mapping and change rainfall depth. | Terrain paths can miss culverts, drains, barriers and storage. Gross volume is depth times area before losses. |
| Lines | Set a working field, exclusions, spacing, guide count and equipment clearances. | A candidate requires field checks for grade, trafficability, clearance, safe outlets and turns. |
| LiDAR | Compare the bundled point sample against the bare-earth model. | The point sample is specific to this study. Live elevation coverage does not imply access to classified returns. |
| Veg. index | Inspect the relative difference between near infrared and red intensity at the probe and across the terrain. | Bundled NC study only. Season, shadows and uncalibrated digital values affect this comparison. |
| Landforms | Compare relative elevation at two scales and inspect roughness. | Local and broad comparisons require supported neighborhoods. |
| Wetness | See where a gentler grade or more contributing area raises the wetness index. | Terrain alone cannot establish saturation, drainage or infiltration. |
| Geology | Inspect source maps, age, material and the west–east section. | Regional geologic contacts have uncertain positions. No rock depths are inferred. |
| Online AI | Compare source pixels, surface suggestions and inspection points. | A new review uses a local companion and requires confirmation before sending imagery. |
| Image AI | Run a local cover classifier, compare its suggestions with other sources and inspect possible runoff connections. | Results appear only where imagery and training evidence support a prediction. See the comparison and limitations below. |

Outlines, exclusions and field observations are stored in the current browser for this study geometry. Removing an outline can change the planning area. **Hide all layers** hides the display while preserving edits. **Export field checks** writes WGS84 GeoJSON when a coordinate transform exists and local east/south feet otherwise. Repeated properties on split lines describe totals for the whole line ID. **Save offline** downloads a self-contained HTML study with the elevation grid, overview image, current evidence, model result, notes, outlines and plan settings. The first save requires the hosted app. A downloaded study can be reopened and saved again without a network. It omits address search and additional zoom tiles. The file contains the study location and observations. Share it accordingly.

## How to interpret checks

**Lines.** Red segments intersect a mapped obstacle or clearance buffer. Other items, including coarse cover hazards, are flagged for review. The implement check uses half the implement width. A zero dimension omits that check. Set the working field or explicitly exclude a polygon to recalculate line geometry. A traced obstacle affects the plan boundary when **Also cut out drawn obstacles** is checked. Changing scan bearing and grade in Plan also updates Landscape. Coarse terrain can disable line generation.

### Reading water movement

[Open Water on the example property](https://landform-planner-explorer.patjackson52.workers.dev/#water) or choose **Landscape → Water**. White pulses follow the modeled downstream direction. Wider blue paths represent larger contributing areas. Amber dots mark crossings to check. Lower **Upstream threshold** to show smaller tributaries or raise it to isolate larger channels. A blank result can mean the selected threshold exceeds every modeled catchment.

Use the lower-left play button to pause and resume. The 0.5×, 1× and 2× controls change visual speed only. People with reduced motion enabled start paused. Map and 3D share the playback setting. The field map prints a static overlay.

- **Landscape** routes over filled terrain on a padded grid and clips paths to the study outline. Catchments meeting the grid edge or a gap can omit inflow. Upstream areas along a path overlap. The rainfall example uses a traced parking area, a hard surface or the study outline.
- **Field design → Drainage → Trace flow paths** uses the selected ground surface and interventions. Change **Flow detail** to filter channels. Surface animation skips buried pipe segments, unsampled gaps and potential routes through depressions with stored water. Returning to Water restores the original terrain for comparison.
- **Open drainage scenarios** reveals the rainfall controls. Play or step the storm, then scrub the timeline to inspect a particular minute. Arrows follow the largest modeled outgoing surface transfer per cell during that minute, including reversals, filtered by flow detail. A dry minute clears the arrows. Pausing the storm fixes the simulated minute. Pause the flow animation separately to freeze the direction cues.

The animation does not measure velocity, discharge or channel width. Check outlets, culverts, storage and barriers on site.

**Soil and flood screening.** Read the second member of a dual soil group until adequate drainage is verified. See [NRCS National Engineering Handbook, chapter 7](https://directives.nrcs.usda.gov/sites/default/files2/1712930597/11905.pdf). A missing flood polygon leaves risk unresolved. Consult the [FEMA Map Service Center](https://msc.fema.gov/portal/home) or the local flood authority for effective mapping. The global river layer screens larger rivers. Coastal flooding, storm drains, local runoff and small streams require separate work.

## Image analysis and checks

**Analyze this image** trains a small, seeded random forest in the browser. The bundled example uses the [NC OneMap four-band analysis service](https://services.nconemap.gov/secure/rest/services/Imagery/Orthoimagery_20242027_analysis/ImageServer/info/iteminfo) for red, green, blue and near infrared, independently of the compressed display photo. Its relative greenness index uses the [normalized difference formula](https://www.usgs.gov/landsat-missions/landsat-normalized-difference-vegetation-index) of (NIR − red) / (NIR + red) with missing values for a zero denominator. The two source tiles date to February 2026. Live sites use the georeferenced RGB overview already loaded for the selected terrain. It sends no photo or labels to an AI service. The training grid is limited to 384 pixels on its longest side and respects available image spacing. The model uses color, local contrast at two scales and canopy height when complete. It learns up to five broad classes from drawn examples, mapped surfaces and the interiors of matching WorldCover cells. Each class contributes up to 320 training samples. Very small or uniform sites may lack two supported classes.

A suggestion requires at least 19 of 25 votes and color support. A blank cell carries no prediction. The vote share describes model agreement. When support allows, spatial blocks are held out and sampled by neighborhood to reduce duplication of neighboring pixels. The panel reports the matched suggestions, abstentions and weakly supported classes. The comparison labels can be outdated or wrong. This comparison cannot establish ground accuracy or an improvement over a survey. Trace current examples and rerun after edits. Inspect ambiguous field boundaries, shadows and seasonal crop cover.

**Show image-supported crowns only** filters existing canopy heights at cells where the image model suggests trees. This comparison can reuse the same height data. Possible runoff connections mark up to five separated locations where the modeled flow network crosses suggested built-up cells, ordered by contributing area. Verify pavement and actual drain connections. Image predictions never modify the DEM, soil properties, hydraulic inputs, grading geometry, flood zones or clearance checks.

## Data and coverage

- The bundled 74.75-acre rectangle contains part of a [2016–17 North Carolina Phase Four survey](https://www.fisheries.noaa.gov/inport/item/62362) and [3.125 ft DEM](https://www.fisheries.noaa.gov/inport/item/66487). Its horizontal grid is EPSG:6543, with NAVD88 elevations in US survey feet. A 32,000-point display sample comes from 7,359,313 classified returns in the study. The 10 ft canopy grid uses a 95th-percentile height after requiring at least three tall returns and 25% support. Building outlines approximate clusters of roof-class returns. Seven photo interpretations and three road axes use the 2026 NC OneMap image. The survey, imagery, and soil publication dates differ. [Asset credits](../assets/credits.json)
- The live pipeline uses the planner’s terrain and image providers, including USGS 3DEP and global fallbacks. **Sources & limits** identifies returned evidence, resampling, omissions and credits. Large areas, data gaps, provider outages and request budgets can limit individual layers. A smaller area often resolves more detail.
- [ESA WorldCover 2021](https://esa-worldcover.org/en/data-access) supplies broad coverage classes. [Meta and WRI CHMv2](https://registry.opendata.aws/dataforgood-fb-forestsv2/) supplies modeled height. Both are clipped and resampled under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). [OpenFreeMap](https://openfreemap.org/) vector tiles use [OpenMapTiles](https://openmaptiles.org/) and [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Their coverage of roads, parking, buildings and water varies.
- U.S. study areas can return [SSURGO](https://www.nrcs.usda.gov/resources/data-and-reports/soil-survey-geographic-database-ssurgo) survey units and [FEMA hazard polygons](https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28). Regional fallbacks include [HiHydroSoil v2](https://data.naturalcapitalalliance.stanford.edu/dataset/sts-cdd01bf6db49adf846783f7d47d9ca1186c9b3143df283e9539a2d8969c07ecb) at 250 m, [SoilGrids](https://docs.isric.org/globaldata/soilgrids/SoilGrids_faqs_01.html) center estimates, and the [JRC GloFAS river flood model](https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/README.txt) at about 90 m. The latter shows modeled 1% annual-chance river flooding.
