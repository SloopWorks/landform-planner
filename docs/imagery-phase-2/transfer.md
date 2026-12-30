# What did the additional imagery cost?

On the six-scene [baseline](baseline.md), Phase 2 reached **64 of 64 clear samples** with seven extra reads and 7,992 extra body bytes. Its first preview still showed only 16 clear samples. When only the twelfth scene was clear, Phase 2 recovered the whole crop with one colour download. Where the first scene was already clear, the longer search added dates without increasing coverage.

## Replay

Run the [Node harness](../../scripts/imagery-benchmark/transfer.mjs) from Phase 2. Use a local WI-637 checkout at `33f054c1becab244620a5dd946eb2f80bd4853ed` for `BASE`, with dependencies already installed in both checkouts. Omitting the first `--root` runs Phase 2 alone.

```sh
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA
node --test tests/imagery-{phase2,transfer}.test.mjs
node scripts/imagery-benchmark/transfer.mjs --root "$BASE" --root . --iterations 5
```

On 29 December 2026, Node 24.13.0 ran five trials per checkout, reversing order each round. Each output line contains a trial and its zero-based root index. Counts, dates, decisions and byte totals matched across all five runs for each checkout. Timings below are local medians from that run with selected minimum–maximum ranges. The counts and bytes include the 30 December replay after the reader began checking the remaining candidates on a registration error. Other tests were running on the host during part of the replay. Each case starts with fresh synthetic data, 32 discovery reads and 40 MiB, plus a separate 32 zoom reads and 64 MiB. No elevation requests compete for that budget here. All requests stay in process. No live traffic, bills or credentials were involved. Supplier costs, field accuracy and real network latency remain unknown.

## USGS NAIP

Both checkouts run the original request through the Worker using the [ArcGIS fixture](../../tests/fixtures/imagery-service.mjs). Both select the covering 1 m record 100. WI-637 stops there. Phase 2's delivery header enables the same-service search in `beginImagery().ready()`. It reuses record 100, checks both intersections and decodes their GeoTIFFs. A separate zoom requests a 192 m square across the join. Each row gives the extra work for just that step.

| Step | Planner reads | Consumed bytes | Fixture calls | Fixture response bytes | Retained observation bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original on either revision | 1 | 4 | 2 | 400 | — |
| Both neighbours, Phase 2 | 3 | 2,460,476 | 5 | 2,461,418 | 4,915,200 |
| Zoom with both | 2 | 2,459,600 | 4 | 2,460,396 | unchanged |
| East returns 503 during selection | 3 | 1,230,676 | 5 | 1,231,618 | 3,276,800 |
| East shifted 2 m during selection | 3 | 2,460,476 | 5 | 2,461,418 | 3,276,800 |
| Zoom after either failure | 1 | 1,229,800 | 2 | 1,230,198 | unchanged |
| Cancel during first fine read | 2 | 876 | 3 | 1,231,220 | 1,638,400 |

Do not add the planner and fixture traffic. They count the same downloads at different points. Each fine read checks the pin against the catalog before requesting its image. The 400 bytes include the common fixture’s catalog with polygon geometry. The earlier 206-byte baseline used attributes only. The starting revision uses a four-byte JPEG marker. Phase 2 requests `mask=1` and the fixture sends a four-byte PNG marker instead. The harness supplies the original's uniform colour and opaque support in memory. Fine TIFFs are uncompressed. Measure the image bodies separately with the [overview codec experiment](overview-codecs.md). In Chromium an opaque 512 × 512 crop took 106,061 JPEG bytes or 627,428 PNG bytes. Only PNG retained the missing samples in the gapped version. Provider compression remains unknown.

- Each 0.3 m record won 204,800 of 409,600 samples at 0.8 m delivered over the 512 m square. Zoom reached 0.3 m on both sides. The zoom RGBA surface added 1,638,400 bytes and was closed after inspection. No aerial clarity mask or independent checkpoints were available.
- A failed or displaced east image left 204,800 fine samples and 204,800 overview fallback samples. Only the west tile was requested again at zoom. The replacement crop was fully opaque. All west pixels matched the colour of 201 and all east pixels matched 100. After cancellation the fixture still generated the first raster, but no fine image entered the study and the second request never started.
- Recent selected 100 everywhere. Its tile record was 559 days old, compared with 1,296 days for records 201 and 202. Point exposure dates remain unknown. Changing priority and restoring the overview used zero reads.
- Original response medians were 0.7 ms on WI-637 and 1.1 ms on Phase 2. Phase 2 took 516 ms (490–795) for selection and 635 ms (610–1,036) for zoom. Synthetic provider work dominated both, with respective medians of 451 and 462 ms generating fixture responses. These timings exclude real JPEG decode, PNG encoding, browser paint and graphics upload.

