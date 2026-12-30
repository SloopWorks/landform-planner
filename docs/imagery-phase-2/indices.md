# Which satellite differences can I measure?

29 December 2026 · [Field instructions](../atlas-crops.md#comparing-vegetation) · [Native crop contract](hls-service.md) · [Comparison decision](../decisions/006-imagery-views.md)

## Choose an observation

A shaded patch in a photograph could be water, a cloud shadow or a different surface. For a field check, inspect the same spot on two dates. Read the mask beside each observation, look for agreement with a stable feature and check the crop stage. A water index alone cannot establish inundation, persistence or depth. Compare the radar preview separately and visit the edge. A disagreement calls for another observation.

The live HLS search reads up to 250 catalog entries from each of two UTC years, the current and previous year. It starts with the least reported tile cloud cover in each returned month, breaking ties by scene ID. The limit is 24 scene attempts, two at a time. After one attempt per month, spare capacity can check a second acquisition when any index has gaps or the first result is a resized reference. Missing images get priority, followed by the months with the fewest verified NDVI samples.

Among comparable maps, the one with more usable NDVI samples at study centers inside the outline wins. On a tie, count usable NDMI and MNDWI readings, once per index per distinct native pixel. This lets a verified water reading beat a cloud gap even if neither supports NDVI. If the counts still tie, keep the initial cloud and scene ID order. A usable native measurement takes precedence over a resized reference. Each map and its index summaries use one acquisition. No scene supplies pixels for another scene's gaps.

Each native request can cause one metadata read and one crop at the [same provider](hls-service.md#limits-and-recovery). Older routes or explicitly unsupported grids can trigger one separate reference request for the same scene. At most 50 browser starts per refresh include the two catalogs and any reference requests. Existing [study and service limits](../data-foundation.md) apply across refreshes. A refusal, retirement, throttle, cancellation or expired session stops the search. This bounded sample of the catalog can miss a clearer scene or a better seasonal match.

## What the indices mean

[NASA's S30 specification](https://hls.gsfc.nasa.gov/products-description/s30/) describes adjusted Sentinel-2 surface reflectance on the HLS 30 m grid. The original [MSI bands](https://eo4society.esa.int/wp-content/uploads/2023/11/Introduction_to_Optical_RS_for_Water_and_Hazards_Ramoino.pdf#page=11) have 10 m sampling for green and red and 20 m for narrow near-infrared and shortwave infrared. All four bands arrive here at 30 m. The planner cannot recover the original 10 m or 20 m samples. The day of the scene is checked against the catalog. The filename clock can represent [orbit start](https://lpdaac.usgs.gov/documents/1698/HLS_User_Guide_V2.pdf#page=19), so the planner does not report an overpass time at the field.

| Unitless index | Calculation on a single eligible pixel | Reading |
| --- | --- | --- |
| [NDVI](https://www.usgs.gov/landsat-missions/landsat-normalized-difference-vegetation-index) | (B8A − B04) / (B8A + B04) | Greenness. The map, series, probe and paired mean use this index. |
| [NDMI](https://www.usgs.gov/landsat-missions/landsat-normalized-difference-moisture-index) | (B8A − B11) / (B8A + B11) | Vegetation moisture signal. A low value can have several causes. |
| [MNDWI](https://pubs.usgs.gov/publication/dr1231/full) | (B03 − B11) / (B03 + B11) | Possible surface water. Interpret with quality, cover and the field visit. |

The signed 16-bit S30 v2.0 reflectance samples share a scale of 0.0001 and zero offset. The multiplier cancels in each ratio. Preserve original integers including [fill −9999](https://lpdaac.usgs.gov/documents/2435/HLS_v2.0_S30_known_issues_April2026.pdf#page=1) and the [S30 saturation code 12000](https://hls.gsfc.nasa.gov/products-description/s30/). For these ratios the planner conservatively accepts only 0 through 10000, inclusive, in each required band. A zero sum is unknown. A missing or saturated red sample can leave NDMI and MNDWI usable. A missing shortwave infrared sample can leave NDVI usable. Display RGB is never an input.

Require full delivery mask coverage and the [HLS v2 quality byte](https://lpdaac.usgs.gov/documents/1698/HLS_User_Guide_V2.pdf#page=22). Reject missing quality, including 255, and any of bits 0–4 for reserved, cloud, adjacency, shadow and snow or ice. Both high bits set mean high aerosol and exclude all three ratios. Bit 5 flags water. This excludes vegetation ratios while allowing an otherwise valid MNDWI. The Fmask value and reason remain inspectable at a masked sample. An unset cloud flag cannot rule out thin cirrus, haze or terrain shadow.

The [April 2026 S30 known issues](https://lpdaac.usgs.gov/documents/2435/HLS_v2.0_S30_known_issues_April2026.pdf#page=6) describe a convention that labels tiles with the northern CRS and uses negative northing south of the equator. That southern encoding does not qualify for native comparison. Require a consistent hemisphere and verified projected coordinates. A UTC orbit date can differ from the local day. NASA also reports atmospheric inputs from an adjacent day for some observations in eastern Australia and New Zealand. The grid, day and quality checks cannot independently verify those inputs or reconstruct historical quality flags.

Production changes in [March 2025 for swath edges](https://lpdaac.usgs.gov/documents/2435/HLS_v2.0_S30_known_issues_April2026.pdf#page=9) and [June 2025 for lost data](https://lpdaac.usgs.gov/documents/2435/HLS_v2.0_S30_known_issues_April2026.pdf#page=8) did not repair every earlier acquisition. Matching collection labels cannot establish that both scenes received the same screening. The planner flags this risk for observations from June 2025 and earlier. An acquisition day is not a processing date. Check other dates and nearby pixels before interpreting a narrow change along a swath edge.

## Which pixels count

The browser reconstructs the snapped crop from the verified scene, origin, EPSG and requested bounds. It checks a single north-up PixelIsArea GeoTIFF against all four edges and the declared 30 m spacing. The native decoder accepts six interleaved signed 16-bit channels in the requested order, uncompressed or Deflate strips with no predictor. Unknown compression, alternate transforms, conflicting NoData, rendered colors and unexpected bands invalidate the read. An unsupported response cannot manufacture a native observation. For the older five-channel geographic preview, even matching scene and day headers cannot establish the original pixel grid.

Each center on the clipped study layout is projected to the containing native cell. The 192 × 192 cap lets a 16-bit offset address a pixel within an exactly matched crop. The date, scene, tile origin, projection, epoch when declared, crop dimensions, native bands, quality and mapping stay with that live frame only. A copy, a different study or an older file cannot inherit the registration. At most 24 native images retain 10,616,832 bytes of signed samples. Each distinct cropped grid maps up to 25,600 study centers with a further 51,200 bytes of offsets. These are array bounds, excluding the JavaScript objects, chart and display values, decoder buffers and browser overhead.

For a live probe, project the tap inside the property directly onto each retained native grid. A cloudy tap stays cloudy even if the nearest study center is clear. The area summaries, coverage, chart and support checks still use study cell centers. The packaged example labels its study cell center reading separately because it has no retained native crop.

Check the processing details in each date's summary when supplied. A [processing mismatch or incomplete declaration](hls-service.md#processing-compatibility) leaves the two observations available for individual inspection and withholds numerical change.

For paired NDVI, require different days on the same registered S30 v2.0 tile, the same calendar month and a day difference of at most 14 within the month. The applied comparison square restricts the original study centers, including its west and north edges and excluding its east and south edges. At least half the selected samples must have a valid pair, with at least four distinct common native cells. Compute right minus left once per distinct cell, then average. The seasonal screen cannot prove equal crop stage. Grid checks detect declared shifts but have no independent ground checkpoints. Content alignment and resolved detail remain unknown.

Annual NLCD keeps its own edition, year, identity and grid checks. The planner reports how many display centers have classes in both years. A resized export can repeat a source cell. The original cell count remains unknown, so the planner withholds class change estimates and transitions.

A resized live reference can still supply a color map. Look for **Visual only** on its date, probe, legend and data table. The native cells behind that image are unknown. The charts leave a gap for that date, including its percentage of valid greenness samples. A verified grid with every center masked instead reports **0%**. Open the data table to distinguish these cases on a phone.

Only verified dates count toward **Dates with clear centers**. With no verified grid the count is **Unknown**. A verified date next to a visual reference still reports its own indices and Fmask, but the pair cannot support a change estimate. The same-month signal applies the map's support and date checks before presenting a pair of values. Packaged examples retain their labeled local readings.

## Verification

Use Node 24 and the isolated [project environment](../../AGENTS.md). After a build, run `node --test tests/{imagery-hls*,atlas-crops,atlas-comparison,satellite-provider,legend-study}.test.mjs tests/browser/{atlas-annual,imagery-hls-verified}.test.mjs`. The [synthetic 46 m square](../../tests/imagery-hls.test.mjs) places all four study centers in a single native pixel, then moves the square so four native pixels contribute. Only the second placement reports the known +0.500 NDVI. In a second fixture six samples cover four native pixels. The mean is +0.250 after removing repeated samples.

The [visual reference journey](../../tests/browser/imagery-hls-verified.test.mjs) compares a single resized pixel with a native grid carrying the same apparent greenness. It checks the date slider during a drag, the pinned date, the validity chart and table, and a refresh that leaves only the preview.

The [client and Worker round trip](../../tests/imagery-hls-roundtrip.test.mjs) runs both delivery years through the local Worker and a synthetic Planetary Computer transport. Two catalog reads, two item reads and two Deflate strips produce 1,110 paired sample centers in a 32 × 38 crop. A deliberate 15 m shift invalidates the result. The [browser journey](../../tests/browser/atlas-annual.test.mjs) uses synthetic bands on the published example, confirms both area selections and checks that live HLS stays out of print and downloads. No live provider response, real change, crop condition or independent ground accuracy was measured.
