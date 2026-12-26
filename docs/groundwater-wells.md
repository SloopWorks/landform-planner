# How to read a well record

A marker represents a USGS monitoring location. Check the agency ID, map position accuracy, type of observation, date and approval status before comparing records. Several wells completed at different depths may occupy the same published point. A point near the boundary can fall on either side within the reported location error. The search cannot establish whether a property has a well.

## Sources and units

| What Landform reports | Origin and interpretation |
| --- | --- |
| Well ID and location | [USGS monitoring locations](https://api.waterdata.usgs.gov/ogcapi/v1/collections/monitoring-locations), site type `GW`. Coordinates are WGS84 longitude and latitude. USGS reports the position method and accuracy separately. The number of decimal places conveys no guarantee of accuracy. |
| Well depth | `well_constructed_depth` in feet below land surface. A hole may extend deeper than the finished well. The [USGS site schedule](https://pubs.usgs.gov/tm/1a1/pdf/GWPD7.pdf#page=4) defines the source codes in field C29. Depth does not locate the top or bottom of a particular aquifer. |
| Ground elevation | USGS station altitude, datum, method and accuracy when present. This value can come from an older elevation model. Landform leaves missing elevation blank. |
| Local and national aquifer | Codes attached to this location by USGS. [National codes](https://www.usgs.gov/mission-areas/water-resources/science/national-aquifer-code-reference-list) describe regional systems. A regional map and a well can use different geological classifications. |
| Water depth | [USGS field measurements](https://api.waterdata.usgs.gov/ogcapi/v1/collections/field-measurements) with the exact monitoring location ID, `ReferencePrimary`, [parameter 72019](https://water.usgs.gov/water-resources/memos/memo.php?id=4449) and unit `ft`. Positive is below the local land surface and [negative is above](https://pubs.usgs.gov/twri/twri9a4/twri9a4_Chap4_v2.pdf#page=201). The field datum and qualifiers travel with each observation. The station elevation datum applies separately. |
| Dates | The construction date and observation dates are independent. The [USGS V1 precision fields](https://waterdata.usgs.gov/blog/api-v1-release/) preserve a year or month when finer information is absent. The retrieval date is UTC. |

Field histories show the newest usable observation first. Partial dates cannot establish the exact order of visits within a month or year. Only observations with a known day appear in the time plot. Continuous sensor data and daily statistics are separate products on the agency page. Older readings, estimates and provisional values carry their reported methods and qualifications. A reading can reflect pumping or other local conditions. It cannot determine present groundwater conditions elsewhere. Casing depth and sustainable yield cannot be inferred from these records. Missing values remain unknown.

## Accuracy checks

- **Position.** If USGS specifies accuracy in arcseconds or arcminutes, the well detail converts that angle to an approximate north–south distance using [6,068 feet per arcminute of latitude](https://www.usgs.gov/faqs/how-much-distance-does-a-degree-minute-and-second-cover-your-maps). Longitude distance varies with latitude. The number gives a sense of scale and should never be used as a survey radius. No distance is estimated from a GPS method label alone.
- **Review status.** USGS can revise [provisional data](https://waterdata.usgs.gov/provisional-data-statement/). The record retains that status and the source reports the count. Explicit statuses other than approved or provisional are excluded. Missing status is labeled unknown.
- **Dates and datum.** The adapter excludes future dates, conflicting elevation datums and visits marked dry, obstructed or without a measurement. A missing field datum is labeled unreported. Parameter 72019 specifies the local depth reference. Values deeper than the reported well are flagged for review.
- **Pumping.** Preserve the sign of a depth even if the agency applies an “Above” qualifier. When [pumping affects a measurement](https://pubs.usgs.gov/of/2022/1008/ofr20221008.pdf#page=17), the static water level can be higher in the well than the measured level. The qualifier alone cannot establish that the water is above land surface.
- **Aquifer identifiers.** USGS Water Data assigns `N400PDMBRX` to the Piedmont and Blue Ridge crystalline-rock aquifers. The [Principal Aquifer Viewer](https://water.usgs.gov/themes/aquifers/) used `N600PDMBRX` on map feature `62PDMBRX` at retrieval. The well adapter always keeps the station code. The map discloses its separate viewer code. A shared regional name does not prove local hydraulic connection.

## Coverage and privacy

The browser sends only the study envelope rounded outward to hundredths of a degree. The Worker accepts `GET /api/groundwater/wells?bbox=west,south,east,north` with exactly two decimal places per coordinate and the existing field-scale limits. The USGS query extends 0.04° each way from the rounded center, expanding if needed to include the rounded envelope. The rectangular search includes offsite locations for context. Landform compares each position with the precise outline locally.

The Worker requests up to 200 locations and 600 field observations across all sites per search, latest first. If either collection is truncated, it requests that collection once more within the narrower rounded study bounds and prefers a nonempty focused page. A full page without pagination metadata is treated as potentially truncated. Sources mark narrowing, truncation, skipped visits or a failed level request as partial. Historical ranges and plotted extrema apply only to the returned measurements. An empty site result, an unavailable service and a site outside the search regions have separate states. Numeric observations require a valid date at the precision USGS supplied. Missing levels never become zero.

Only selected USGS properties are requested. Free-text station names can include private details, so Landform retains only short station codes such as `FO-46` and the public USGS ID. The Worker follows no redirects or pagination links. Each upstream page has a 768 KiB limit after decompression. Requests share a 14-second deadline.

The [Forsyth County collection service](https://maps.co.forsyth.nc.us/arcgis/rest/services/PublicHealth/PH_Collections/MapServer) describes its application as a beta for internal testing only. Landform excludes these records from live and saved data. [NC DEQ](https://www.deq.nc.gov/about/divisions/water-resources/groundwater-resources) and [Forsyth County Environmental Health](https://www.forsythcountync.gov/publichealth/environmentalhealth/wells_permits.aspx) are starting points for obtaining a well construction record.

## Verification

Run `node --test tests/groundwater-wells.test.mjs` for deterministic checks. Run `node scripts/groundwater-wells-refresh.mjs --check` to query both agency collections with the registered Transou boundary. Omit `--check` to regenerate the saved study. The script refuses to overwrite the snapshot if the baseline checks fail. Inspect any agency revisions before updating those checks.

The saved Transou search has seven USGS locations, all outside the outline. FO-46 and FO-45 have year-only 1948 records of 23 ft and 50 ft below ground. No observation in this set reports a water level on the property.

For a contrasting live case, use Wake County, North Carolina around [WK-332](https://waterdata.usgs.gov/monitoring-location/USGS-354315078300101) and [WK-334](https://waterdata.usgs.gov/monitoring-location/USGS-354315078300103). The rounded envelope `-78.51,35.71,-78.49,35.73` included two nearby wells completed at 28.6 ft and 460 ft with separate measurement histories. The USGS page for WK-332 reports horizontal accuracy of ±1 arcminute, despite displaying six decimal places in latitude.
