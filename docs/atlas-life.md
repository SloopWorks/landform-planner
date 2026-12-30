# Wildlife and planting in the property atlas

## Read the calendar

In **Wildlife**, choose a month. Each row has its own color scale. Compare the timing within a row. Differences between rows can reflect the number of observers, how often they visited and which species they sought. The data table gives exact counts. Blank months have no matching reports. In the flowering calendar, zero means people checked plants but recorded no open flowers.

The public Transou study includes regional examples retrieved on 19 December 2026. Live counts can change as contributors and publishers update records.

| Source | Extent and period | How to use it |
| --- | --- | --- |
| [GBIF occurrence search](https://api.gbif.org/v1/occurrence/search?decimalLatitude=36.12,36.21&decimalLongitude=-80.42,-80.30&year=2021,2025&hasCoordinate=true&hasGeospatialIssue=false&occurrenceStatus=PRESENT&limit=0&facet=month&facet=datasetKey&facet=classKey&facetLimit=16) | 0.12° longitude × 0.09° latitude around the study center, 2021–2025 | Transou has 97,571 records including 94,632 birds. GBIF groups and named examples overlap the total. An occurrence can represent multiple individuals. Observer effort and location uncertainty vary. |
| [iNaturalist research-grade observations](https://www.gbif.org/dataset/50c9509d-22c7-4a22-a47d-8c48425ef4a7) | Same cell and years | The 3,120 records already contribute to GBIF. The [eBird observation dataset](https://www.gbif.org/dataset/4fa7b334-ce0d-4e88-aaae-2e0c138d049e) also contributes 94,310 records. Do not add these counts. [Cornell Status and Trends](https://ebird.github.io/ebirdst/articles/status.html) requires separate access and describes modeled abundance. |
| [USGS Bee Lab](https://www.usgs.gov/centers/eesc/bee-database) via [GBIF](https://doi.org/10.15468/6autvb) | 2° × 2°, 2000–2025 | The dataset includes other insects. The calendar selects the families Apidae, Andrenidae, Colletidae, Halictidae and Megachilidae. Only 2006 and 2018 returned matching records here. Sample dates and trapping effort influence the pattern. |
| [USA National Phenology Network](https://data.usanpn.org/observations/) | 0.5° × 0.5°, 2021–2025 | Status and Intensity observations of open flowers, phenophase 501, across monitored plants. There were 25 positive checks among 99 known responses. Unknown responses are excluded. A plant check and an insect report in the same month cannot establish a visit to that plant. |
| [EDDMapS public GIS view](https://www.arcgis.com/home/item.html?id=bbf927eaa9f840139c45fdb2c30048b9) | Same cell and years as the general GBIF search | Up to eight leading reported groups for scouting. This University of Georgia view omits verification status. Check the organism and its location in the field before planning any treatment. |

For Transou the general search covers −80.42° to −80.30° longitude and 36.12° to 36.21° latitude. Regional cells have fixed boundaries, so nearby studies can share the same results. The cell can extend well outside the study. A study crossing two cells uses the one containing its interior reference point. Locations may already be generalized by the publisher.

The Worker requests [GBIF aggregates](https://techdocs.gbif.org/en/openapi/v1/occurrence) with coordinates present and no GBIF geospatial issue flag. It selects records marked present for the general and iNaturalist views, and detected for the Bee Lab collection. No individual occurrences, observer names, media or species coordinates are requested from GBIF. The saved Transou calendar adds eight selected common species from the same search. Live calendars use broad groups. Group totals and month bins can differ when dates lack a month. Where shown, the count with location uncertainty of 1 km or more is a lower bound from the 16 most frequent uncertainty values. The precision of other records remains unresolved. Use a [citable download](https://techdocs.gbif.org/en/data-use/api-downloads) and check the original record licenses before publishing an analysis.

GBIF, iNaturalist and Bee Lab use the same occurrence search. When GBIF limits an optional group, the calendar keeps the available rows and explains what is missing. The planner pauses all three searches until the service’s retry deadline. A refusal stops all three searches for the open study.

Data for the flowering comparison come from the USA National Phenology Network and its Nature’s Notebook participants. The [USA-NPN data terms](https://www.usanpn.org/about/terms) describe citation requirements. The Worker uses station IDs to limit its queries, counts each observation ID once and discards site coordinates, names and dates before returning monthly counts. Public invasive-species summaries use a server-side grouped count. A provider error or oversized response leaves that source unavailable. A valid empty search cannot establish species absence.

## Compare a planting mix

In **Planting**, move the probe to a field edge or bank. Review canopy height, mapped soil drainage and terrain wetness. Set light and moisture manually when local conditions differ. The shortlist covers 17 NC Piedmont plants. Automatic suggestions are limited to a conservative central Piedmont window from −81.2° to −79.5° longitude and 35.4° to 36.5° latitude. This window is an application limit. Outside it, the mix is a reference example only.

- Canopy under 5 ft suggests sun, 5 to under 15 ft suggests part shade and taller canopy suggests shade. These are planning assumptions. Measure actual hours of sunlight in the growing season.
- Excessive drainage suggests dry soil. Well and moderately well drained units start at moist. Poorly drained units start at wet. Missing inputs require a choice. The wetness index only describes terrain. Check drainage and standing water after rain.
- The selector filters by light and moisture and favors plants that fill gaps in bloom. It then favors a new growth form, followed by listed clay tolerance on a clay-textured surface. The resulting mix has up to four plants. Gaps count uncovered months from March to October within that proposal. Actual flowering varies.

The trait sources are NC State Extension’s [wildlife planting guide](https://content.ces.ncsu.edu/landscaping-for-wildlife-with-native-plants), [nectar plant calendar](https://content.ces.ncsu.edu/butterflies-in-your-backyard) and [Plant Toolbox](https://plants.ces.ncsu.edu/). The Toolbox supplies clay listings, individual plant references and the [white wood aster](https://plants.ces.ncsu.edu/plants/eurybia-divaricata/) bloom window. Verify local provenance, soil chemistry, mature size and site constraints with a local adviser.

Use [NRCS ecological site descriptions](https://www.nrcs.usda.gov/getting-assistance/technical-assistance/ecological-sciences/ecological-site-descriptions) to research the major soil component links returned by [Soil Data Access](https://sdmdataaccess.nrcs.usda.gov/). The study envelope can include neighboring map units. The tool shows up to 12 distinct site and component combinations, including the published status where available. Confirm provisional descriptions in [EDIT](https://edit.jornada.nmsu.edu/). The [LANDFIRE 2024 vegetation map](https://lfps.usgs.gov/arcgis/rest/services/Landfire_LF2024/LF2024_EVT_CONUS/ImageServer) uses the matching class table. It samples a 30 m source at local cell centers by nearest neighbor. Shares describe classified samples. Verify the actual plant community in person.

## Preview a row

Draw a line or use **Suggest line** to test a possible row. Each clipped segment gets equally spaced stems with the unused distance divided between its ends. The light turquoise crowns in 2D and 3D are a proposed canopy. Their generic sizes are independent of the plant shortlist. The sapling sketch uses 8 ft height and 6 ft crown width. The mature sketch uses 26 ft height and 20 ft width. Neither stage predicts time to maturity or survival.

The screen reserves the mature crown radius at study edges and mapped obstacles, plus another 10 ft at a road axis. It checks buildings, parking, water, loaded wetland polygons and exclusions. It skips positions with unsupported ground, overlapping spacing, missing canopy measurements, existing canopy or mapped built and wet surface classes. Orange crosses mark skipped positions. The 512-position cap bounds rendering and analysis. Check right-of-way limits, actual road widths, utility routes, wetland boundaries and field access before siting any work.

Linear coverage follows the selected height grid. The existing-cover threshold is 10 ft for the study LiDAR and 5 m for modeled canopy. Proposed coverage adds circular footprints at the selected growth stage. Overlapping crowns count once on each pass along the line. Gaps end at unknown cells and where the line leaves the study. Only the measured portions contribute to either covered length. A smaller gap describes a change in this geometry. Demonstrating wildlife use requires monitoring.

## Reproduce the public example

Run `node scripts/atlas-life-refresh.mjs` with Node 24 and network access. The script uses the registered study geometry, static NC trait reference, bounded live services and the matching LANDFIRE class table. Review changes to `landscape/atlas-life-study.json` and `landscape/atlas-life-legend.json` before distributing an update. The saved results load only for matching local and geographic corners.

Run `node --test tests/atlas-life.test.mjs tests/atlas-canopy.test.mjs tests/atlas-signals.test.mjs tests/scene-landscape.test.mjs` for offline checks.
