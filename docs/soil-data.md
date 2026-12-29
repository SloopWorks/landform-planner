# What the underground profiles mean

The Subsurface Explorer pairs a map unit with one or more typical soil profiles. Start with a field question. For example, where might a wet layer limit root depth, and where would a field check be most useful? Move the probe, change depth and compare the available components. Record observations at the places that matter for the decision.

## How much to trust a profile

[USDA’s Soil Survey Geographic Database (SSURGO)](https://www.nrcs.usda.gov/resources/data-and-reports/soil-survey-geographic-database-ssurgo) was collected at scales between 1:12,000 and 1:63,360. This can support a useful comparison of likely topsoil, subsoil and drainage across a property. A detailed aerial photograph or elevation mesh does not increase the survey's sampling density.

- **Map units** describe areas. The same unit can appear in several separate polygons. Its water, drainage and hydrologic group summaries can differ from the properties of a particular soil within that unit.
- **Components** describe soils or other materials that can occur in the unit. The percentage represents estimated composition across the map unit. It neither locates the component at the probe nor establishes how much occurs on this parcel. Published percentages can sum to less than 100%. The planner preserves those shares.
- **Horizons** are successive layers of a representative component. Distances in centimeters start at the local ground surface. For a boundary at 25 cm, a depth of 25 cm reads the layer beginning there. Below the last reported layer or in a gap, the material remains unknown. A survey that ends near two meters does not establish bedrock there.
- **Ranges** are the published low and high values. They are not confidence intervals. A missing bound remains unknown. A restrictive layer may be weathered rock, hard rock or another material that impedes roots or water. A blank restriction record does not prove deep soil.
- **Water** includes a map-unit annual shallowest wet depth, and for each component the shallowest reported top of a wet layer from typical monthly moisture records. The low, representative and high values are each minimized across months with wet records. These three minima may come from different months. Today's water level requires a local reading.

The [USDA survey data model](https://sdmdataaccess.nrcs.usda.gov/documents/TableColumnDescriptionsReport.pdf) defines these fields. To check an area independently, use the [USDA Web Soil Survey](https://websoilsurvey.nrcs.usda.gov/app/) to draw an area of interest and inspect map unit descriptions. [UC Davis SoilWeb](https://casoilresource.lawr.ucdavis.edu/blog/updates-soilweb-mobile-distance-nearest-map-unit-boundary) provides a related precedent for pairing profile sketches with map location and proximity to unit boundaries. The planner keeps the cross-section tied to the representative profile with the largest mapped share, so comparing a minor component does not relocate it on the landscape.

## Agriculture and drainage

| Field | Unit and meaning |
| --- | --- |
| Texture, sand, silt, clay | Survey texture class and particle-size fractions by mass of fine earth. Rounding and unavailable values can affect totals. |
| Fragments | Volume percent summed across the reported fragment classes in the horizon. No classes, incomplete sums or totals over 100% remain unknown. |
| Organic matter and pH | Percent by weight and 1:1 soil-to-water pH. Current cultivation, liming and amendments can change both. |
| Bulk density | g/cm³ at one-third bar tension. Local compaction can differ from the survey. |
| Available water capacity | Water depth per soil depth, in cm/cm. For example, 0.13 over 15 cm gives about 19.5 mm of potential plant-available storage over that layer if roots reach it. USDA's value already allows for fragments. |
| Retention | Volumetric water percentages at one-third bar, 15 bars and near saturation. One-third bar is a field capacity proxy. Its difference from the 15-bar value need not equal the reported available water capacity. |
| Ksat | Saturated hydraulic conductivity in µm/s. Crusting, compaction, vegetation, preceding rainfall and deeper restrictions influence actual infiltration. See the [Soil Survey Manual](https://www.nrcs.usda.gov/sites/default/files/2022-09/The-Soil-Survey-Manual.pdf#page=260) and [storm calculations](subsurface-water.md). |

Compare the same depth on higher and lower ground. Check whether a predicted slow layer continues across the slope, whether roots actually enter it, and whether recent grading or artificial drainage has changed its behavior. Verify the profile and water response locally before sizing drainage or relying on estimated storage.

## Transou example and reproducibility

The saved Transou survey is NC067 v28, published August 28, 2026. On December 19, 2026 the [USDA Soil Data Access](https://sdmdataaccess.nrcs.usda.gov/) service returned 28 component records and 128 horizons for the 12 unique units in the registered rectangle. Five of the 12 units have reported rock restrictions in minor components. No primary component in this study has a recorded restriction.

- At the center, ClB lists [Clifford](https://soilseries.sc.egov.usda.gov/OSD_Docs/C/CLIFFORD.html) at 90% with clay at 25–119 cm, and [Westfield](https://soilseries.sc.egov.usda.gov/OSD_Docs/W/WESTFIELD.html) at 3% with weathered bedrock starting at a representative 122 cm and reported low and high depths of 102 and 152 cm. The latter describes one possible component, not a mapped rock surface.
- CoA lists Codorus at 85% with a shallowest wet depth of 38 cm and reported bounds of 15–61 cm. The Hatboro component at 5% has values of 15 cm and 0–30 cm. Verify seasonal saturation in the field.

Run `node scripts/refresh-soil-study.mjs --check` to compare the bundled values with live SDA data without changing files. Omit `--check` to regenerate `landscape/soil-study.json`. The fixed query box surrounds the registered parcel. The script keeps only matching map symbols and checks the publication, primary names, shares and horizon records against the original asset. A different survey publication requires a fresh review of geometry and attributes.

## Coverage, requests and fallback

For a U.S. field the existing `/api/soils/ssurgo?bbox=…` route sends the geographic envelope to SDA. The component and horizon lookups use only the returned numeric identifiers. The Worker retains its 2 MiB per upstream response and 13.5-second limits, with up to 160 units, 600 shape records, 1,200 component and restriction rows, and 2,400 horizons. It retries with primary profiles only if the full horizon request fails. An interrupted supplementary query can leave a useful map without full profile details. The client flags incomplete responses and the Worker excludes them from its 30-minute cache.

If the local soil survey is unavailable or inappropriate for the selected extent, [HiHydroSoil](https://data.naturalcapitalalliance.stanford.edu/dataset/sts-cdd01bf6db49adf846783f7d47d9ca1186c9b3143df283e9539a2d8969c07ecb) supplies regional hydrologic groups. Independently, [ISRIC SoilGrids](https://docs.isric.org/globaldata/soilgrids/SoilGrids_faqs_01.html) supplies a **single study-center reference** at 250 m resolution. It stays at the same location when the probe moves. These are model predictions for 0–5, 5–15, 15–30, 30–60, 60–100 and 100–200 cm. The estimates and 5th–95th percentile prediction intervals for sand and clay use g/kg divided by 10. They do not fill local map polygons, infer a water table or set storm parameters.

Through the [authenticated Worker](project-service.md), the browser requests [ISRIC WCS](https://docs.isric.org/globaldata/soilgrids/wcs.html) windows centered on one study point. Up to three requests run at once, with at most twelve mean and twenty-four quantile maps, 128 KiB per response and a 12-second overall deadline. A throttle stops additional requests. Unmarked zero values that may mask missing data, unpaired quantiles and missing intervals stay unknown. No field log, image, address or probe history is sent.

Run `node --test tests/soils*.test.mjs` for deterministic cases. Add `LANDFORM_LIVE_SOILS=1` to include public samples from North Carolina and Germany. These checks confirm delivery, units and joins. They do not validate a particular field location.
