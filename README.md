# Landform Planner

Explore the bundled Transou study in 2D and 3D. To load live terrain, [sign in with an invitation](docs/workspace.md#sign-in-and-manage-your-account) or [run the local preview](#run-the-cloudflare-preview). Search by address or GPS coordinates and outline the study area on the map.

Browse the [design studies and interactive explorations](explorations/README.md). The bundled public study includes real geographic data. Keep private project exports, field notes and credentials outside the repository.

Open [Site model](docs/site-model.md) from Plan, Landscape or Property atlas to compare terrain, imagery and study overlays from the same viewpoint. Use **Photos & video** to open a private 3D view or work with the [local reconstruction lab](explorations/site-reconstruction/README.md). Review camera coverage, follow the capture guide and inspect the result on a tabletop, in a supported XR browser or on [Quest](docs/quest.md#open-a-private-site-model). Captures stay out of shared projects and saved studies. Comparing a capture with terrain requires a separate location-bearing file and a verified survey reference.

The [property foundation](docs/property-foundation.md) connects layers, dates, survey coordinates, source coverage, modeled runoff and shared ground marks across devices. Open a [private Gaussian scene](docs/gaussian.md) at a camera stop or inspect it from above. Use the [visit map](docs/site-model.md#compare-visits) to compare local coverage and switch viewpoints. With a matching private survey file, the browser can overlay runoff inside the control area.

In **Site model → Photos & video**, open a local `.lfgauss` and choose [**Cameras → Explore**](docs/gaussian.md#explore-a-generated-view). Move with the screen controls or **W A S D**, drag to look and press **Home** to return to the selected camera.

On a referenced study, [match a building corner](docs/landmarks.md) across the map and saved camera views. Compare a local orthophoto or [preview a patio](docs/site-model.md#preview-a-patio) on the existing terrain. Only the reviewed outline and label can be shared with a project.

## Public deployment

Open the [free sample](https://landform-planner-explorer.patjackson52.workers.dev/), [visit the product page](https://sloopworks.com/landform/) or [join the beta waitlist](https://sloopworks.com/landform/#waitlist). Guests can inspect the bundled data and a completed image review without contacting live providers or using AI credits.

[Watch the full video tour](https://landform-planner-explorer.patjackson52.workers.dev/tour/) (1:05) or the [vertical mobile tour](https://landform-planner-explorer.patjackson52.workers.dev/tour/#mobile) (0:30). Both videos have chapter navigation and downloadable MP4s. The planner links to the videos from **Info** and loads no media during map use.

## Edit and inspect the map

Choose **Edit** or click open ground in **Plan** to read elevation and local slope. Flag a location, draw a line, sketch freehand or preview a circle or rectangle. Give the mark a title, add [notes, photos or videos](docs/workspace.md#notes-photos-and-videos) and choose a project layer. Open a mark to play video or expand a photo directly in the planner. Switch layers independently in **Edit** or **Layers**. Each saved property opens with all of its project layers visible.

Use [**Edit → Capture**](docs/workspace.md#capture-a-field-observation) for a field photo or a short video. Review optional GPS and camera direction before sharing a mark. Collect overlapping photos in a private model batch for the [local reconstruction lab](explorations/site-reconstruction/README.md).

Use [**Edit → Grade**](docs/grade.md) on fine terrain to raise or lower a proposed surface. Review the footprint, apply the brush and compare contours, profiles and drainage. Undo returns to the previous proposal. The original survey remains available.

## Projects and native Quest

Invited users can [sign in](https://landform-planner-explorer.patjackson52.workers.dev/#workspace) with an email code or an enabled Google, Apple or GitHub account. To use a different address or Apple’s Hide My Email, sign in with your invitation first and connect the account in **Projects → Profile**. Search other locations, retrieve live data and use **Projects** to save properties and share pins and paths with other beta members. See [Projects and headset pairing](docs/workspace.md). A waitlist confirmation never authorizes the planner.

The [native Quest 3 and 3S app](docs/quest.md) uses OpenXR, Touch or hand input and local rendering. Use the first-run tour or open **Guide** any time. Explore [an aerial tabletop with 3D canopy and buildings](docs/quest-previews/pine-ridge.png), switch between passthrough and VR in place, enter a full-scale view or align eligible survey geometry to two known physical marks. **Ask** supports on-device voice commands with tap or pinch alternatives. Field placement is advisory. Check an independent control mark.

Read the [platform plan](docs/platform-plan.md) for code sharing, [service and privacy guide](docs/project-service.md) for setup, and [AGENTS.md](AGENTS.md) for development conventions. The [land steward](.codex/agents/land-steward.toml) reviews sources, uncertainty and land-use decisions.

### Review a property together

Open a saved property, choose **Projects → Join session → Open tabletop** and select **Present**. A [paired Quest](docs/quest.md#work-together) or another browser can follow the view, point to a feature or take the next turn. Use **Project layers** to compare proposals. Select a shared mark to read the formatted note and open an uploaded photo on either table. Study also plays attached video. On the native Quest app, **View → VR · studio** switches to VR without leaving the session. [Live tabletop guide](docs/workspace.md#present-a-tabletop)

## Field AR

[Try Field AR](https://landform-planner-explorer.patjackson52.workers.dev/#ar) or open **AR** beside Map and 3D on your own study. Preview the terrain and passes without a camera, align the rear camera to two known flags, or try a tabletop or full-scale model on a compatible WebXR device. See [the field guide](docs/field-ar.md) for placement, layers, privacy and accuracy limits.

On [Quest](docs/quest.md) and [Spatial AR](docs/field-ar-xr.md) tabletops, hold two pinches. Push both hands forward to move the table away or pull them toward you to bring it closer. Turn and spread your hands at the same time to rotate and zoom. Select a highlighted line or pin for details, then select another to compare without closing the panel. Choose **Pin legend** to keep a movable key beside the study. The device remembers your [panel layout](docs/decisions/002-immersive-panel-layouts.md).

## Property atlas

The [public geographic data catalog](explorations/data-sources/catalog/README.md) covers US, global and regional sources for research, with a [state and territory directory](explorations/data-sources/catalog/jurisdictions.csv). The atlas guide below describes the sources available inside the planner.

[Open the property atlas](https://landform-planner-explorer.patjackson52.workers.dev/#atlas) to compare mapped ponds and channels with modeled runoff, swipe between field years, send an estimated storm to the soil model, explore regional wildlife reports, propose tree corridors or inspect satellite change. Use **Property atlas** in the plan or landscape panel for your own outline.

The [field guide](docs/property-atlas.md) documents all 42 sources, the 33 prepared results for Transou, which products support live lookups, [local imports](docs/atlas-import.md), regional evidence and [optional AI review](docs/intelligence.md). Use **Save offline** to keep a private copy of your data and analysis.

### Check the dates before planning a field visit

Open **Info → Terrain & data quality** for survey tiles and aerial sources. In a live study, **Layers → Imagery choices** lets you choose the finest loaded detail, the most recent clear view or scientific analysis. Choose a date, flight or season and tap the map to inspect the source at that point. A selected day can have gaps. **Best available coverage** removes the filter. **Original overview** restores the image used for print and eligible saves. Zooming changes the view while the analytical grid stays fixed.

**Why this image?** lists alternatives, exclusions and search limits. **Review lookup** names the recipient and describes the area sent. Aerial previews and Sentinel searches use the original survey frame, including padding, even after you shrink the outline. Invited users can search regional aerial imagery, USGS and USDA NAIP, and Sentinel-2 where eligible. Choose a regional service and press its **Search** button to share the displayed area. NC OneMap four-band screening requires its own search. Native HLS comparisons require the local preview. The bundled NC OneMap study works without a live lookup. For a visual comparison, choose **Property atlas → Fields → Study imagery**. The timeline can also compare annual land cover. See [how to inspect imagery](docs/imagery-phase-2/controls.md) and [when change can be measured](docs/geographic-comparison.md).

## Groundwater

[Open Groundwater](https://landform-planner-explorer.patjackson52.workers.dev/#groundwater) or choose **Landscape → Groundwater**. Compare USGS well depths and dated water levels, inspect the regional aquifer map, or add a sourced field record at the probe. The vicinity map shows seven nearby wells. None lies inside the Transou outline, so the sample has no 3D well markers. With live terrain access, choose **Preview 3D wells in Wake County → Load property terrain** to try a site with 3D markers. The [groundwater guide](docs/groundwater.md) covers the state indexes, local records and exports. The [well](docs/groundwater-wells.md) and [aquifer](docs/groundwater-aquifers.md) references explain position accuracy, map scale and source limits.

## Subsurface Explorer

[Explore below ground](https://landform-planner-explorer.patjackson52.workers.dev/#subsurface) or select **Landscape → Subsurface** for any study. Move the depth slider, draw a cut line, compare soils, or follow a storm down a representative profile. **Logs & wells** keeps dated field observations, estimated rock contacts and regional records distinct. [Guide and data limits](docs/subsurface.md)

## Landscape analysis

To check a narrow feature, turn on **Hillshade**, zoom in and open **Landscape**. Put the probe on the feature, expand **Elevation source & limits** and step along the west–east section with the arrow keys. A missing reading leaves a break. Check the [working grid, survey and display limits](docs/terrain-model.md#read-a-section) before taking measurements to the field.

Choose **Explore 3D landscape** for the bundled LiDAR study. With live terrain access, use **Landscape → Find address** to open another study with terrain, canopy, buildings, soil, drainage and optional on-device image analysis. [Landscape guide, source coverage and interpretation](docs/landscape.md)

[Open Water on the example study](https://landform-planner-explorer.patjackson52.workers.dev/#water) or choose **Landscape → Water → Follow water in 3D** in a local build. Tap a channel on the tabletop, scrub the ground profile, compare contributing catchments and step along the route in **First person**. The [water guide](docs/landscape.md#follow-a-route) explains the colors, missing data and how to open a storm minute in **Field design → Drainage → Flow tabletop & VR**. Motion shows modeled direction. The storm timeline controls simulation time independently.

In [Field AR](docs/field-ar.md), choose **Layers → Water → Inspect runoff**. On [Quest](docs/quest.md#follow-the-runoff), open **Layers → Water only** to inspect a saved reach. Verify culverts, ponding and outlets in the field.

[Explore a completed Codex review in 3D](https://landform-planner-explorer.patjackson52.workers.dev/#online). Compare the original pixels with suggested cover, follow the numbered field checks, then move between **Landforms**, **Wetness**, **Soil** and **Geology** at the same point. To run a new review, sign in with an invitation or use the local preview, then start the [review companion](docs/intelligence.md#run-a-new-review) on your computer.

Use **Export GIS grids** to get a ZIP of [terrain derivatives](docs/terrain-model.md) and available model results. GeoTIFFs retain the original projected frame where available. Field check GeoJSON uses WGS84 for registered studies.

## Run the Cloudflare preview

Use Node.js 24 for the typed modules and tests.

```sh
npm ci
npm run dev
```

Open [http://127.0.0.1:8789/](http://127.0.0.1:8789/). This loopback preview enables live terrain without an account. Private projects still require sign-in and permission. Select **Explore properties**. Try `36.16849, -80.36104` for a U.S. bare-earth terrain example or `-33.5730, 150.7010` for the global overview. A bare `index.html` file still opens the bundled example and accepts local elevation imports.

Run `npm run typecheck` and `npm test` for the model, data and export checks. Install Playwright Chromium with `npx playwright install chromium`, then run `npm run test:browser` for the browser journeys. Both test commands build the app first. Use `LANDFORM_OFFLINE_BROWSER=1 npm test` to include saving, reopening, editing and re-exporting a study offline. Run `npm run check:cloudflare` for a deployment dry run. [Field verification results](docs/field-verification-2026-12-15.md)

## Map workspace

Use **Plan**, **Edit**, **Landscape**, **Field design** and **Info** alongside the terrain. **Line profile** displays the selected line below the desktop map or in the mobile panel. **Focus map** expands the terrain view. The mouse wheel and touch pinch zoom about the pointer or gesture, and **Fit study area** returns to the outline. The field tools preview valid changes as you edit. [Workspace evaluation and GIS references](docs/map-workspace.md)

Open **Legend & sources** to read the colors, symbols, units and value ranges for the layers on screen. Keep it open while changing layers or comparing dates. See [the layer guide](docs/layer-legends.md) for map, print, Field AR and tabletop views.

Open **Layers → Hide all layers** to clear the map, including the field design, imagery, shading and separately sourced reference contours. Enabled reference maps also appear by name in the main Layers panel. In 3D, clearing the layers leaves a plain mesh that you can still orbit. You can then turn on individual layers. An explicit base-surface choice carries between the map, 3D and the field map preview.

Choose **Display units** in Layers or Field design to change the map scale, elevations, contours, field inputs, profiles and printed maps together. Georeferenced GIS exports retain WGS84 coordinates. Elevation and distance columns carry their measurement units in the header.

In the property explorer, **Terrain preview** shades the regional elevation mosaic. **Check survey at center** reports the point measurement, source and vertical reference where available. After a reload, the atlas reopens a previously loaded live field by requesting its source data again. New map interaction takes precedence over an in-progress restore.

In **Field design → Cut & fill**, open the grading report to print four landscape maps. The existing and design pages share an elevation scale. The earthwork and stake pages use positive fill and negative cut. Match a stake by its point ID in the design CSV. The general **Field map** remains available in the top toolbar.

The explorer draws its streets from vector tiles. The atlas computes contours, candidate keylines and scan lines locally from numerical elevation samples. Aerial photographs and several optional reference maps are raster images. The 3D view textures a local WebGL mesh with the registered aerial and can refine the terrain and imagery independently as the camera zooms.

### Scenario playback

In **Field design**, start a drainage storm or pond filling preview, select **Rain** or **Pump** in the levee water controls, or open **After a storm** in the tile drainage tool. A timeline below the map shows elapsed and total simulated time in both 2D and 3D. Drag the slider to inspect any modeled step, or use the arrow keys to step and Home or End to jump. Scrubbing pauses playback. Leaving the scenario hides the controls.

A drainage storm ends rainfall at the entered duration and continues routing water for six hours. Pond filling uses the sampled basin shape and an assumed constant net inflow. Set the time to full pool to change that assumption. Levee rain and pumping update the mapped paddy levels. Tile recovery estimates the water table across the field using distance to each feasible pipe. The workbench reports field averages with and without tile drainage. X-ray shows pipe inverts and the modeled water table at the selected time.

Drain-tile coverage, required discharge and installed cost use runs connected to a modeled outlet that meet the design depth, grade and capacity limits. Rejected alignments can be reviewed on the map. The GIS describes individual sized runs and their outlet. Levee edits follow each alignment when the layout changes. The pond workbench traces the lowest modeled escape path and exports the reaches that need embankment.

To run the playback journeys in Chromium, run `npx playwright install chromium` after `npm ci`, then `npm run test:playback`. They use the bundled example property. Set `LANDFORM_URL` to exercise a local preview or deployed release.

## Line editor and property grid

Choose **Trace line** to place a start anywhere on covered ground. **Level** follows the elevation of the start at a fixed 0%. **Set a target grade** switches to **Graded** and accepts a rise or fall between −3% and +3%, before or after placing the start. The grade is measured outward on each leg. For a destination trace, place the start and then the destination. The profile shows how closely the sampled ground follows the requested grade.

In the property inventory, **Trace from this keypoint** opens a manual trace at the selected candidate keypoint. The property-wide **Scenario grade** applies to all detected candidates. At zero, the level candidates remain visible. Parallel guides can cross contours and have their own sampled grade. Coarse elevation supports scan transects and profiles. Candidate detection and detailed grade tracing require fine bare-earth terrain.

## Terrain, imagery and place search

Zoom in on the 3D terrain to refine the visible ground mesh. Shift-drag, use Control with the arrow keys, or pan with two fingers to move the detail window. Home or **Reset 3D camera** restores the overview. With **Aerial** selected, the browser also fetches higher-resolution imagery for that window when the underlying source has finer pixels. The 2D map uses the same registered imagery when its **Aerial imagery** layer is enabled. Contour placement and ground heights respect gaps in the survey. The property report, line planning and earthwork calculations use the loaded study grid.

The bundled Transou property uses the original 3.125-foot elevation grid and a 0.5-foot NC OneMap image pyramid. The overview and detail tiles use the same 2026 orthophoto records. Their exact flight day is unknown. Run the app through the Worker preview to use these tiles locally. Opening the HTML file directly provides the bundled overview and native elevation. The live map and 3D view can combine as many as four registered windows into a 2,048-pixel view. A missing fine tile can retain a coarser eligible neighbor. A different date cannot fill a single-day view. [NC imagery credits](assets/credits.json)

[Compare the original and sharper Quest demo](https://landform-planner-explorer.patjackson52.workers.dev/docs/quest-previews/compare.html). The browser reports zoomed image sampling and marks mixed detail. Eligible live projects can request a sharper full-frame image when saving. Read [how imagery gaps, dates and model estimates are handled](docs/imagery-fusion.md).

Run `npm run test:terrain-detail` after installing Playwright Chromium to verify the camera, aerial registration, no-data handling and map transitions. Set `LANDFORM_URL` to run the atlas journeys against a served build.

- **United States.** [USGS 3DEP](https://www.usgs.gov/3d-elevation-program/about-3dep-products-services) supplies numeric elevation. For imagery the planner starts with [USDA NAIP via USGS](https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer) and can inspect finer tiles on the same service. A tile date alone cannot establish a flight day. Additional sources including [USDA FPAC](https://apps.geo.fpac.usda.gov/geo-imagery/rest/services/naip/conus_naip/ImageServer) and eligible state orthophotos require a separate reviewed lookup. In North Carolina the map can check flight footprints and the [four-band option](docs/imagery-phase-2/nc-analysis.md) supports relative greenness. See the [delivery decisions](explorations/data-sources/catalog/imagery-deliveries.csv).
- **Canada and Europe.** The atlas samples official high-resolution digital terrain models in Canada, mainland France and Corsica, England, Switzerland, the Netherlands, Flanders, Norway, Finland, Czechia, Estonia, Styria, South Tyrol, Navarra, and the German states of North Rhine-Westphalia, Hesse, Mecklenburg-Western Pomerania, Brandenburg/Berlin and Saxony-Anhalt. These services returned georeferenced elevation in sample fields across all 18 service areas. Coverage can stop at a survey boundary. Canadian survey entries describe catalog projects intersecting the field center. Swiss years refer to the selected tiles. National and regional coverage checks use Natural Earth boundaries, and missing raster cells remain missing. Each entry in the source catalog records the publisher and credit. [Source catalog](field-data.mjs) · [NRCan HRDEM](https://natural-resources.canada.ca/maps-tools-publications/satellite-elevation-air-photos/national-elevation-data-strategy) · [swissALTI3D](https://www.swisstopo.admin.ch/en/height-model-swissalti3d) · [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/)
- **Global terrain and imagery.** The atlas checks Google GEM-15 v1.1, an experimental 15 m model of bare-earth elevation, then the Copernicus 30 m and 90 m surface models. Coarse terrain supports reconnaissance. Automatic candidates and manual grade tracing require documented bare-earth elevation with native and delivered spacing at or below 3 m. The [Sentinel-2 search](docs/imagery-phase-2/sentinel.md) can check up to twelve scenes, subject to time, transfer and memory limits. The display masks cloud, missing and uncertain samples and can combine dates. Quality flags cannot rule out every atmospheric effect. [Google GEM-15, CC BY 4.0](https://developers.google.com/earth-engine/datasets/catalog/projects_climate-and-sustainability_assets_gem-15_v1_1) · [Copernicus DEM](https://registry.opendata.aws/copernicus-dem/) · [Sentinel-2](https://github.com/Element84/earth-search/blob/main/docs/collections/sentinel-2-l2a.md)
- **Reference layers.** The 2D and 3D maps share the same georeferenced layers. ESA WorldCover provides its 2021 Sentinel-2 annual true-color mosaic at approximately 10 m. The OSM/terrestris road overlay works worldwide. USGS geographic names, Census TIGERweb county boundaries and USGS 2 ft or 5 ft rendered contour maps cover the United States. Map features and labels vary with coverage and map scale. The layer controls show publisher credits. Esri World Imagery opens in its own viewer. [ESA WorldCover terms and attribution](https://esa-worldcover.org/en/data-access) · [terrestris WMS](https://terrestris.de/en/products/free-osm-wms/) · [OpenStreetMap attribution](https://www.openstreetmap.org/copyright) · [USGS geographic names](https://www.usgs.gov/tools/geographic-names-information-system-gnis) · [Census TIGERweb](https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer) · [3DEP map service](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer) · [Esri terms](https://www.esri.com/content/dam/arcgisonline/docs/tou_summary.pdf)
- **Place search.** The explorer uses OpenFreeMap streets and Photon for worldwide address and place search using OpenStreetMap data. A submitted query passes the Worker rate limit before the browser contacts the provider. Recent matches are reused for the session. The optional US Census button submits the address to the [Census Geocoder](https://geocoding.geo.census.gov/geocoder/Geocoding_Services_API.html/) via the same rate-limited Worker. Census matches are estimated street positions. Photon’s public endpoint supports occasional searches and carries no availability guarantee. GPS, map selection and coordinate entry work independently. Set the Worker variable `ADDRESS_SEARCH` to `off` to suspend address search. [Photon public service](https://github.com/komoot/photon#demo-server) · [OpenFreeMap](https://openfreemap.org/)

The Worker serves bundled assets and allowlisted raster and survey routes. It can reuse public geology tiles. It keeps precise crop queries, address results and study-specific surveys out of its shared cache. Raster decoding and reprojection run in the browser. The optional project service uses D1. Map exploration requires no subscription map account. The local Wrangler preview requires no Cloudflare subscription. [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)

The explorer accepts drawn outlines and polygon features from GeoJSON, KML, KMZ and zipped shapefiles. Select a field when a file contains several polygons. See the [field workflow and data comparison](docs/csrx-review.md) for design tools, exports and terrain coverage. Data sources and quality vary by location. The application shows a reconnaissance view when coarse terrain is the best available and hillshade when suitable imagery is unavailable.