## Sentinel-2

The [shared fixture](../../tests/fixtures/imagery-search.mjs) supplies a local catalog, then each checkout uses its own media range handler, GeoTIFF reader and compositor. The first four rows replay the original six-scene inputs byte for byte. Each read count includes the catalog. The byte count covers consumed response bodies. Error bodies discarded by the client and headers are excluded.

| Input | WI-637 reads / bytes | Phase 2 reads / bytes | Clear cells before → after | Retained dates before → after |
| --- | ---: | ---: | ---: | ---: |
| Six, fifth fills the crop | 6 / 7,874 | 13 / 15,866 | 16 → 64 | 1 → 6 |
| Six, all clear | 3 / 4,826 | 13 / 15,866 | 64 → 64 | 1 → 6 |
| Six, colour displaced 2 m | 3 / 4,826 | 13 / 15,866 | 0 → 0 | 0 → 0 |
| Six, all cloud | 5 / 6,682 | 7 / 8,714 | 0 → 0 | 0 → 0 |
| Twelve, fifth fills the crop | 6 / 10,480 | 25 / 31,720 | 16 → 64 | 1 → 12 |
| Twelve, all clear | 3 / 7,432 | 25 / 31,720 | 64 → 64 | 1 → 12 |
| Twelve, only last clear | 5 / 9,288 | 14 / 18,608 | 0 → 64 | 0 → 1 |
| Twelve, all cloud | 5 / 9,288 | 13 / 17,416 | 0 → 0 | 0 → 0 |
| Twelve, colour displaced 2 m | 3 / 7,432 | 25 / 31,720 | 0 → 0 | 0 → 0 |
| Twelve, all masks after first return 503 | 3 / 7,432 | 14 / 7,432 | 64 → 64 | 1 → 1 |
| Twelve, cancel during stalled second mask | 4 / 7,432 | 4 / 7,432 | 0 → 0 final | 0 → 0 |
| Twelve clear, 1,024² | 5 / 3,415,096 | 17 / 13,644,712 | 1,048,576 → 1,048,576 | 1 → 4 |

The small crops have 64 centres. Native and delivered colour sampling are 10 m, with 20 m classification. Among twelve scenes with the fifth clear, 48 centres came from 5 June 2024 and 16 from 12 June, respectively 937 and 930 days old on 29 December 2026. The first day's local preview kept its 48 holes and made zero reads. Screening skipped 11 colour reads when only the last date was clear and all 12 when all were cloudy. Both revisions rejected the 2 m mismatch. Phase 2 continues after an incompatible grid in case a later scene is correctly registered. When every scene is displaced, the extra reads yield no additional coverage. The outage kept the first usable image. In a separate test the second mask never replied. The fixture cancelled the study while the range was pending. Phase 2 had previewed 16 cells after three reads. Both loaders stopped at four reads with an abort and no final image.

For six scenes with the fifth clear, WI-637 returned its partial result in 18.9 ms (17.8–23.2). Phase 2 previewed it after three reads in 7.8 ms (5.6–12.4) and returned full coverage in 43.7 ms (41.4–49.8). When only the twelfth scene was clear, the result arrived in 50.4 ms (46.7–65.0). Times start after synthesizing the TIFFs and end on the first preview callback or final return. The Node canvas records pixels without painting a screen.

Each retained satellite plane uses five bytes per centre for RGBA and classification. The small display planes used 0–320 bytes before and 0–3,840 bytes after. The six-scene case with later clear coverage also used 380 bytes for native support, for a total of 2,300 bytes. Its twelve-scene counterpart used 836 additional bytes for a total of 4,676. The full-size case rose from 5 MiB to 20 MiB, stopping before a fifth plane would exceed 24 MiB. Its Phase 2 preview took 77 ms (72–127) and completion took 279 ms (275–330), compared with 93 ms (86–151) to the single original observation. WI-637 hides its arrays in a closure, so its sizes use the observed date count and one plane per fixture date. Phase 2 sums the display arrays directly. Current runs also report `supportBytes` for native classification, missing-colour bits and any retained RGB boundary strip. Add this value to `planeBytes` when comparing with the 24 MiB limit. The uniform full-size fixture needs no additional mask storage. The separate [Sentinel test](../../tests/imagery-sentinel.test.mjs) has a 49-byte longer catalog on the same full-size grid. These totals exclude temporary decode buffers, the compositor, JS heap and GPU storage. See the [optical chart](optical-benchmark.md) for resolved detail and [rendering checks](rendering.md) for the packaged example.
