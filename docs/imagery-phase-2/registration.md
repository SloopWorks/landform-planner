# Can these images be compared at this location?

[Decision](../decisions/006-imagery-views.md) · [Delivery contract](interfaces.md) · [Grid checks](../../shared/evidence/imagery-grid.ts) · [Synthetic tests](../../tests/imagery-grid.test.mjs)

Three checks answer different questions. The region determines which services can be offered. The catalog footprint and delivered grid describe where pixels belong. Independent observations are needed to check where features in a photograph actually appear. A sharper image can fail the last check even with a perfect grid.

## Which window qualifies?

The shared code accepts easting and northing in metres. The regional request contract uses northern WGS 84 UTM zones 1–60. The projected rectangle specifies the **outside edges** of the first and last pixels. The projected frame, EPSG code and dimensions determine regional display coverage. A location pin cannot extend it. The browser requires a domestic study for NAIP. The NC four-band option also checks the study center against the regional bounds and requires UTM 17N or 18N. Its separate [analysis window](nc-analysis.md) must fit the current outline’s bounding rectangle and pass the frame checks. Projection follows the [UTM zone convention](https://proj.org/en/stable/operations/projections/utm.html).

- Imagery checks use separate conservative coverage masks. The USGS route checks the contiguous United States, Alaska with the Aleutians unwrapped at the date line, Hawaii, Puerto Rico, the US Virgin Islands, Guam and the Northern Mariana Islands. The FPAC service is restricted to the contiguous mask. A terrain match cannot authorize imagery. The masks do not guarantee aerial coverage.
- Regional masks identify interiors of [named US, Canadian and Balearic program areas](sources.md). They intentionally omit some boundary areas. They cannot replace publisher coverage, explicit review, service authorization, verified primary footprints or individual sample masks.
- The browser and Worker use the installed proj4 implementation to invert each projected corner and the central meridian where it crosses the window. The forward round trip must close within 1 cm. This follows the [property frame consistency check](../property-foundation.md) and measures only numerical agreement.
- A regional rectangle must fit wholly inside the mask. Its geographic envelope can include extra ground when grid north and true north differ. If that envelope crosses the boundary, bisect the projected rectangle along its longer side and check both halves, up to three levels. Reject any remaining ambiguity. Four inside corners alone can hide a concave exclusion.

The catalog must return linear, closed rings in the requested projected frame. As specified by [Esri for ArcGIS polygons](https://developers.arcgis.com/rest/services-reference/enterprise/geometry-objects/), the fill alternates across nested rings. Combine the rings of one feature by symmetric difference before clipping to the window. This preserves disconnected parts, holes and islands even with inconsistent winding. A shared edge or corner contributes zero area. The reader permits up to 32 rings, 2,048 vertices per ring and 4,096 vertices per feature, within the catalog budget.

For a complete analysis crop, each selected footprint must intersect the window and their union must leave no uncovered area. A geographic overlap cannot prove the response contains valid samples. The decoder must still check data type, band order, actual fill and masks. A display preview can retain partial coverage.

## Does the delivered grid match?

The [OGC GeoTIFF 1.1 standard, sections 7.3–7.4 and example F.2.1](https://docs.ogc.org/is/19-008r4/19-008r4.html) defines tie points, axis directions and the projected CRS code. The delivery validator supports an explicit north-up `PixelIsArea` grid. A single tie at raster origin and positive pixel scales specify the transform. An adapter can explicitly allow a north-up matrix with no concurrent tie or scale. Rotation, shear, reversed axes, point samples and ambiguous transforms fail closed.

With zero-based column and row, evaluate the actual pixel center in the delivered frame.

```text
dx = (east - west) / columns
dy = (south - north) / rows
easting  = west  + (column + 0.5) * dx
northing = north + (row    + 0.5) * dy
```

Check both dimensions, both starting edges, both opposite edges and the accumulated scale discrepancy along each axis. Use the smaller of 1 mm and 1% of the finer delivered spacing for the **whole** window, consistent with the existing millimetre test for OneMap crops. A small per-cell error can otherwise displace a distant seam. Loading this grid never changes the survey.

A standard WGS 84 UTM code implies its datum and metre units. Conflicting datum, ellipsoid, unit or projection keys invalidate the delivery. No transformation between datum realizations or epochs is inferred. Preserve a declared [coordinate epoch](https://gdal.org/en/stable/user/coordinate_epoch.html) from GeoKey 5120 or a separately verified declaration. Require agreement if both are supplied. A required epoch cannot be missing. An unknown epoch stays unknown. Flight date is a different observation.

The browser keeps the validated coordinate epoch with each temporary aerial observation. A zoom crop of the same tile must declare the same value or leave it unknown on both reads. The original PNG has no epoch. If a crop adds, drops or changes the declaration, the browser discards that crop and considers only eligible fallback samples. A match alone cannot establish photographic alignment. The separate [NC four-band reader](nc-analysis.md) also preserves a declared GeoKey 5120. The synthetic test combines a 2018.25 coordinate epoch with a 2025 tile year and an unknown flight day.

Keep a numeric [GDAL NoData tag](https://gdal.org/en/stable/drivers/raster/gtiff.html) distinct from an absent tag, including an explicit zero. Reject malformed values and conflicts with an expected declaration. Apply the provider's masking rule before resampling or computing an index. This validator covers projected UTM GeoTIFFs. The packaged State Plane imagery and the global satellite reader have separate registration contracts.

## Is the photographic content aligned?

Use only distinct, independently observed, stable points withheld from fitting. Confirm identity, reference, epoch and units separately before comparing the original image coordinates to surveyed easting and northing. The estimator cannot prove independence from an input flag. Never use interpolated positions, a fitted control, a projected suggestion or the delivery corners themselves as independent evidence.

`imageryCheckpoints` reports the root mean square of horizontal distances and the largest distance in metres, over every supplied check. It does no fitting, translation or outlier removal. The following are screening thresholds in this planner. They provide no survey certification or population accuracy estimate.

| Observation | Result |
| --- | --- |
| No independent checks | Grid only. Count zero, unknown residuals. |
| Fewer than four distinct checks or incomplete spatial spread | Grid only if within tolerance. Report available residuals. |
| One or more checks in each outer corner quarter along both axes | Checked only if RMS is at most half the smaller pixel spacing and no residual exceeds that spacing. |
| Exceeded threshold, repeated identity or location, invalid input or a fitting control | Reject the alignment claim. Never move the survey to compensate. |

The [selector](../../landscape/imagery-choice.ts) rechecks the count and errors for both `grid` and `checked` observations. It uses the finer of the reported native and delivered pixel spacings. A reduced overview cannot make a failed check pass. A verified grid with no checkpoints still has unknown local alignment.

For a positive count, RMS must be at most half a pixel. One checkpoint could account for the entire sum of squared errors, so the largest possible error is **RMS × √count**. If the maximum is missing or null, this bound must be at most one pixel. If supplied, the maximum itself must be at most one pixel and lie between the RMS and that bound. The selector allows relative rounding of 10⁻¹² only when comparing the two summaries. Both pixel limits apply without rounding tolerance.

On a 1 m grid, four exact matches and one 1.05 m error give an RMS of about 0.470 m. That RMS alone leaves a possible 1.05 m error, so the selector rejects the observation. A different set of five checks with the same RMS and a verified maximum of 1 m passes. The [selector tests](../../tests/imagery-choice.test.mjs) cover the preview, point probe, window eligibility and streamed detail.

One half pixel corresponds to the distance from a center to its nearest cell edge. The maximum check also detects isolated offsets hidden by the average. Use the original observation grid. A resampled thumbnail would change these thresholds. The checks do not authorize measurement from rendered RGB.

The synthetic 1 m grid has four independent fixture points. Exact agreement gives 0 m RMS. Moving one by 0.5 m gives 0.25 m RMS and a 0.5 m maximum. A uniform 2 m shift gives 2 m RMS and fails. An isolated 1.1 m shift among five checks also fails despite RMS below 0.5 m. No independent photographic control was supplied for the published example or a live delivery. **Local photographic accuracy remains unknown.** Before interpreting an apparent change, compare stable features on both sides of a seam. If they disagree, withhold the change and verify the feature in the field.

Publisher documentation reviewed 29 December 2026. Reproduce the synthetic checks with Node 24 in the [isolated environment](../../AGENTS.md).

```sh
node --test tests/imagery-{choice,grid,optics,contract,raster,zoom}.test.mjs
```
