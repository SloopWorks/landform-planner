# Which aerial pixels can appear in a preview?

[Delivery contract](interfaces.md) · [Grid and checkpoints](registration.md) · [Selection](selection.md) · [Reader tests](../../tests/imagery-raster.test.mjs)

A preview can show a sample only where the pinned tile and the delivered data both support it. A matching grid establishes the location of a pixel in the requested frame. Photographic alignment, visible ground detail, haze, occlusion and clarity remain unknown without independent evidence. A smaller output pixel alone gives no additional optical detail.

## Checking the US overview

The browser requests `mask=1` from the [US imagery route](interfaces.md#aerial-requests) for the original image and each direct crop. This asks for PNG32 within the existing 8 MiB response limit. The browser checks the requested dimensions and the 8-bit RGBA header, then decodes the image. It withholds transparent, partly transparent and all-black samples. A JPEG, RGB-only PNG or older response without a verified alpha channel can still supply a visual original. It cannot win a sample, supply a fallback date or authorize direct sharpening. Another registered read can establish its own support. The [codec benchmark](overview-codecs.md) measures the cost with the published example.

If there are gaps, the browser retains one bit per original sample to identify them. An intersecting catalog pin with matching service, ID, record date and native spacing can remove more samples. Clip both the original centers and the new comparison centers to its footprint, including interior holes. The displayed preview and Atlas then use a permitted neighbor or leave a gap. Restoring the raw original does not restore support at a clipped point. In that case only the separately checked preview can request sharper detail. No photographic accuracy follows from a matching footprint or an opaque pixel.

The [masked overview and direct crop](interfaces.md#aerial-requests) compare each available record digest by ID. This catches replacement of a USGS asset that retains the same object ID, acquisition day and spacing. The first catalog lookup makes the same comparison. Older Workers can supply compatible images without that extension. Once the original supplies a digest, a crop without one cannot sharpen it.

The original can contain several locked tiles. The browser tracks every listed ID and the revision from its first matching record. Within each tile, interior rings can form holes. Across tiles, coverage is the union of the footprints. Apply that union to the original, comparison grid and cached crops. If a complete catalog omits a constituent, even on the first check, the flattened image can no longer supply verified pixels. A revised constituent or a failed revision check has the same effect. Preserve the separately verified neighbors. A truncated catalog or an outage alone cannot establish a withdrawal.

A smaller direct crop may cover fewer pins. A repeat covering the entire original frame cannot lose a pin. A crop wholly inside a known covering footprint cannot report only partial footprint coverage. Padding outside the original frame can legitimately fall beyond the edge. An explicit contradiction in these checks, the ordered IDs, native spacing, record day or identity withdraws the original before a [sharper project save](../../tests/imagery-naip-save.test.mjs) or display update. A missing header, a gap in a new crop or a canceled request alone cannot establish a correction.

## Reading a window

The [Worker](../../worker/providers/imagery.ts) requests a projected nearest-neighbor TIFF with a fixed band order and LZ77 compression. [Esri's Export Image reference](https://developers.arcgis.com/rest/services-reference/enterprise/export-image/) describes the options. The returned file still has to pass the [TIFF reader](../../landscape/imagery-tiff.ts). A response can be unavailable even when its catalog record is eligible.

- Before expanding the raster, check a single classic TIFF directory, the [north-up pixel-edge grid](registration.md), explicit projected CRS, dimensions, band layout and block ranges. Recheck both axes against native sampling, allowing 0.000001 m for numerical rounding. Report the larger delivered pitch in metres. Reject a shifted grid, additional image or mask directory, missing or overlapping blocks, or unexpected decoded size.
- A request can deliver up to 5 MiB and 1,024 × 1,024 pixels. Check up to 4,096 strips or tiles. The existing block limits are 16 MiB each and 64 MiB in total including padding. Read one block at a time, either uncompressed or Deflate with optional horizontal differencing. Bound the output and discard tile padding. Cancellation stops pending decompression or row processing. An incompatible browser or codec leaves that read unavailable.
- Accept interleaved unsigned 8-bit RGB. Copy the original channel bytes to opaque display pixels. An explicit associated or unassociated alpha must equal 255 for the sample to contribute. This avoids unpremultiplying or blending fractional coverage. Withhold unspecified extra bands, palette images, alternate photometry and unsupported color transforms including ICC profiles. Untagged RGB uses the browser's ordinary display interpretation. No color calibration, sharpening or seam blending is applied. See [TIFF 6.0, sections 6 and 21 and the ExtraSamples field](https://www.itu.int/itudoc/itu-t/com16/tiff-fx/docs/tiff6.pdf).
- A declared [GDAL NoData value](https://gdal.org/en/stable/drivers/raster/gtiff.html#nodata-value) must be one unsigned byte. Withhold a sample if any required channel matches it. Publisher channel fill applies even when the TIFF omits the tag. Ontario SWOOP 2025, DRAPE 2024 and SCOOP 2023–24 exclude zeros in any required channel. Elsewhere a lone zero channel can be valid when zero is unreserved. Always treat all-black display RGB as possible padding, even with opaque alpha. This can remove real black pixels. Reject auxiliary GDAL metadata, which can carry a different [multiband NoData rule](https://gdal.org/en/stable/user/raster_data_model.html). Unsupported masks can exclude an entire read. Undeclared nonblack fill inside a reported footprint cannot be identified reliably.
- The separate NC analysis operation requires four bands in the pinned red, green, blue, near-infrared order. It rejects declared alpha and keeps the fourth byte intact. A missing channel yields a zero tuple. The caller checks complete support before local use. Neither display RGB nor the TIFF structure establishes reflectance calibration, ground accuracy or comparability between dates.

### Sampling a cached window

Find the delivered source cell under each new center. For an enlarged preview, the source cell’s own center identifies a retained copy of its color, alpha and day. A second nearest-neighbor lookup on the preview alone can move a mask edge. A regional read fits both axes of the comparison grid, even after reserving space for multiple scenes. An original PNG larger than the grid can lose a full column in the preview. When that PNG is needed for fallback, decode the authorized local blob again for the crop and release it. This uses temporary memory without another provider call. Recheck the study, URL and dimensions before use.

The [library tests](../../tests/imagery-library.test.mjs) track a one-column hole and a color ramp through 256 and 800 pixel originals, a 512 pixel tile, a 640 pixel comparison and a cropped 26 pixel window.

## Footprints and flight days

The [display reader](../../landscape/imagery-raster.ts) tests projected sample centers. It sorts crossings from all footprint rings together and keeps alternating spans. Holes, islands and disconnected parts work with either winding. Shared edges use the same half-open rule as the planner's point-in-ring check. Outside centers are transparent with zero color. A later nearest-neighbor copy onto a different grid with the same outer edges must pass the destination footprint again. Copying an available neighbor cannot expand coverage or change the delivery pitch.

The District of Columbia 2025 release has a published flight day. NAIP tile dates identify and rank related records. They cannot establish a local flight day or satisfy a day or season filter. Keep Connecticut, Kentucky and Oregon release intervals at their published precision. Indiana and North Carolina use the selected record's year. The start and end of a year bound the period. Neither establishes a flight day.

For North Carolina, use only exposure polygons matching the record year and intersecting the requested frame. Coincident polygons can establish one day when they agree. Conflicts, missing coverage and invalid pixels keep code zero. Positive codes index the sorted list of days with actual support, starting at one. At a resampled center, the original sample and the destination polygon must agree before the day survives. An exact-day view therefore leaves a gap across an uncertain seam. No tile filename enters the preview.

A first North Carolina lookup can return a photograph during a flight service outage. If the incomplete catalog has fewer than 12 items and no exposure records at all, a later complete lookup can recheck both that same pin and the photograph under the remaining budget. The undated image stays in place until the fresh image and its first flight map pass together. A complete empty map or later withdrawal cannot use this recovery path.

Flight maps can change while the photograph revision stays fixed. On a repeated lookup of the same pin, keep a day only where all distinct reviewed maps agree. A new claim on a previously undated center leaves it undated. A replay of an earlier map cannot undo a conflict. The same rule applies to fresh crops and locally retained samples. If date evidence disappears or the pin would exceed 64 total exposure records, retain only undated color for that pin. Reopen the study to evaluate a new set of records independently. The [browser replay](../../tests/browser/imagery-exposure-refresh.test.mjs) moves the seam, checks the active day on a phone and reopens a previously rendered Atlas comparison.

A change to the primary tile itself has a different effect. A revised pin, a missing pin in a complete repeat catalog or an HTTP 409 at zoom withdraws the earlier image, its footprint and its exposure records. This cancels its open crops and invalidates comparisons. A limited catalog cannot establish removal from an omission. An ordinary outage does not revoke previously verified samples. The [revision replay](../../tests/browser/imagery-revision.test.mjs) checks both outcomes with an exact day selected and an Atlas comparison open.

## Isolated checks on 29 December 2026

| Synthetic input | Observed result |
| --- | --- |
| Two adjacent footprints across a sharp red-channel step and a softened version | Exactly one contributor at every tested center. Maximum sample error at the join was 0 digital levels. The largest adjacent step stayed 200 for the sharp row and 60 for the soft row. |
| One 8 × 4 mask fixture with fill, black padding and partial alpha | 12 of 32 samples retained. Zero false valid samples and zero missed valid samples relative to the declared screen. |
| Eight columns remapped to sixteen across a flight boundary | Two outside centers per row removed. One additional center per row lost its conflicting day and qualified for neither exact date. |
| 1,024 × 1,024 Deflate image at 0.5 m delivered sampling with two flight polygons | 576,198 encoded bytes. 4 MiB RGBA plus 1 MiB day codes. Zero color or date mismatches across five reads and 5,242,880 center checks. |

Offline Chromium 161.0.8219.4 took 55.5, 21.8, 12.9, 18.4 and 14.5 ms for those five full reads, including registration and masking. The median was 18.4 ms. These timings exclude transfer, rendering and the validation loop. Retained bytes exclude temporary buffers and browser memory. The edge fixture checks preservation of known samples. No live service, independent photographic checkpoint or field target was tested. Actual optical resolution, provider behavior and field accuracy remain unverified.

Use Node 24 and the [isolated environment](../../AGENTS.md).

```sh
LANDFORM_OFFLINE_BROWSER=1 node --test tests/imagery-raster.test.mjs tests/private-ortho.test.mjs
node --test tests/imagery-{library,grid,contract,inspect,choice,window}.test.mjs
```
