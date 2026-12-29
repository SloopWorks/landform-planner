# Which field checks would change a decision?

This offline experiment tests the [prediction proposals](../catalog/layer-ideas.md#test-the-predictions) on deliberately small synthetic cases. **None of the five candidate rules beat its baseline** on Brier loss or mean absolute error in these fixtures. Keep all five experimental. A forecast disagreement can guide a visit, but cannot establish a blockage, soil saturation, plant condition or frost damage.

Run from the repository root with Node 24.

```sh
node --test tests/field-validation.test.mjs
node explorations/data-sources/validation/synthetic.mjs
```

The second command emits one JSON record per target with scores, calibration and visit reasons. No account, location, download or model training is involved. The hard-coded thresholds exercise the evaluator and have no field calibration.

## One-day forecasts

Compare a forecast made at a fixed UTC time with a separate observation exactly 24 hours later. Record inputs available at issue time, including corrections, units, edition and source lineage. Freeze the rules before opening the observations.

| Target | Baseline and experimental change | Independent check |
| --- | --- | --- |
| Water backed up at a crossing after rain | Flag concentrated flow on a complete terrain route. Also require a mapped road barrier for the candidate. Abstain at a gap. | Check both ends and record standing water upstream. A [road above a culvert can remain in a DEM](https://www.usgs.gov/ngp-standards-and-specifications/lidar-base-specification-digital-elevation-model-surface). Verify obstruction separately. |
| Water still present | Expect standing water seen at issue time to persist. Lower the forecast if an outlet was observed. | Repeat the same field observation at the same spot. An unchecked outlet stays unknown. |
| Loss of live cover on a restoration plot | Assume no loss. Flag a decline of at least 0.15 in matched, clear, calibrated NDVI at the same growth stage. | Revisit fixed quadrats and compare field cover to the prior season. Record a loss of at least ten percentage points as the event. Check harvest and seasonal effects. |
| Volumetric water content at 5 cm | Carry the last reading forward. Add 0.002 per forecast mm of rain, capped at +0.05 and a final fraction of 1. | Read a separate probe at 5 cm. [NOAA USCRN](https://www.ncei.noaa.gov/access/crn/measurements.html) is a possible station reference where the depth and time match. Verify saturation separately against local soil observations. |
| Air temperature at 150 cm | Use the issued temperature forecast. Subtract 2 °C in a mapped hollow. | Compare time-matched hollow and upland loggers at the stated height. A cold reading alone cannot establish crop damage. |

## Separation and scoring

The [fixture](synthetic.mjs) reserves the west block for development through December 2023. The [evaluator](evaluate.mjs) rejects any repeated development site or block, forecasts less than 365 days after that cutoff, duplicate site and issue pairs, later inputs and observations sharing a predictor source ID. It checks target, site, UTC time, unit, depth or height, confirmation, method, quality and a trial-specific 5 m uncertainty limit. Suspect or missing observations contribute to the unverified count only. Missing predictor support causes abstention. Abstention here measures the availability of a paired comparison. A baseline alone could still be available when rain or barrier data are missing. The synthetic records use an aggregate predictor ID and cannot detect a reused station inside a blend or a duplicate reading under another site name. A real trial needs separate source IDs, versions and issue times for every component, rejection of any shared observation lineage and deduplication by instrument, observation time, target and support. Before a field trial, independently audit station aliases, catchment boundaries, actual sensor footprints and shared upstream inputs. Keep private records outside the checkout.

For each target six fictional sites span two withheld blocks and April 2025 and 2026. One observation is missing. One of five verified cases lacks a usable forecast, giving 20% abstention. Both methods are scored on the same four cases. Empty comparisons and empty calibration bins return null. Binary rules assign 0.25 or 0.75 and flag at 0.5. Each calibration entry below shows observed events over cases in the low and high forecast groups respectively.

| Event | Brier loss, baseline → candidate | False positives / false negatives, baseline → candidate | Calibration, baseline → candidate |
| --- | --- | --- | --- |
| Crossing | 0.1875 → 0.3125 | 1 / 0 → 1 / 1 | 0/1, 2/3 → 1/2, 1/2 |
| Persistence | 0.1875 → 0.1875 | 1 / 0 → 0 / 1 | empty, 3/4 → 1/2, 2/2 |
| Vegetation | 0.1875 → 0.1875 | 0 / 1 → 1 / 0 | 1/4, empty → 0/2, 1/2 |

| Measurement | Mean error, forecast minus observed | Mean absolute error | Root mean square error |
| --- | --- | --- | --- |
| Moisture (m³/m³) | +0.0025 → +0.0300 | 0.0225 → 0.0300 | 0.0240 → 0.0418 |
| Air (°C) | +0.5 → −0.5 | 1.5 → 1.5 | 1.732 → 1.732 |

Choose visits before seeing outcomes. Check missing evidence and disagreements first, then sample flagged and unflagged controls at equal effort. Count misses on controls, including sites where both methods agreed. The crossing candidate missed a positive case despite the absence of a mapped barrier. Vegetation traded a miss for a false alarm. Set acceptable costs and minimum coverage with field crews before evaluating independent sites in another season. Four synthetic pairs cannot estimate real accuracy.
