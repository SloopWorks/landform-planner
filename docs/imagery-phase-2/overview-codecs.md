# What does the overview mask cost?

**PNG took about six times the bytes of JPEG in Chromium.** In each crop with gaps, PNG kept all 1,056 missing centers transparent. JPEG made all 1,056 opaque. Both codecs retained every valid center. PNG reproduced every valid RGB value exactly. JPEG's largest channel error was 22 levels on a 0–255 scale.

The [US imagery request](interfaces.md#aerial-requests) adds `mask=1` to ask for PNG32 even when one catalog footprint spans the frame. Previously the Worker requested JPEG quality 90 for that case. Partial footprints already used PNG32. A JPEG from an older Worker remains viewable with unknown support.

| Crop | Valid centers | JPEG bytes | PNG bytes | Extra bytes | PNG / JPEG | JPEG mean absolute error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 512 × 512, full | 262,144 | 106,061 | 627,428 | 521,367 | 5.916× | 2.7153 |
| 512 × 512, gaps | 261,088 | 105,797 | 625,622 | 519,825 | 5.913× | 2.7182 |
| 1,119 × 900, full | 1,007,100 | 394,766 | 2,406,212 | 2,011,446 | 6.095× | 2.2507 |
| 1,119 × 900, gaps | 1,006,044 | 394,511 | 2,403,936 | 2,009,425 | 6.093× | 2.2511 |

The largest PNG used 28.68% of the 8 MiB raster limit and 5.74% of a fresh 40 MiB discovery budget. One decoded RGBA surface required 1,048,576 bytes for the smaller crop or 4,028,400 for the larger crop with either codec. Peak memory also includes temporary buffers and other surfaces.

## Reproduce locally

Two runs on 29 December 2026 with Node 24.13.0 and Playwright Chromium 161.0.8219.4 produced identical JSON. The [experiment](../../scripts/imagery-benchmark/overview-codecs.mjs) uses one offline page and saves no images.

```sh
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA
node scripts/imagery-benchmark/overview-codecs.mjs
```

The input is the published 1,500 × 900 [Transou JPEG](../../assets/transou-aerial.jpg), 420,812 bytes, SHA-256 `1f0c4795c1c7da4d6a36df0de3799aa902a72dc1dd7e989c1ce1f6d61ff2b190`. Chromium crops the decoded image at integer offsets without resizing. The larger crop has an odd width, so the [overview sizing rule](../../live-terrain.mjs) would leave it intact. Each crop starts opaque. The second pass clears a 32 × 32 square in the upper right and a one-pixel column 32 rows long starting at the center.

Both encoders receive the same canvas on each pass. JPEG quality 0.90 flattens transparency onto black. The PNG must contain four 8-bit channels. After decoding, the script checks every alpha and measures absolute error per RGB channel on valid centers only. A JPEG mean of 10 levels or more fails a corruption check. This guard sets no standard for photographic accuracy.

The example already contains JPEG compression. These figures isolate the next encode and decode in Chromium. Supplier encoding, real missing pixels, transfer time, billing and [optical detail](optical-benchmark.md) remain unmeasured here. Keep these bytes separate from the four-byte overview markers in the [transfer test](transfer.md).
