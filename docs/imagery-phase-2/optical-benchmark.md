# How much detail survived the mosaic?

The synthetic overview resolved 1 m bars. Two adjacent tiles resolved 0.25 m bars across the same area. With blur and haze, a tile sampled every 0.25 m resolved only the 2 m bars in this test. **Sampling alone could select the less detailed image.**

Reproduce with Node 24 in the [isolated environment](../../AGENTS.md). The [experiment](../../scripts/imagery-benchmark/optics.mjs) prints JSON with candidates, dates, decisions, coverage, transects and checkpoint results. The [tests](../../tests/imagery-optics.test.mjs) assert the expected values.

```sh
node --test tests/imagery-optics.test.mjs
node scripts/imagery-benchmark/optics.mjs
```

The experiment creates RGB GeoTIFFs in memory using synthetic pins under the `usgs-naip` display contract. It runs `decodeAerial`, `mapPlane`, `clipAerial`, [`chooseImagery`](selection.md) and `composePixels`. It stops at the composed bytes before canvas or GPU filtering. No provider, imagery export or saved study is involved. The overview alone is a control on the same chart. See the [separate baseline](baseline.md) for the original checkout and Transou.

## Fixed target and scoring rule

The 32 × 16 m rectangle contains 8,192 output centers at 0.25 m spacing. Overview 100 has 1 m native and delivered spacing. Each of its 512 samples repeats at 16 centers. Western 201 and eastern 202 have 0.25 m native and delivered spacing, except for one eastern delivery reduced to 0.50 m. Coarser samples use rounded area means. On 29 December 2026, the synthetic catalog records dated 12 June 2025 and 12 June 2023 were 565 and 1,296 days old respectively. Flight days and photographic age remain unknown. Zero classified clear samples means no classification was available.

In each half, sample the red channel on rows 12, 20, 28 and 36. Alternating dark and light bars have values 32 and 224 and widths 0.25, 0.5, 1 and 2 m respectively. Each row spans 32, 16, 8 or 4 complete pairs per half. The score is the smallest signed difference between the light and dark bar means in any pair. Missing samples withhold that row. Require at least 96 byte levels (half the target contrast) on that row and every wider pattern. Equivalent spacing is the narrowest passing bar width, half the line-pair period. This fixture rule tests one orientation and phase at four widths. It cannot establish a sensor modulation transfer function, reflectance or field resolution.

For the join, row 48 increases by one byte level per column. The expected values at columns 63 and 64 are 95 and 96. Each sample error is the observed value minus its reference. The step error is the observed east-minus-west difference minus one. All three errors below are signed red-channel byte levels. A gap has no step estimate.

| Case | West / east winners | Opaque centers | Fallback centers | Equivalent m west / east | Sample errors west / east | Step error |
| --- | --- | ---: | ---: | --- | --- | ---: |
| Overview alone or most recent | 100 / 100 | 8,192 | 0 | 1 / 1 | −1 / +2 | +3 |
| Finest detail | 201 / 202 | 8,192 | 0 | 0.25 / 0.25 | 0 / 0 | 0 |
| Eastern delivery at 0.50 m | 201 / 202 | 8,192 | 4,096 | 0.25 / 0.50 | 0 / +1 | +1 |
| Eastern brightness +12 | 201 / 202 | 8,192 | 0 | 0.25 / 0.25 | 0 / +12 | +12 |
| Eastern NoData or absent tile | 201 / 100 | 8,192 | 4,096 | 0.25 / 1 | 0 / +2 | +2 |
| NoData, 2023 record collection | 201 / gap | 4,096 | 0 | 0.25 / unknown | 0 / unknown | — |
| Exact day, 12 June 2023 | gap / gap | 0 | 0 | unknown / unknown | unknown / unknown | — |
| Eastern blur and haze | 201 / 202 | 8,192 | 0 | 0.25 / 2 | 0 / +8 | +8 |
| Same data with measured support supplied | 201 / 100 | 8,192 | 4,096 | 0.25 / 1 | 0 / +2 | +2 |

Each half contributes 4,096 centers when covered. Fallback marks a lower-ranked source where the preferred tier lacks a usable sample. A reduced eastern tile can carry that flag even when it beats the overview. The NoData case encodes fill value 249. The absent case omits the eastern plane from selection. Only the unrestricted view can retain the overview underneath.

The overview uses the 2025 catalog record. The two adjacent tiles share the 2023 record date. Neither record establishes the flight day of any pixel. The recent preference selects the overview on its later catalog tile date. Filtering by the 2023 collection preserves only the valid western tile. Asking for that exact day leaves the entire view empty.

The blur uses horizontal weights 1, 2, 3, 2, 1 divided by nine, then mixes in 25% gray at 128. Its contrasts were 16, 16, 80 and 112, versus 192 at every width for sharp tiles and 0, 0, 192, 192 for the overview. The decoder supplies no optical estimate. A separate replay measures each plane against the chart and supplies those widths as `resolvedM` to the selector. Only that replay demotes the degraded tile. The +12 brightness step leaves bar contrast unchanged.

## Alignment can fail even when the join is smooth

A separate full-frame 0.25 m image (301) contains four individually coded marks near the corners. Read their positions from the decoded samples and compare with four held-out synthetic reference positions using [the checkpoint screen](registration.md). Keep every check. Fit no transform. Moving the contents two columns east leaves the GeoTIFF grid unchanged.

| Image | Measured checks | Over one pixel | RMS / maximum residual | Selected fine centers |
| --- | ---: | ---: | --- | ---: |
| Aligned | 4 | 0 | 0 / 0 m | 8,192 |
| Shifted, grid evidence only | 0 | unknown | unknown | 8,192 |
| Shifted, checks supplied | 4 | 4 | 0.50 / 0.50 m | 0 |

Before checks, the displaced ramp had errors of −2 on both sides and a zero step error. Even the finest repeating pattern retained full contrast while the next width inverted. The checks reject the displaced image and preserve the overview. Scientific analysis withholds all 8,192 RGB samples even for the aligned image. The replay supplies evidence explicitly. A live image without independent checks and a known optical target still has unknown content alignment and resolved detail.
