# Sentinel-2 image selection

Reviewed 29 December 2026 · [Decision](../decisions/006-imagery-views.md) · [Baseline](baseline.md) · [Tests](../../tests/imagery-sentinel.test.mjs)

## What the image shows

The browser reads [Earth Search v1](https://github.com/Element84/earth-search/blob/main/docs/collections/sentinel-2-l2a.md) collection `sentinel-2-l2a` through the existing Worker and requests just the relevant GeoTIFF ranges from the reviewed Sentinel COG delivery. This v1 collection spans processing baselines. The route accepts true colour (TCI) and scene classification (SCL) only. Neither a different collection nor an alternate asset host is interchangeable. A selected UTC day can contain several tiles. A selected ID uses a single acquisition tile.

[Copernicus Level-2A products](https://sentiwiki.copernicus.eu/web/s2-products) provide visible imagery at 10 m and a classification at 20 m in WGS84 UTM. The [classification table](https://sentiwiki.copernicus.eu/web/s2-processing) supports the screen used here. Only vegetation (4), non-vegetated ground (5) and water (6) can supply colour. No data, defects or saturation, terrain and cloud shadows, unclassified samples, clouds, cirrus, snow, ice and unexpected values leave gaps. Each output centre is located independently on both grids. A missing TCI channel also leaves a gap. The [TCI encoding](https://sentiwiki.copernicus.eu/web/glossary) reserves zero for missing data and clips bright values for display.

Clear means that the sample passed this screen. The mask can miss haze, aerosols, cloud edges and swath defects. Neighbouring tiles and processing versions can disagree. The browser receives no independent detector footprint, aerosol measurement or ground checkpoints here. TCI is unsuitable for calibrated indices, surveyed comparison or field placement. Report actual resolved detail and horizontal error as unknown. Inspect an unchanged landmark on both sides of a seam before interpreting a visual change.

## Search and display

- The original lookup uses the Worker's recent 370-day search. An explicit lookup sends both UTC days, with a maximum of 370 inclusive calendar days. Exact day and ID requests narrow the interval to that day. The browser also filters the returned dates, identities and collection. Unfiltered legacy responses may omit the collection. A local preview of a loaded day or ID makes no request.
- Each bounding box returns at most 12 hits. A date-line crossing uses two sequential boxes. After deduplication the browser checks at most 12 distinct scenes in total. Lower reported whole-scene cloud percentages schedule reads first. Unknown cloud percentage follows known values. Ties use newer UTC days and then scene ID. At each output centre, the most recent clear day wins and ID breaks a same-day tie. A complete initial view can still improve. Fully masked scenes need no colour read.
- The [STAC projection fields](https://github.com/stac-extensions/projection/blob/v1.1.0/README.md) constrain the native transform and shape where supplied. The browser checks the projected reference, metre units, north-up pixel edges and full footprint, then binds the accepted footprint and epoch to the zoom pin. A mismatched grid fails the read. The classification always uses the base layer. A native mask crop over the 1.1 million pixel limit is unavailable because an unverified pyramid could mix class codes. Colour can use a checked overview. Delivered spacing reports the coarser of the working grid and the colour level read.
- The first useful view can appear while more scenes load. Its observations share the final planes. Search uses the study's remaining 32 starts and 40 MiB, including the catalog and unsuccessful attempts. The local deadline leaves a second inside the caller's 35-second allowance. A study can run out of time, bytes or reads first. A normal outage or limit preserves a usable result. Cancellation, access denial, provider refusal, retirement, throttling or incompatible registration stop the affected read. Visible zoom uses its own shared study budget.
- The retained observations cost five bytes per output centre per useful scene, including the original classification. Stop before the next plane exceeds the remaining 24 MiB allowance. At 768 × 768 a fresh session holds eight such scenes. At 1,024 × 1,024 it holds four. Decoding buffers and the displayed texture are additional transient allocations. The inspector reports checked scenes, the selected search period and the stopping reason even if the entire returned set is cloudy. Another observation may exist beyond these limits.

Only the contributing pins determine the original overview, credit and dated pixel counts. Other usable dates stay in the revocable browser inspection. The [existing delivery rules](sources.md) apply. Credit includes “Contains modified Copernicus Sentinel data” and the contributing years. No new storage, redistribution, training or provider permissions are implied.

### Zoom and inspection

A zoom window uses the requested edges and its final output centers. The original view checks only its contributing pins, newest first. It retains a two-byte lookup per visible pixel for the pin, SCL and valid-color flag, so a different finer winner has its own date and class. In a reviewed comparison, the selected day, ID and season restrict the competing pins. Each window checks them within the remaining allowance. The [registered renderer](rendering.md#verified-gaps-at-zoom) shows terrain where the finer mask excludes every sample or all eligible colors are missing. A verified empty mask avoids a color read. A window wholly outside a known tile needs neither read. An unavailable read can leave a labeled overview fallback.

The terrain and imagery eligibility masks differ. For instance, a U.S. and Canadian border property can have a U.S. elevation survey while the full image frame falls outside the eligible USGS mask. In this case the browser skips automatic imagery. The user can still review an eligible satellite search.

## Isolated observations

The six-scene fixture reached 64/64 clear centres with 13 reads and 15,866 body bytes. The first day's view retained 16/64. A separate 12-date fixture with eleven wholly masked scenes reached the twelfth with 14 reads including the catalog and just one TCI read. At 1,024 × 1,024 the all-clear 12-date fixture stopped at four retained observations, 20 MiB, 17 reads and 13,644,761 body bytes. These are synthetic transfer counts. They provide no evidence of live throughput, provider cost, availability or field accuracy.

```sh
node --test tests/{global-terrain,imagery-sentinel,imagery-phase2,imagery-remote,satellite-provider}.test.mjs
```

## Leaving room for a regional lookup

For an international study, the browser checks the enabled display deliveries against the entire projected frame locally. Where a regional delivery qualifies, the automatic survey and Sentinel search leave four starts and 10.5 MiB of the original allowance for further review. That covers two 256 KiB catalogs and one 5 MiB image per catalog. The automatic search also leaves room for two observations at five bytes per working cell within the 24 MiB plane limit. The comparison grid accounts separately for any resampled copies. A catalog with several tiles can use the remaining allowance sooner. Opening the study never requests a regional photograph.

The browser checks each prospective range against the remaining allowance and finishes each automatic range in that tile before admitting another one. Actual streamed bytes and attempted starts stay charged. A voluntary stop explains the reserve. A refusal, retirement, throttle or oversized stream still stops discovery. The 35 s deadline and the separate zoom allowance are unchanged. Studies without an eligible regional delivery retain the full automatic search allowance.

In the [synthetic Ontario replay](../../tests/imagery-reserve.test.mjs), the survey, catalog and multi-range reads retained eight complete Sentinel observations from 12 candidates in 28 starts. Explicitly requesting SWOOP 2025 and SWOOP 2020 through the local Worker brought the total to 32 starts and 3,597,481 body bytes. The same input outside the regional footprint retained ten Sentinel observations using all 32 starts. A separate 768 px replay verified room for both regional images after the memory stop. These counts describe the fixtures only. No publisher endpoint was contacted.

The same reservation applies to automatic USGS tile discovery after a USGS overview on a property with eligible regional imagery. The browser checks the catalog and each new image against their full response ceilings before starting. It can still match the original overview to a later catalog entry without another image read. An explicit search can use the remaining budget. It rechecks the catalog and skips previously loaded images. A study outside regional coverage has no such reservation.

In the [synthetic USGS replay](../../tests/imagery-auto.test.mjs), a 640 × 640 overview plus 11 of 12 new USGS tiles left space for two reviewed NC editions with exposure masks. The 14 observations retained 23,756,800 bytes. When the twelfth pin matched the original overview instead, all 12 catalog entries were accounted for with 11 new images. In a separate session starting with six reads left, the automatic catalog and one image consumed two. The two NC searches used exactly the remaining four. These tests exercise the browser reader with local responses and synthetic TIFFs.

```sh
node --test tests/imagery-{auto,reserve}.test.mjs
```
