# Inspect relative greenness in North Carolina

[Photography and flight dates](aerial-photography.md) · [Grid checks](registration.md) · [Imagery decisions](../decisions/006-imagery-views.md)

On an eligible live study, open **Info → Terrain & data quality → Review lookup**. Choose **NC OneMap · 2024–27 four-band**. Review the projected rectangle enclosing the study outline, purpose, period and remaining limits. **Search NC OneMap** starts the request and clears the current date filter on success. Opening the review, closing it or choosing **Cancel** before search sends nothing.

Turn on **Aerial imagery** to see the temporary layer. Select **Inspect map center** or tap inside the outline on Map. In 3D, the button samples the camera’s ground target. After panning, press it again to inspect the new point. The probe reports red and near-infrared digital numbers and their relative contrast. For example, red 40 and near infrared 160 give (160 − 40) / (160 + 40) = 0.60. No neighboring pixel fills a hole. **Original overview** restores the starting image. Choose **Scientific analysis** without a date filter to inspect the loaded result again.

## What the color can tell you

An edited outline can enclose a small part of the survey and still have 1,024 columns. The Map image and the 3D texture keep the [delivered grid](../../landscape/imagery-session.ts) at its own outer edges. Row zero is north in both views. Zoom in to distinguish adjacent samples. A screen pixel at low zoom can cover several samples. The probe always reads the selected ground point in the delivered grid. Transparent samples and areas outside the window reveal the underlying map or terrain.

- **Source observation** — the [NC OneMap analysis service](https://services.nconemap.gov/secure/rest/services/Imagery/Orthoimagery_20242027_analysis/ImageServer) describes red, green, blue and near-infrared unsigned bytes. It advertises half-foot pixels and 1 ft RMSE in each horizontal axis. Those statistics describe a program. A coarser crop can lose detail. Independent alignment and actual sharpness at a particular crossing remain unknown.
- **Derived contrast** — relative greenness is the difference between the near-infrared and red digital numbers divided by their sum. The image supplies no verified surface-reflectance calibration or paired quality observations here. The [state program targets leaf-off imagery](https://it.nc.gov/documents/gicc/gicc-2025-2026-annual-report/open#page=10). Season, shadow, moisture, crop stage and processing can alter contrast. Do not assume a growing-season observation. A high value cannot establish crop health or a change in yield. Inspect two similarly lit patches on the ground before interpreting their difference.
- **Flight evidence** — a primary raster ID and catalog date support a tile year. The text in a filename cannot establish when an individual sample was photographed. The Worker requires adjacent selected records to share one tile-date group. The result reports the year and leaves the day unknown. Separate display previews can receive checked [exposure polygons](https://services.nconemap.gov/secure/rest/services/NC1Map_Ortho_Acquisition_Related/MapServer).
- **Missing evidence** — the reader withholds samples outside the outline, explicit fill values, zeros in any band and red or near-infrared values at the 8-bit ceiling. The last guard is conservative because clipping cannot be excluded. The reported coverage counts supported centers inside the outline. It provides no independent cloud or shadow mask.

## Request and lifetime

The [active study](../../landscape/imagery-session.ts) owns the lookup. The [reader](../../landscape/nc-imagery.ts) checks the local NC region, WGS 84 UTM 17N or 18N, projected outer edges, the current study and a maximum side of 12,000 local feet. Live local feet use 0.3048 m. Source pixels are half a US survey foot (600/3937 m) in EPSG:6543. Each axis has 8 to 1,024 cells. The requested spacing never exceeds the source's sampling density. A valid transform supplies a drawing grid without independently locating the photographed objects.

Two same-origin reads share a 15-second deadline and the open study's remaining discovery budget. The first returns up to 12 primary footprints in at most 256 KiB. An incomplete catalog, inconsistent year or uncovered strip stops the lookup. The second requests the pinned image with a 5 MiB encoded limit. The [Worker](../../worker/providers/imagery.ts) rechecks access before each read, validates the source records again and requests a locked, nearest-neighbor, four-band TIFF from the same publisher. No address, account, outline vertices or geographic pin are sent to the provider. The projected rectangle can still identify the study.

The [decoder](../../landscape/imagery-tiff.ts) checks a north-up grid, four interleaved unsigned 8-bit bands, compression and bounded layout. A declared alpha channel cannot substitute for near infrared. The session keeps the original supported bytes and encodes missing samples as a reserved zero tuple, up to 4 MiB within the retained-plane limit. Only the rendered palette uses colors from the [vegetation legend](../../landscape/spectral.ts). No extra zoom request follows. Late values are discarded on cancellation, changed scope or loss of access. A refusal cannot send the area to a different provider.

On a repeat check a different set of primary tiles or revisions clears the earlier result before the new image arrives. Missing or incomplete coverage, a revision conflict or a frame without valid samples clears the old palette and probe values. A transient outage without conflicting evidence leaves the previous reading available with a notice. Replacing the window releases the earlier band data.

The live result stays out of the AI job, project, offline study, print, field tools and exports. A separate AI review uses the registered original provider. The packaged Transou review uses its [embedded 384 × 309 four-band image](../../assets/credits.json), about 5.24 ft per pixel, including for an area around the probe. It makes no live NC request. The [NC GICC report, page 9](https://it.nc.gov/documents/gicc/2022-2023-gicc-annual-report/open#page=13) records the public access policy and limitations. Credit NC OneMap, NC Center for Geographic Information and Analysis and the NC 911 Board. The planner grants no additional output rights for this lookup.

Publisher documentation reviewed 29 December 2026. Synthetic response tests use isolated transports. They do not establish current endpoint availability, provider costs, actual illumination, datum transformation accuracy or local ground alignment.

```sh
node --test tests/nc-imagery.test.mjs tests/fusion.test.mjs tests/imagery-provider.test.mjs tests/imagery-raster.test.mjs
npm run build && node --test tests/browser/{nc-imagery,imagery-nc-grid}.test.mjs
```
