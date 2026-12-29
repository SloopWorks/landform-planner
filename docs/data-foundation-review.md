# Geographic evidence verification

[Implementation guide](data-foundation.md) · [Acceptance criteria](data-foundation-plan.md) · [Original measurements](../explorations/data-sources/architecture/evidence.md)

Local verification on macOS arm64, Node 24.13.0. Base commit `f61e9e0f56e8dd29afd9028a4c617e9cc7da667a`. The implementation, existing research and built assets were captured in Git tree `8d800cab83760424b6d4bf783e67cb4b375e170f` using a temporary index. This review record is separate. Checks ran in a disposable checkout of the tree. No changes were staged in the author's index.

## Review record

| Review | Disposition |
| --- | --- |
| Intake, design and plan | The brief, interaction review and test plan scoped existing annual land cover, weather and watershed products, independent site layers and current-project storage. |
| Independent correctness, round one | `adversarial_reviewer` blocked the first tree `ae7cdf1`. TIFF missing values inside a valid codebook, WBD cooldown on full refresh, WBD with empty primary, regional soil retry and partial cover tile retry all gained fixes and tests. Follow-up on `0a1bfc8` identified a misleading completion message while waiting for a service. The corrected tree passed re-review. |
| Privacy and storage | `privacy_security_reviewer` found the printable sheet could retain live land-cover pixels. The sheet and key now use filtered evidence. The reviewer cleared local implementation and reserved publication and deployment for the operator. The save form discloses weather and imagery information. |
| Independent simplification, round two | `simplification_reviewer` requested named operation options, one complete-series sum, shared byte budgets and reuse of existing date-frame selection. All four changes were applied and reconfirmed. Correctness, visual and privacy reviews reconfirmed their dispositions on the same final tree. |
| Science | `land_steward` flagged equal counts with different missing months. The comparison now treats absent totals as unavailable. The new series identifies precipitation, and partial satellite coverage cannot round up to complete coverage. |
| Visual review | `design_director` accepted the desktop and narrow phone views. After scrolling to Year on a small screen, the cancellation message can be above the visible controls. It remains in the status region. The test covers completed maps, keyboard selection, retained dates, controls and attribution. |

The independent `api_verifier` returned GREEN for the local checks on the corrected tree. The API review caught strict v1 clients rejecting new snapshot fields. Current project readers negotiate an extended representation. A legacy read gets the original shape. Stale full writes cannot silently drop protected evidence. Scene coordinates retain their existing definition and wire layout. The generated comment now explains the foot conventions.

## Measured behavior

The five synthetic clipping fixtures in `node scripts/benchmark-annual.mjs` matched the reference test on all 128,000 cells. The 1,024-vertex case took **5.7 ms median and 5.8 ms p95** over 25 runs. The earlier 772.5 ms measurement was a layout probe. Neither number measures an entire page or an upstream service.

The following results are median / p95 milliseconds from `node scripts/benchmark-evidence.mjs`. Chromium 159.0.8154.6 ran one software 2D page at a time, with 10 new contexts per viewport, WebGL off, local synthetic 160 × 160 TIFFs and no network or CPU throttling. Timings start in an open Atlas and include two animation frame opportunities. The pending message row measures the DOM update.

| Operation | Desktop 1440 × 900 | Phone viewport 360 × 800 | Browser requests |
| --- | --- | --- | --- |
| First requested year | 68.05 / 70.9 | 64.9 / 73.2 | 1 |
| Next year in the study | 59.25 / 67.9 | 66.8 / 68.0 | 1 |
| Pending history message | 12.3 / 13.7 | 13.2 / 14.4 | Part of the history action |
| First additional frame with history stalled | 82.5 / 83.9 | 81.45 / 82.7 | 3 started, 1 returned |
| Divider interaction | 49.1 / 49.3 | 49.0 / 49.5 | 0 |
| Year slider | 47.8 / 48.1 | 47.6 / 48.6 | 0 |
| Cancel history | 32.55 / 33.5 | 32.4 / 32.5 | 0 |

Each successful response carried 26,600 body bytes. Numbers count browser requests. The Worker can separately request catalog metadata to verify an item. No long tasks of 50 ms or more overlapped the measured actions. Median retained JavaScript heap growth after collection across a whole round was 307,944 and 307,942 bytes respectively. These figures exclude startup, actual network latency, peak process memory, GPU presentation and physical phones or headsets. The terrain browser journeys check the order of first use, late alignment, cancellation, throttling and access loss with controlled imagery responses.

## Local verification

The executor cleared inherited service, artifact and toolchain overrides. The browser suites used synthetic providers and the approved packaged example. D1 and R2 tests used isolated emulators. The Worker check used a dry run. Optional live geology and soils lookups were disabled.

| Command | Result on the reviewed tree |
| --- | --- |
| `python3 .agents/check_pack.py`, `npm ci`, `npm run typecheck` | Passed |
| `npm run schema` and `npm run build` | Two passes in the same clean checkout. No generated drift. |
| `LANDFORM_OFFLINE_BROWSER=1 npm test` | 734 passed, two opt-in live checks skipped |
| `npm run check:cloudflare` | Dry run passed without new service bindings |
| `LANDFORM_OFFLINE_BROWSER=1 npm run test:projects` | 67 passed, including current and legacy D1 reads, stale replacements, access checks, private media, damaged payloads and interrupted saves |
| `npm run test:collaboration` | Two passed, including the desktop owner, mobile viewer, Quest client and same-account tabletop handoff in the host harness |
| `npm run test:browser` | 115 passed, two hosted-only cases skipped |
| `npm run test:terrain-detail` | 11 passed |
| `git diff --check` | Passed. Every verification step left the disposable checkout clean. |

The suites overlap. Counts are per command. The first development run timed out on the offline editor, drainage intervention and mobile AR journeys under heavy host load. Each passed in the clean run with the existing assertions. The hosted-only skips cover remote outage recovery and synchronized date selection. The disabled live checks cover geology and soil profiles. The offline catalog validator separately found 219 source entries and 56 jurisdiction entries. It does not check link availability or license currency.

## Scope of this review

The original review reserved the following for the release operator — the current-project citation and imagery metadata, location disclosures for Worker-mediated providers, changes to precise shared caching and corresponding public notices. Old precise cache entries are no longer looked up and may remain until their prior expiry. Repeated reads can cost provider quota. Follow the [migration and rollback guide](project-service.md) for 0007 in the integrated release, including draining old writers. No production migration, cache purge, deployment, publication or device installation is part of this verification. A citation helps identify a result. It cannot recover unavailable source bytes. Hardware, real upstream availability, production limits and legal permission for additional uses remain separate checks.
