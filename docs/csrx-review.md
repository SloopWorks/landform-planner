# CutSheetRX feature and data review

Reviewed the public CutSheetRX 4.5 application on December 14, 2026. Its help, version notes, controls, geographic adapters and export handlers identify the capabilities below. The Landform baseline is the property atlas, property explorer and terrain Worker before this integration. [CutSheetRX](https://www.senterfarms.com/programs/csrx/)

## Data and display

| Source in CutSheetRX | Use and coverage | Landform baseline |
|---|---|---|
| USGS 3DEP elevation and project index | Numeric bare-earth elevation, coverage and flight information. Coverage and native spacing vary by project. | 3DEP discovery and crop with project metadata, plus NOAA-distributed North Carolina LiDAR in the bundled property. |
| NRCan High Resolution DEM | Canadian bare-earth coverage from the elevation datacube. | Canada used global coverage. |
| National and regional European providers | IGN LiDAR HD in France, Environment Agency composite DTM in England, swissALTI3D in Switzerland, DGM1 in North Rhine-Westphalia, Hesse, Mecklenburg-Western Pomerania, Brandenburg/Berlin and Saxony-Anhalt, Dutch AHN, Flemish DHMV II, Norwegian NHM, Finnish NLS, Czech DMR 5G, Estonian DTM, Styrian ALS DGM, South Tyrol DTM and Navarra MDT. Germany is served by individual state providers. Product names indicate nominal spacing, while project dates and valid coverage vary. | European properties used global coverage. |
| Google GEM-15 v1.1 | Global 15 m satellite-derived terrain, accessed by the reference application through its own proxy. The dataset has CC BY 4.0 attribution requirements. | Copernicus GLO-30/90 surface model fallback. |
| Esri World Imagery, World Transportation, World Boundaries and Places | Visual aerial/satellite mosaic, roads and place labels. | USDA NAIP, NC OneMap and Sentinel-2 imagery, OpenFreeMap street explorer. |
| U.S. Census TIGERweb | County boundaries and county names. | Bundled county parcel outlines serve a different geographic scale. |
| OpenStreetMap Nominatim | Place search. | Photon, coordinates and manual pins. |
| Field terrain derivatives | Gray and color shaded relief, flat elevation color, slope, contours, sun azimuth and altitude, vertical exaggeration, brightness, shadow strength, presets and reset. Users can fit the elevation color scale to the view, set its ends, adjust opacity and blend with imagery. Hover/tap reads elevation. | Hillshade, slope, contours, real aerial drape and configurable 3D relief. |

Provider documentation and adapter links follow. [Canadian adapter](https://www.senterfarms.com/programs/csrx/canada.js), [European adapters](https://www.senterfarms.com/programs/csrx/europe.js), [global adapter](https://www.senterfarms.com/programs/csrx/world.js), [Google GEM-15](https://github.com/google-research/google-research/tree/master/gem_15), [USGS 3DEP](https://apps.nationalmap.gov/3depdem/), [Canadian HRDEM](https://open.canada.ca/data/dataset/0fe65119-e96e-4a57-8bfe-9d9245fba06b), [Esri imagery service](https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer), [Census county service](https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer).

## Field workflows observed

| Workflow | User-visible operations in CutSheetRX | Landform baseline |
|---|---|---|
| Field and profiles | Search, geolocation, elevation probe, draw and edit a field or multipoint profile, distance/slope and elevation graph, add points, undo, CSV. Import a boundary from zipped shapefile, KML/KMZ or GeoJSON, then select the desired field. | Draw or import a GeoJSON single-ring study area. Inspect generated lines and manual terrain-following traces. |
| Surface drainage | Flow paths at three detail levels, color watersheds by outlet and measure contributing acres, edit ditches, dams, culverts or point drains. Set cross section, depths, diameters and risers, reverse ditch direction, report questionable culvert configurations, export drainage. | Terrain-derived keylines and grades. |
| Field grading | Fit a design plane to the field, change slope and heading, draw splits for multiple planes, fit individual or all planes, change cut/fill balance, compare existing and designed contours, estimate earthwork, inspect in 3D, produce report PDF and separate survey/design CSVs. | Elevation profiles and printed field map. |
| Rice levees | Generate curved contour or straight levees at a vertical interval on existing or design ground, smooth or rotate, edit vertices, add/remove levees, mark a well and supply pipe, inspect and export lines. | Keyline families and parallel cultivation guides with different design objectives. |
| Pond and dam | Ring embankment or valley dam. Draw alignment, reverse impounded side, specify depth/freeboard, crest width and sides, compare borrowed soil and reservoir storage, show 3D design and export. | Aerial 3D terrain. |
| Subsurface tile | Parallel, herringbone, targeted and custom systems, field-edge fitting, soil/spacing/coverage controls, manual mains/laterals, exclusion zones and installed tile import. Pick gravity or pumped outlet, change depth/grade, drainage coefficient and installed price. Estimate sizing, cost and optional control structures. Compare drawdown with/without tile, inspect 3D and export. | None of the dedicated subsurface design workflows. |
| Water and 3D | Field-specific 3D models, with precipitation, infiltration and playback in applicable workbenches. The surface-flow view supports localized rainfall, time/speed control and ponding/outflow readouts. | Orbit, zoom, exaggeration and aerial texture on the existing ground. |
| Data interchange | WGS84 shapefile sets and KML packaged together for design line exports, CSV profile and grade points, printable/PDF grading report. | Printable field map, ASCII DEM and GeoJSON outline import. |

The tile soil choices are user-selected scenario inputs. The reference client defines them locally. Its shading comes from calculated relief over elevation and user-selected lighting. Aerial imagery, the numeric terrain grid and modeled designs each have distinct provenance. [CutSheetRX](https://www.senterfarms.com/programs/csrx/)

The optional 3D views add the following controls.

- Surface flow offers field-wide or localized rain, storm duration, infiltration, playback speed, alternate edge drainage assumptions, and a comparison of existing and designed ground. Ground editing includes adding, removing, smoothing or leveling terrain and undoing edits.
- Rice levees support staged pumping, filling and rainfall. The height and placement of spills, breaks and overtopping assumptions change the modeled paddy behavior.
- Pond views animate filling, allow changing the water stage, and show the selected dam section and spill location.
- Tile drainage offers a subsurface cutaway, ground or imagery view, time after a storm, and with/without-system comparison.
- Supported browsers can record a clip. The interface adapts its map controls and panels to a phone, supports system light and dark appearances, and uses location-aware units.

Feature behavior and version-specific 3D controls were checked against the public application and its site-hosted modules. [Surface flow](https://www.senterfarms.com/programs/csrx/flow.js), [levee and grading view](https://www.senterfarms.com/programs/csrx/levee3d.js), [pond view](https://www.senterfarms.com/programs/csrx/pond3d.js), [tile view](https://www.senterfarms.com/programs/csrx/tile3d.js)

## Landform implementation

The updated planner checks 18 Canadian and European regional elevation services, then GEM-15 and Copernicus where regional terrain is unavailable. The available reference layers include ESA WorldCover’s 2021 Sentinel‑2 mosaic, OpenStreetMap roads, USGS geographic names, Census county boundaries, and USGS 2 ft or 5 ft contours. Esri World Imagery opens at the field center in Esri Map Viewer. Photon supplies worldwide place search. [ESA WorldCover](https://esa-worldcover.org/en/data-access) · [TIGERweb](https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer)

Open **Field design** on an atlas property to use the six workbenches. A shared map picker places geometry against the active property. Each workbench draws its result in the atlas and can use the same georeferenced terrain in 3D. The terrain renderer and reference imagery are under **Layers**.

| Workbench | Calculation and output |
|---|---|
| Drainage | A priority flood resolves depressions on a bounded elevation grid. Flow follows a lower neighbor or the flood parent across flats. Flow paths accumulate contributing area. Cells draining into a gap have unknown downstream terrain. Ditches, embankments, pipe connections and surface inlets modify the scenario. Storm playback routes surface storage with user-entered rain and infiltration and estimated inlet capacity. |
| Cut & fill | A least-squares plane or entered slope and heading determines each region's surface. The intercept is solved for the requested cut/fill volume ratio. Splits support independent planes. The report and CSVs include modeled results and sampling information. |
| Levees | Curved contours or straight runs follow the selected vertical interval on existing or graded ground. Users can edit geometry, mark supply infrastructure and explore paddy water storage. |
| Pond | A pool point sets the reference elevation for a connected impoundment. Ring and valley alignments determine the crest and embankment volume. Incomplete coverage is identified in the storage result. |
| Drain tile | Layout, soil assumptions, pipe depth, grades and outlets determine a candidate network. Coverage, estimated flow and installed cost update with edits. The workbench can incorporate existing tile and excluded areas. |
| Field profile | A multipoint path samples the terrain by horizontal distance. The chart, position control, probe and CSV expose ground elevation and local grade. Missing data breaks the profile. |

Field designs use feet internally. The metric display converts dimensions and results at the interface. GIS design packages include geographically located shapefile records, KML and GeoJSON. A dataset without a known geographic transform exports local coordinates in feet. Multiple polygons in a boundary file can be selected individually. A study area uses one exterior ring. Engineering quantities are exploratory estimates based on the displayed field sampling interval, source survey quality, entered dimensions and model assumptions. Verify them against a field survey before construction.
