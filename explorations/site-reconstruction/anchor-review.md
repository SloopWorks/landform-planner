# Review of property alignment research

27 December 2026 · [Research](anchor-networks.md) · [Synthetic experiments](anchor-experiments.md) · [Registration guide](registration.md)

The review covers the two research documents and the new link in the guide. The task was to investigate alignment accuracy and propose experiments. It did not change the lab or application. The tests below describe the local working tree, which contained changes beyond commit `c655432`. The hashes identify the reviewed text and the local inputs to the registration experiment.

| File | SHA-256 |
| --- | --- |
| anchor-networks.md | `f098c123087623725168ba3bb2399db0c4a242887277241470f48f40d7738a5d` |
| anchor-experiments.md | `fc6a51c9a15bab8ad409f37e0f1f8c29c0d3501ad0da42d0880399234103eb3d` |
| registration.md | `bb24579c479b983d6db7f2af7d1fe6ec8e1bf0e9774d343c99d30f423dc2484a` |
| lab/register.py | `24cbd09c5f06e94210a356809c9abc94a23b6f40e2f49adb338d0e2dc087111d` |
| lab/test_capture.py | `e31e5513f496e3641d8c318c817973ccfeb8d3b7bc63a6547524fb1df05a9e45` |
| lab/fixture.py | `97e3d4683bb457aec817bcdccad8aec185ec7fdda8e18b96d97b33d1252d739d` |

## Decisions

Codex coordinated separate multiview geometry, land evidence and coordinate systems, and research verification work. Two independent read-only Codex reviewers received the candidate without author history. Both checked the final document digests.

- **Correctness · SHIP.** `adversarial_reviewer` requested a distinction between two crossing passes and two point matches, and the exact 3–48 observation range per survey mark. Both were corrected. The reviewer rechecked the direct visual alignment proposal and the shared survey shift result.
- **Simplification · SHIP-AFTER-TWEAKS.** `simplification_reviewer` requested the shared reference error example beside the baseline comparison. The main table now includes it. The reviewer confirmed all findings resolved.

## Evidence and limits

The executor ran all three Python examples from the appendix using the lab requirements and Python 3.12. Each reported value reproduced. The lab's original camera, original survey, registration and Gaussian suites passed 46 tests. Original matching and table tests passed 12. The original-photo browser and synthetic planner verification journeys passed.

In an isolated working-tree copy, Node 24 dependency installation, typecheck and the Cloudflare dry run succeeded. The default unit suite passed 630 and skipped 12. The browser suite passed 105 and skipped 2. A focused offline browser and model rerun passed all 129 selected tests. The repository pack, local document links and whitespace were checked. No live-provider or physical-device result is claimed.

Only the first experiment exercises the existing registration solver. The other two calculate uncertainty under assumed noise models. No field accuracy, improved bundle adjustment, sensor fusion, drone survey, learned matcher or Gaussian pose refinement was validated by these checks.
