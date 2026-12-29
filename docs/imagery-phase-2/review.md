# Review record for the imagery design

29 December 2026 · WI-637 base `33f054c1becab244620a5dd946eb2f80bd4853ed` · [Design](design.md) · [Plan](plan.md) · [Acceptance evidence](baseline.md)

The executor used independent named Codex contexts without author history, writing access by role, credentials or writable memory. The initial design was returned by a separate interaction specialist and accepted by `design_director`. The reviews below cover the proposed work. The branch and any deployment require separate review.

| Review | Finding | Disposition |
| --- | --- | --- |
| `adversarial_reviewer` · FIX-FIRST | An unsupported renderer could show conflicting pixels on an exact day. | Show neutral terrain until the mask is ready or the user restores Original overview. Include WebGL recovery. |
| Same round | Four output indices could represent one native HLS observation. | Require native identity on both dates, proof of transform and sampling, and a 46 m repeated-cell counterexample. |
| Same round | Error translation and fusion fallback could hide a refusal. | Carry terminal denial through catalog, range, NC analysis and zoom. Require zero subsequent disclosure. |
| Same round | Zoom counters and full-size retained planes lacked a common limit. | Separate nonrenewing study counters for acquisition and visible imagery. Exercise exhaustion and the 24 MiB plane limit. |
| Same round | A synthetic selector could pass even though the real service never queried intersections. | Include the complete catalog, decode, fallback and displayed contributor test. |
| `privacy_security_reviewer` · FIX-FIRST on v2 | A slow or empty US query could contact another recipient. | Stop at USGS. Require a named action before FPAC, satellite or regional lookups. Include NC analysis. |
| `adversarial_reviewer` and `privacy_security_reviewer` · SHIP on v3 | Both reconfirmed the corrected proposal. | Local isolated work only. The land steward separately confirmed the need for native support proof and conservative interpretation of display photographs. |
| `simplification_reviewer` · SHIP-AFTER-TWEAKS on v3 | Avoid scattered date-selector reads and duplicate regional metadata. | Use one study selection, separate local comparison positions, shared geometry and provider definitions, and the existing budgeted reader. |

The executor supplied the checked role pack, the original 42 focused passes and the seven new checks with five expected failures. The v3 review manifest has SHA-256 `fd050ba1b89d32710017ed4e621e1ccbe4b753b3a00ec215ef5b2037a4e95fed`. Its original file hashes follow. Later implementation evidence is separate.

```text
064bbf1cd82ec93234d6b3330b192bf49324fa96354a2bbfae91d1b95febf297  docs/work.md
6f257cc10b4d9a87fb50dd443da3345f1f25ec3b28cd2faef4a547195281a7e4  docs/decisions/006-imagery-views.md
453d40379b97e73d6a236fcfcdd76a22f76a9340817d701f86152a43f5ed9102  docs/imagery-phase-2/design.md
0a8f39c092452d26fa36f1d81738340f9e9478115994745d173ccb678eeb1aa0  docs/imagery-phase-2/plan.md
fe07acf2079f316066f7b3a4471fb7ef652337b07de375663111ee7756c05719  docs/imagery-phase-2/baseline.md
7c2def211a058ecfef86c43ed61ee5a20cffeb955480606ea0cde0a8cc8e1dfe  tests/imagery-phase2.test.mjs
1dcbdb10007f0d2c92f4233fb4529c3eb361d7d80ddcea99c06d73cf9db11ff3  tests/fixtures/imagery-choice.json
```
