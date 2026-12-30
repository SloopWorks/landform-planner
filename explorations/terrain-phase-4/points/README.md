# Synthetic ground returns

Phase 4 exploration, 2026-12-30. The question is whether two classified strips can support a finer terrain grid without silently moving, filling or mixing observations. This experiment has no file picker, network, catalog, installation or planner path. All points are generated in memory. The terrain, instruments, dates and reference frame are fictional.

## Test design

1. Decode two uncompressed LAS 1.4 point format 6 fixtures under hard bounds of 4,096 points and 128 KiB each. Check the header, declared and actual extents, WKT, counts and lengths. Reject unsupported layouts and interrupted reads.
2. Normalize length units separately for XY and Z. Require an exact match to the synthetic axes, datum, geoid and epoch. Reject shifted coordinates against fixed surveyed targets, without fitting any transform. Compare horizontal displacements to 0.01 m.
3. Keep distinct, usable class 2 returns. Require three positions per 1 m² cell and reject vertical spread above 0.25 m. Test withheld, duplicate, synthetic, overlap, noise, vegetation, building, bridge, spike and empty cells. Never bridge a gap.
4. Compare both strips over two common columns. Require at least eight supported pairs, both columns and both halves of the seam, with maximum absolute disagreement at most 0.05 m. Retain one owner per cell.
5. Require all twelve independent synthetic checkpoint locations with valid ground. Report signed vertical bias, RMSE, nearest-rank absolute p95 and maximum absolute residual. Reject maximum error above 0.05 m. These tolerances are predetermined regression thresholds for the fixture only.

## Reproduce

From the repository root with Node 24, run the following commands. The scripts use only built-in Node modules.

```sh
unset LANDFORM_URL LANDFORM_LIVE_GEOLOGY LANDFORM_LIVE_WELLS LANDFORM_LIVE_SOILS LANDFORM_ARTIFACTS LANDFORM_GRADE_PDF LANDFORM_PROBE_CLASSPATH LANDFORM_JAVA
node --test explorations/terrain-phase-4/points/points.test.mjs
node explorations/terrain-phase-4/points/study.mjs
```

The 12 × 8 m grid has local east and **north** axes. Cell bounds include their west and south edges. Two 7 m strips overlap for 2 m. The west strip owns columns 0–5, the east owns 6–11. Four class 64 targets per strip check horizontal registration only. The strips simulate a tilted surface, a 1 m wide ditch, a 1 m wide ridge and deterministic error. Each normal cell contains three off-centre observations. The reported height is their median. Side-by-side strips are compared before assigning ownership. A missing owner stays missing.

Node 24.13.0 measured 178 and 181 records totalling 12,516 bytes. The fixture retained **90 / 96 cells (93.75%)**, including the ditch and ridge. Missing pulses, withheld-only, overlap-flag-only, bridge-only, inconsistent and duplicate-only cells stayed unknown. The mean was 2.854 distinct eligible ground positions/m² across owner cells before the spread and support screens. Maximum displacement at the eight synthetic targets was 0 m. A 0.04 m horizontal shift with matching header bounds failed.

| Comparison in metres | n | Signed mean | RMSE | Absolute p95 | Absolute maximum |
|---|---:|---:|---:|---:|---:|
| Cell median minus known checkpoint elevation | 12 | −0.008167 | 0.010472 | 0.016 | 0.016 |
| East minus west, same overlap cell | 16 | −0.000750 | 0.008746 | 0.012 | 0.012 |
| Adjacent east minus west across ownership boundary | 8 | 0.078500 | 0.078886 | 0.092 | 0.092 |

Adjacent steps include the true 0.08 m rise. Only the same-cell residual tests strip disagreement. With fewer than 20 observations, nearest-rank p95 equals the maximum. Twelve fixed centre elevations are held out of the LAS records and extraction. They share the synthetic terrain design, provide no independent field observations and cannot establish absolute accuracy. Horizontal targets are also simulated. Interpolation, a correlated vertical error between checks, mislabelled high-density returns, distortions away from targets and real field performance remain untested.

## Feasibility and sources

Primary documentation checked 2026-12-30. No provider query, survey download or right to use a dataset follows from these formats.

- [ASPRS LAS 1.4 R15, 9 July 2019](https://www.asprs.org/wp-content/uploads/2021/04/LAS_latest.pdf#page=15) defines scales, offsets and extent fields. Sections 2.6.7 and 3.2.2 cover the 30-byte record and WKT VLR. This lab linearly scans exactly one supported layout with one return per pulse. A fixed stride enables record offsets but does not tell us which records intersect a footprint. A class or flag can exclude a point even in a covered area. Ignoring overlap-flagged points is a conservative experiment rule.
- [NIST length definitions](https://www.nist.gov/pml/us-surveyfoot) give 1200/3937 metres per legacy US survey foot and 0.3048 metres per international foot. The fixture supplies a separate trusted acquisition and epoch contract plus an exact WKT match. A local offline PROJ grammar check read both horizontal and vertical units. The fictional projected system has no tie to a property. No reprojection, geoid adjustment, date inference from creation time or vertical datum conversion runs.
- [LASzip](https://rapidlasso.de/laszip/) documents lossless LAZ compression. Seekability by geographic bounds requires verified spatial organization. A future decoder would need a vetted codec, exact record parity checks and independent limits on compressed bytes and output. Compressed records fail here.
- [COPC 1.0, Hobu, 2021](https://copc.io/) offers a single-file candidate for range reads. Its first 589 bytes identify the LAS header and info VLR. Octree hierarchy pages use 32-byte entries with offsets and lengths for child pages or LAZ chunks. Before attempting a read, verify object identity, range support and bounds. Include intersecting ancestors. Reject excessive depth, repeated pages and partial chunks.
- [Entwine Point Tile specification](https://entwine.io/en/latest/entwine-point-tile.html) describes JSON hierarchy and additive nodes with several data encodings. A complete footprint needs every intersecting level, including the root. A leaf-only fetch loses observations. Per-node objects require request and total-byte limits. An interrupted traversal cannot support a full-density claim.

LAZ, COPC and EPT are documentation assessments. This run did not measure decompression, remote transfer, peak heap, indexed latency, real-data interoperability or behavior on devices. Synthetic files and decoded points stay in memory and never enter surveys, projects, exports, field or AI state.
