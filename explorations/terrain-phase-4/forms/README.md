# Synthetic terrain interpretation · 2026-12-30

This lab measures how well known shapes survive a change in sampling. All inputs are generated locally. The experiment is separate from the planner and has zero independent field checkpoints.

At 0.05 m vertical noise, the 0.60 m deep trough passed the inspection threshold 100 times at 0.5 m spacing and 26 times at 2 m. The 8 m crown cleared 2 m in every 2 m trial, yet its height RMSE was 2.95 m. A visible feature can still have a poor height estimate.

Finer spacing also amplifies noise on the smooth control. At 0.15 m noise the plane's grade RMSE was 9.50 percentage points at 0.5 m pitch and 1.24 at 4 m. Keep spacing, noise and measurement support visible together.

## Replay with Node 24

From the repository root, run the following commands. The JSON includes signed bias (estimate minus truth), RMSE, nearest-rank absolute p95, absolute maximum, valid and total counts, plane controls and inspection counts. The test checks the rounded table against a fresh run.

```sh
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA
cd explorations/terrain-phase-4/forms
node --test benchmark.test.mjs
node benchmark.mjs
node benchmark.mjs --table
```

## Results

Pitch and vertical noise standard deviation (σ) are metres. Each result is RMSE in metres except grade (percentage points) and shade (0–1 intensity). The last five columns also give **hits / false alarms**, each out of 100, at known locations. Every trial had full support.

| Pitch | σ | Profile | Grade | Shade | Relief | Depression | Ditch | Terrace | Road bench | Canopy |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0.5 | 0 | 0.016 | 10.099 | 0.043 | 0.041 | 0.044 · 100/0 | 0.057 · 100/0 | 0.007 · 100/0 | 0.000 · 100/0 | 0.259 · 100/0 |
| 0.5 | 0.05 | 0.038 | 10.608 | 0.050 | 0.054 | 0.067 · 100/0 | 0.095 · 100/0 | 0.048 · 100/0 | 0.046 · 100/0 | 0.267 · 100/0 |
| 0.5 | 0.15 | 0.104 | 13.269 | 0.083 | 0.154 | 0.140 · 96/0 | 0.192 · 88/0 | 0.142 · 96/1 | 0.137 · 93/2 | 0.300 · 100/0 |
| 1 | 0 | 0.058 | 19.117 | 0.081 | 0.133 | 0.154 · 100/0 | 0.180 · 100/0 | 0.041 · 100/0 | 0.014 · 100/0 | 0.963 · 100/0 |
| 1 | 0.05 | 0.067 | 19.138 | 0.082 | 0.129 | 0.162 · 100/0 | 0.212 · 95/0 | 0.061 · 100/0 | 0.050 · 100/0 | 0.965 · 100/0 |
| 1 | 0.15 | 0.118 | 19.381 | 0.088 | 0.157 | 0.213 · 81/1 | 0.296 · 68/0 | 0.144 · 99/2 | 0.145 · 91/2 | 0.976 · 100/0 |
| 2 | 0 | 0.146 | 27.182 | 0.110 | 0.283 | 0.398 · 14/0 | 0.408 · 34/0 | 0.208 · 83/0 | 0.109 · 100/0 | 2.952 · 100/0 |
| 2 | 0.05 | 0.152 | 27.255 | 0.111 | 0.289 | 0.400 · 14/0 | 0.441 · 26/0 | 0.213 · 78/0 | 0.118 · 95/0 | 2.949 · 100/0 |
| 2 | 0.15 | 0.182 | 27.370 | 0.112 | 0.310 | 0.420 · 16/0 | 0.515 · 23/0 | 0.248 · 72/1 | 0.168 · 77/1 | 2.946 · 100/0 |
| 4 | 0 | 0.274 | 29.998 | 0.133 | 0.432 | 0.540 · 0/0 | 0.551 · 0/0 | 0.394 · 0/0 | 0.355 · 25/0 | 5.803 · 54/0 |
| 4 | 0.05 | 0.277 | 30.029 | 0.133 | 0.436 | 0.543 · 1/0 | 0.563 · 0/0 | 0.391 · 1/0 | 0.355 · 23/0 | 5.809 · 54/0 |
| 4 | 0.15 | 0.298 | 30.078 | 0.133 | 0.450 | 0.557 · 1/0 | 0.588 · 2/0 | 0.389 · 18/0 | 0.360 · 19/0 | 5.822 · 54/0 |

## Protocol and limits

- Each condition uses the same 100 seeded subcell offsets in east and north. Each grid node gets one uniform error within ±√3σ, reused across queries. Each target and its sloping plane control share offsets and errors. The canopy top and bare ground have separate noise streams on the same synthetic grid, date and vertical frame.
- At 65 fixed stations 0.125 m apart, compare a bilinear section to an analytic wave, tilted background and narrow Gaussian trough. Relief is maximum minus minimum along those 8 m. Fit a plane to each complete 3 × 3 neighborhood and interpolate gradient components. Compare grade and northwest 45° hillshade with analytic derivatives. Missing support suppresses a reading. The 6,500 station errors per condition share observations within trials.
- Test a 0.60 m Gaussian bowl (width parameter 0.8 m) and long trough (0.48 m) against opposite pairs 2 m away. The bowl score takes the smaller of the two mean drops to center. The trough score subtracts absolute along-axis drop from cross-axis drop. The terrace score subtracts a 2 m rise predicted from a 12 m span from the actual 2 m rise. The road bench score reverses this sign to measure flattening on a 25% cross slope. Compare each score with the same contrast on the analytic form. An inspection candidate needs 0.30 m contrast. Canopy uses surface minus ground at the crown center with a 2 m screen.
- These thresholds describe this experiment only. Known centers and axes make the task easier than finding shapes on a map. Controls omit clutter, registration errors, occlusion and correlated survey artifacts. Counts describe these trials only. Neither hits nor misses establish site conditions, a feature's origin, water movement or tree identity. Check the section against independent ground measurements, inspect crossings and outlets, and verify the canopy and bare ground separately before relying on the interpretation.
