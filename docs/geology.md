# Reading the geology layer

Choose **Geology** in Landscape and move the probe to a colored area. Read the unit name, age, material and source scale together. A geologic unit can be a named formation, a mixture of rock types, alluvium or another mapped deposit. **Lithology** describes the materials that make up the unit. Ages in **Ma** are millions of years before the present. The numeric limits can be inferred from a geologic time interval. They need not represent laboratory dates.

The outline clips the mapped geology to your study. Color separates units within the study and can repeat. A line between two colors is an approximate contact. Colors carry no ranking of strength, drainage or suitability. Zooming in preserves the scale and uncertainty of the source survey. Blank areas remain unknown.

The **study center** lookup can return several interpretations from maps at different scales. It stays at one interior point, even as you move the probe. Use it to compare how different surveys describe the region. Its records have no vertical order. A regional description of weathering, thickness or permeability cannot establish local conditions. The planner leaves rock depth, bearing strength, groundwater and infiltration unresolved by this layer. The geology map never changes the elevation model, soil horizons or grading calculations.

## Read the west–east section

In **Soil** or **Geology**, click the terrain profile to move the probe. The strips follow the same west–east line. **Map** is the geologic unit at each horizontal location. **HSG** is the hydrologic soil group. Neither strip has a depth scale.

The bands below them use centimeters down from the local ground surface, with the upper 2 m shown where soil horizons are mapped. Colors follow the order of the representative horizons in the soil table. Top Ksat is the saturated hydraulic conductivity of the horizon starting at 0 cm. Hatching marks missing data. The graphic samples 256 horizontal intervals, so narrow units can disappear. The probe reads the actual map polygon at its location. A local soil profile or borehole is needed to verify the sequence.

## Example at Transou

The [1985 North Carolina Geological Survey map](https://www.deq.nc.gov/about/divisions/energy-mineral-and-land-resources/nc-geological-survey/ncgs-publications/statewide-geologic-maps-north-carolina) places the study in one metamorphic unit at 1:500,000. A separate [USGS Quaternary map of the Blue Ridge](https://pubs.usgs.gov/imap/i-1420/nj-17/) describes saprolite, or weathered rock, near the center at 1:1,000,000. The maps describe different aspects of the landscape. A site investigation would be needed to locate the transition from weathered material to intact rock.

The bundled [Transou evidence](../landscape/geology-study.ts) was retrieved on 19 December 2026 UTC. It uses the study rectangle in `assets/transou-terrain.js`, the registered EPSG:6543 transform, [Macrostrat carto tile 14/4534/6424](https://tiles.macrostrat.org/carto/14/4534/6424) and [the center lookup](https://macrostrat.org/api/v2/geologic_units/map?lat=36.1682388&lng=-80.3608424). That lookup returned five map records. Each record retains the original map and source identifiers. The saved polygon is valid only for that rectangle.

## Sources and interpretation

- [Macrostrat data services](https://macrostrat.org/docs/data-services) supply the integrated map used by Macrostrat and Rockd. The planner reads polygon geometry from the vector tiles and [legend attributes](https://macrostrat.org/docs/maps/contributing-maps) from the tiles and the stable v2 point API. The [map compilation](https://macrostrat.org/docs/maps/geologic-maps) selects sources at different scales. Point records can be available even when no detailed polygon covers the field.
- The [USGS Cooperative National Geologic Map](https://ngmdb.usgs.gov/nationalgeology/) shows how to inspect source maps, geologic materials and age independently. It also links to local publications. The [USGS regional geophysical rasters](https://www.usgs.gov/data/geochemical-and-geophysical-characteristics-conterminous-us) estimate values for map units as a whole. They are outside this layer. The planner does not assign numerical strength or conductivity by matching rock names.
- [British Geological Survey 625K](https://www.bgs.ac.uk/datasets/bgs-geology-625k/) separates superficial deposits and bedrock. BGS source records include the [requested acknowledgment](https://www.bgs.ac.uk/legal-and-policy/terms-of-use/) when present. The open 625K product provides national context. Access conditions for [more detailed BGS data](https://www.bgs.ac.uk/datasets/bgs-geology-50k/) differ.

[Macrostrat](https://macrostrat.org/about), University of Wisconsin–Madison, makes its data available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Cite [Peters, Husson and Czaplewski (2018)](https://doi.org/10.1029/2018GC007467) and retain the contributing maps listed in **Sources & limits**. The planner reprojects, clips and recolors polygons, joins matching pieces at tile boundaries, formats labels and may shorten long descriptions. The original map and source identifiers allow review of the underlying data.

## Requests and checks

For a live georeferenced study, the Worker sends a center coordinate and up to four tile addresses to Macrostrat. It sends no photographs, notes, address strings or polygon vertices. The two routes use the existing raster rate limit. Point responses use `no-store`. The Worker can cache public tiles for one day.

- `GET /api/geology/point?lat=…&lng=…` accepts one latitude and longitude in decimal degrees. It limits responses to 192 KiB and 24 attributed records.
- `GET /api/geology/tile/{z}/{x}/{y}` accepts valid XYZ coordinates at zooms 10 through 14. Each tile has a 256 KiB decompressed limit. The browser chooses a single zoom for the field and bounds the number of features, vertices and clipped polygons. Polygon holes survive clipping. Tile or point failures leave the other source available.

Run `node --test tests/geology.test.mjs` for deterministic checks. Run `LANDFORM_LIVE_GEOLOGY=1 node --test tests/geology.test.mjs` to include public test coordinates in North Carolina and New South Wales. Live coverage can change.

Manual checks on 19 December 2026 UTC returned polygons and center records in North Carolina, the Grand Canyon, Britain, Japan, Australia and New Zealand. At 22° N, 78° E only the global point record was available. At 6° N, 29° W both responses were empty. These checks verify data delivery and registration at the tested locations. Field accuracy remains unverified.
