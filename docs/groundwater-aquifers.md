# Reading the aquifer map

On **Groundwater → Aquifers**, choose a unit to highlight its mapped footprint. The marker locates the approximate study center on a regional map about 300 miles (480 km) across. Two aquifers can overlap at the marker. A blank area can still have local aquifers or groundwater.

The [USGS Principal Aquifer Viewer](https://water.usgs.gov/themes/aquifers/) combines mapped extents from the Ground Water Atlas of the United States (1990–2000) with links to individual releases and selected hydrogeologic frameworks. It covers the contiguous states and mapped portions of Alaska, Hawaii, Puerto Rico and the U.S. Virgin Islands. Some extents represent only a surficial unit. The viewer can group two systems into a single polygon.

## What the scale permits

The [Piedmont metadata](https://data.usgs.gov/datacatalog/metadata/USGS.244a713b-0628-4f9f-9ea5-ce929efbe4b1.xml) and [Early Mesozoic basin metadata](https://water.usgs.gov/ogw/aq_extents/Early_Mesozoic_basin_aquifers/metadata.htm) limit use to scales of 1:2,500,000 or coarser. At that scale, 1 mm on paper represents 2.5 km on the ground. This ratio describes the intended use of the map. A measured horizontal error bound at the study site is unavailable.

Landform keeps the footprints in a regional overview. A center match helps identify sources to consult. It cannot establish a parcel boundary, a well's producing formation, the local water table, or the order, depth or thickness of aquifers. Colors distinguish the selected units and carry no depth or yield information.

For the saved Transou example, eight mapped units intersect the regional view. The center falls within the generalized [Piedmont and Blue Ridge crystalline-rock extent](https://doi.org/10.5066/P9PSL4EV). The [USGS catalog](https://data.usgs.gov/datacatalog/data/USGS%3A244a713b-0628-4f9f-9ea5-ce929efbe4b1) identifies the underlying data year as 1998. [USGS describes weathered rock and fractures](https://pubs.usgs.gov/ha/ha730/ch_l/L-text4.html) that can affect water storage and flow. Their local distribution requires site evidence.

## Names, codes and releases

Landform retains the viewer identifier in `id`, its original `USGS_Natio` value in `viewerCode`, and the USGS national code in `code`. Combined entries retain both identifiers separated by an underscore, with links to both releases. The [USGS Water Data code collection](https://api.waterdata.usgs.gov/ogcapi/v1/collections/national-aquifer-codes/items?f=html&limit=200) and the [USGS reference list](https://www.usgs.gov/mission-areas/water-resources/science/national-aquifer-code-reference-list) agree on three cases where the viewer uses another code. The app displays both in those cases.

| Viewer unit | Viewer code | National code |
| --- | --- | --- |
| 62PDMBRX · Piedmont and Blue Ridge crystalline rock | N600PDMBRX | [N400PDMBRX](https://api.waterdata.usgs.gov/ogcapi/v1/collections/national-aquifer-codes/items/N400PDMBRX?f=html) |
| 58PCFNWV · Pacific Northwest volcanic rock | N600PCFNWV | [N100PCFNWV](https://api.waterdata.usgs.gov/ogcapi/v1/collections/national-aquifer-codes/items/N100PCFNWV?f=html) |
| 06SKRVPB · Snake River Plain basin fill | N100SKRVPB | [N600SKRVPB](https://api.waterdata.usgs.gov/ogcapi/v1/collections/national-aquifer-codes/items/N600SKRVPB?f=html) |

The three substitutions require an exact viewer unit and code pair. The application keeps identifiers published on well records independent of these map records. The export includes links and identifiers for the mapped units, with geometry available through the original releases.

## Related subsurface data

Check each framework's unit definitions, coverage, grid resolution, vertical reference, and interpolation method before interpreting a surface. The [Willamette Lowland framework](https://www.usgs.gov/data/aquifer-framework-datasets-willamette-lowland-basin-fill-aquifer-oregon-and-washington) assumes the aquifer top coincides with land surface. The [Texas Coastal Uplands and Mississippi Embayment release](https://doi.org/10.5066/P13SHHMR) describes ten subunits. For the surficial system the viewer links a [Floridan framework](https://doi.org/10.5066/P13X4YHL) with a different geographic extent. Landform links these datasets without inferring depths from the polygons.

In North Carolina, consult [NC DEQ groundwater resources](https://www.deq.nc.gov/about/divisions/water-resources/groundwater-resources/groundwater-management-data-tools-technical-reports) and [the state's hydrogeologic framework tool](https://www.ncwater.org/GWMS/openlayers/ol.php?entrance=home_page&menulist=bl). The latter provides interpolated unit elevations in the Coastal Plain. Those estimates do not transfer to the Transou Piedmont study.

## Retrieval and verification

The browser sends regional tile indices to `/api/groundwater/aquifers?x=17&y=25` for the example tile. The worker uses only the USGS viewer's fixed zoom 6 vector tile source and forwards no property vertices or well records. It limits decoded bodies to 256 KiB per tile. A missing tile requires a matching storage key and a NoSuchKey response. Other source failures return an error. Partial results identify missing tiles in the status. Empty results mean the source supplied no principal aquifer polygons for the view.

The browser removes tile buffers, clips in the tiles' shared coordinate grid, joins adjacent pieces of each identifier and converts them to WGS84 longitude and latitude. It retains interior holes and overlaps between units. Coordinate decimals describe storage precision. The original source scale governs interpretation. Successful tiles may be cached for one day. Retrieval uses the oldest contributing UTC tile date.

The bundled extract matches only the registered study geometry and coordinate transform. From the project root, run `node scripts/groundwater-aquifers-study.mjs` to refresh it from the same worker handler and check the national codes before writing. Run `node --test tests/groundwater-aquifers.test.mjs` for the offline geometry, source and failure checks.
