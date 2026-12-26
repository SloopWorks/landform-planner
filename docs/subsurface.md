# Subsurface Explorer

Open [the Transou cutaway](https://landform-planner-explorer.patjackson52.workers.dev/#subsurface) or select **Landscape → Subsurface** on any study. Try **Inspect → Study center** and set the depth to 135 cm. Compare the Clifford and Westfield profiles in the same map unit. Only the dominant survey profile is drawn across that unit. The profile selector changes the local comparison and water column. It never locates a minor soil on the property.

## Read the section

- **Cutaway** removes one side of the terrain along the A–B plane. **Draw A–B** accepts two points on the map. The cut plane extends across the property, while the measured section runs between the picked endpoints. West–east and north–south reposition it through the probe. In Soil or Geology, **Cut through probe** opens the profile at that point, starting a west–east section if the previous cut misses it. Switch the retained side or show the whole block in **3D cut & scale**.
- **By depth** follows the ground at a fixed distance below the surface. **Level** instead trims the top at one elevation in the terrain's vertical reference. It can miss a valley or pass below the survey on a ridge. In Level view the probe reads the actual intersection. Use **Set level to probe depth** to position the plane from the depth marker.
- The cyan 3D line marks depth. **3D cut & scale** adjusts the visual thickness independently of terrain relief. This exaggeration is for inspection. Read depths from the numbers. Increasing the depth window to 100 m exposes deeper logs without extending the soil survey.
- The dock section separates the ground elevation trace, regional geologic strip and ground-relative depth bands. A tap reads the point and depth. Gray or hatched intervals have no value for that layer. Sharp map-unit transitions reflect the survey geometry. Neither face sampling nor the fine DEM supplies extra soil observations.
- **Map** shows an uncut plan with the A–B trace. Pick a layer to view texture, individual particle fractions, Ksat, available water, organic matter, rock fragments, pH, bulk density or modeled storm saturation. Water and rock depth indicators use unit-wide depth colors on the plan and thin markers on the section. Seasonal water means the published annual shallow depth. Shallowest rock includes minor components, whose exact locations are unknown.
- With no usable survey, the panel can show regional soil groups or a SoilGrids reference profile at the study center. Neither supplies local horizons. New field records work even on an unregistered grid.

## Evidence and water

Surveyed horizons represent map-unit components. They have representative values and sometimes low and high values, which are not confidence intervals. A missing restriction leaves its depth unresolved. Actual observations retain the source, date and point in **Logs & wells**. The seasonal indicator and a historical well reading answer different questions. Terrain wetness and storm saturation are model results. If an image review is loaded, **Terrain, geology & evidence** keeps its AI surface interpretation separate from subsurface properties.

In **Water**, change rainfall, duration, initial moisture and conductivity, then inspect the elapsed time and a depth. Compare a dry upland and a wet lowland. Surface excess is water available for possible runoff. The column calculation does not route it to neighboring columns or into the separate drainage scenario. The lateral indicator screens for possible movement on a slope. Local storage, preferential flow, compacted ground, pipes, and changing water tables need local evidence. See [water model and assumptions](subsurface-water.md).

## Point observations and rock

Record intervals in centimeters below local ground at the probe. Use **Contact at top** only for an observed top of weathered or hard rock. Choose the corresponding **Logged** layer to view supported estimates. Three comparable, non-collinear observations are the minimum, with a 100 m maximum triangle edge. Unknown areas stay unfilled. The [contact model](contact-model.md) does not infer depths from lithology, imagery or total well depths.

**Import logs** reads UTF-8 JSON. Provide a top-level `logs` array with `lon`, `lat` in WGS84, `topCm`, `bottomCm`, `material`, `source` and `date` (YYYY-MM-DD) per interval. Optional `waterCm` is a water depth, and optional `contact` is `weathered` or `hard`. For local grids use **Export logs** with the same grid. Each import is checked as a unit, capped at 200 combined intervals. Observations are stored locally by study, included in offline saves and exported in the profile JSON. Check source notes and coordinates before sharing files.

**Transcribe a log with AI** downloads a job for an external model. The job omits the probe coordinates. The planner never uploads your document or calls a model for this step. Use a local model or supply a redacted document to an approved service separately. Import the draft into the same tab, check the evidence against the source and select verified intervals. Only accepted rows enter the study. They retain their page and excerpt. See [AI transcription and review](subsurface-transcript.md).

**Look up wells** sends a rounded regional bounding box to the [USGS Water Data API](https://api.waterdata.usgs.gov/docs/ogcapi/migration/). The browser requests monitoring locations and discrete readings of parameter 72019 (feet below land surface), using up to 120 sites and the latest 350 readings returned inside the box. Up to eight nearby wells are shown by distance from the study center. Year-only records retain year precision. Review the date, method and quality. The site link opens the source record. Coverage is incomplete. This search never changes soil, rock or drainage estimates. See also the [USGS GeoLog Locator](https://www.usgs.gov/tools/geolog-locator) and [North Carolina core repository](https://www.deq.nc.gov/about/divisions/energy-mineral-and-land-resources/nc-geological-survey/ncgs-core-repository).

## Design and prior art

- [UC Davis SoilWeb](https://soilmap2-2.lawr.ucdavis.edu/gmap/) pairs map locations and typical profiles. Here the inspector compares components at the same depth and shows their shares before exposing detailed properties.
- [ArcGIS interactive slices](https://doc.esri.com/en/arcgis-pro/latest/help/mapping/exploratory-analysis/interactive-slice-basics.html) distinguish through-cuts from level cuts. The extra ground-relative option helps compare rooting depth along a hill.
- [BGS GeoIndex](https://www.bgs.ac.uk/map-viewers/geoindex-onshore/) and [USGS GeoLog](https://webapps.usgs.gov/webapps/projects/geolog-locator.html) emphasize locating records in their spatial context. Here logs remain point evidence and the regional geologic map occupies a separate band without vertical thickness.

See [soil data](soil-data.md), [regional geology](geology.md) and [3D rendering](subsurface-3d.md) for implementation and limits. This is a planning and field inspection tool. Verify soil, infiltration, groundwater and rock with on-site observations before design or excavation.
