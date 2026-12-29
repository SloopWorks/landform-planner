# Review record

[Recommendation](README.md) · [Design](design.md) · [Evidence](evidence.md)

**Scope.** Research on the local `research/public-geographic-sources` branch against application revision `f61e9e0f56e8dd29afd9028a4c617e9cc7da667a`. Reviewed December 28, 2026 local time. Some reference checks were December 29 UTC. The executor was the coordinating Codex session. Separate passes covered intake, client, service, schema, land use, source mapping, local database plans and external references. The author did not grant review approval.

## Candidate identity

Run this command from the repository root. It hashes the file manifests in order. This receipt and the earlier geographic catalog are outside the packet.

```sh
shasum -a 256 explorations/README.md explorations/data-sources/architecture/README.md \
  explorations/data-sources/architecture/design.md explorations/data-sources/architecture/evidence.md \
  explorations/data-sources/architecture/probe.mjs | shasum -a 256
```

| Candidate | Digest |
| --- | --- |
| Initial | `abf7b66b31590ea0a409bbdba8d5e26c1da88aab391f8c3cd32ba512a914a774` |
| After correctness and privacy changes | `146389d9cc193a665b31bd7d1ce554db7b97832367e1783cc374f505bf59fbd4` |
| After example clarification | `35d16672c8601e5d11a7039137d2f522aa508c0c901c40e738d3a4e9e2cd28ef` |

## Independent review

Named reviewer contexts received the frozen files, constraints and sanitized verification evidence separately from the author. The reviews cover the research and proposed acceptance cases. There is no runtime or release approval.

| Reviewer | Findings and disposition |
| --- | --- |
| `adversarial_reviewer` | Initial FIX-FIRST. Fixed two P1 findings. Preserve selection by frame identity as years arrive. Require independent evidence of the year and an independent marker for mandatory manifests. Clarified the P2 distinction between sample order and revision checks. Recheck on the corrected packet returned SHIP. |
| `privacy_security_reviewer` | SHIP. Added recipient authorization and location minimization before regional fallback. Treat digests, IDs and support as potentially identifying and isolate references across properties. Confirmed the corrected packet. No central hub commitments were verified. |
| `research_verifier` | Confirmed the cited platform, HTTP and conversion claims. Replaced a rounded conversion table with NIST's exact definitions and specified database instance scope. |
| `simplification_reviewer` | SHIP-AFTER-TWEAKS. Added the one requested example showing the distinction between a throttled failure and caller cancellation. |

All three independent reviewers reconfirmed the final digest. Correctness and privacy returned SHIP for the research. The simplification reviewer confirmed the requested clarification with no remaining tweaks.

## Checks and limitations

Node 24.13.0 with inherited Landform overrides unset. Browser runs used `LANDFORM_OFFLINE_BROWSER=1`. No changes to application files, deployed services, data retention, migrations or customer data.

| Check | Result |
| --- | --- |
| `python3 .agents/check_pack.py` | Passed. |
| `npm run typecheck`, `npm run build`, `npm run check:cloudflare` | Passed. The Cloudflare command performed a dry run. |
| `npm test` | 648 passed, 2 opt-in live checks skipped, no failures. |
| Targeted platform, Atlas, property, scene, offline, field units, terrain, project grid and workspace tests | 122 passed, one failure at [workspace.test.mjs line 409](../../../tests/browser/workspace.test.mjs#L409). |
| `npm run test:browser` | 108 passed, 2 hosted checks skipped. The same workspace assertion was the only failure. This run completed after the packet reviews. |
| Local document references and whitespace | 111 relative links and anchors resolved. `git diff --check` passed, including a separate check of untracked research via a temporary index. |
| [Offline characterization](probe.mjs) | Completed. [Results](evidence.md#reproduce-the-experiments) include deliberately simulated failures. These observations are separate from regression test pass counts. |

**Additional parity check.** A separate one-off Node run checked the same scanline inclusion rule against the current layout. It used the published Transou frame at requested spacings of 10, 30 and 90 m, plus 64 seeded synthetic outlines with varying radial lengths, shifted origins, non-square extents, winding and repeated endpoints. All 210,494 cell positions, masks and index ordering matched, including 67,481 inside cells. This extra check covered more geometry than the five reproducible Chromium timing cases. It did not measure real device performance.

**Workspace failure.** The test [selects Proposed border](../../../tests/browser/workspace.test.mjs#L404), removes the last annotation, Long stroke, and expects a blank selection. The result was `line-1`. The [documented behavior](../../../docs/workspace.md#L135) and [selection handler](../../../landscape/site-model.ts#L804) preserve the current mark across unrelated changes. The assertion appears stale. In a separate change, check that Proposed border remains selected by identity, then remove that selected mark and require an empty picker and cleared media. No test was relaxed here.

**Limits.** The probe uses simulated responses. Public documentation checks establish general constraints only. Hosted D1 performance, production throughput, end-to-end recovery, provider availability, per-route legal approval, real phones and headset behavior remain unverified. No sharing, connector, retention or deployment authority is implied.
