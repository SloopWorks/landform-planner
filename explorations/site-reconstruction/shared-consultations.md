# A shared site visit, from first sketch to field check

**Proposal · December 2026** · [Progressive property mapping](progressive-mapping.md) · [Current project sessions](../../docs/workspace.md) · [Quest](../../docs/quest.md)

## What the team shares

An owner at home reviews a patio at full scale in VR. A designer moves a corner in a browser plan. A field partner later opens the same numbered corner on a phone. All three need to know which design they are looking at, what changed, what was measured and what needs checking. They can sit in different rooms, use different units and see different amounts of photographic detail.

Use a common survey frame, an explicit design revision and permanent feature identities. Keep cameras, room placement, tracking, magnification and personal visibility preferences local. One participant may point to the outer corner while another inspects its elevation profile. A participant can choose **Follow selection** to focus on the same object, or **Present** to offer a named viewpoint, visible layers, comparison option and scenario time. Never steer someone else's headset or move a field overlay in response to a remote camera.

Today [projects](../../shared/project.ts) support roles, presence, pointers, persistent pins and paths. Room updates are periodic. Saved plan changes require a reopen. Saving replaces the current project revision. Room marks live separately. Current private captures stay local. The design below would add live drawing, versioned alternatives, review history and a separately authorized way to share eligible visual assets.

## A consultation with a concrete decision

1. **Prepare.** Pick an existing-ground revision. Mark a threshold and the intended outlet for verification. Show survey date, aerial date, coverage gaps and independent check results. If no one is on site, leave the checks open. Start with the ordinary project terrain and aerial.
2. **Talk and point.** Use an existing call. A viewer points to a tree they want to keep. An editor paints a keep-clear area and saves the owner's intent as a design constraint. This is a planning preference, with no claim to locate roots. A draft brush preview expires unless committed.
3. **Compare.** Sketch a 5 × 4 m patio. Create a second option extending its east side by 1 m. Keep a site flag fixed while the design corner moves. Both clients highlight the overlap between the larger option and the painted area. Hiding the paint does not remove the constraint. The designer can also shorten, rotate or reposition the proposal.
4. **Test grading.** Define the desired finish plane and the build-up below it separately. Compare existing, proposed finished and excavation surfaces in section. Show cut and fill with their area of valid support. Compare existing and proposed drainage under the same storm assumptions. Label pending results until the corresponding scenario finishes.
5. **Decide.** Save the chosen option, assumptions, unresolved issues, responsible people and a dated view. A client can confirm the preferred concept while leaving field checks open. A later edit creates a new revision for review. Never carry acceptance forward to a changed design.
6. **Check and return.** The field partner takes a numbered plan, offsets, reference levels and a list of questions. Record independently observed coordinates or levels, date, method and uncertainty separately. Compare observations against the selected design and flag differences. Bring a better source survey into a separate project under the current survey rule. Compare explicitly before adopting any geometry.

## Different marks have different meanings

| Intent | Stored geometry and behavior |
| --- | --- |
| Point during a conversation | Expiring project-space hit or selected feature. Discard mismatched revisions. |
| Identify a physical object | Fixed survey coordinates with source, date and uncertainty. A new terrain tile must not silently move a measured reference. |
| Attach a comment to a design | Object and revision ID plus a semantic anchor such as east corner, edge midpoint or distance along a line. Keep the original location for history. Flag a missing or ambiguous anchor after an edit. |
| Paint a region | Ordered brush samples in plan coordinates with physical radius, operation, layer, target surface and revision. Cache tiles for display. Keep the stroke editable. |
| Draw a proposed line | Ordered stations with offset, grade or elevation rule. Distinguish horizontal length, length along a surface, and elevation change. Break at missing ground. |
| Plant a row | Proposed centers, spacing, count, species assumption and separately sourced mature spread. Show shade, clearance and drainage checks independently of existing canopy. |
| Propose digging or grading | Save the design boundary, breaklines, levels, slope constraints and target surface. Preserve the baseline. Generate separate cut, fill and water results. |

For a brush, offer **Highlight**, **Record observation**, **Constraint** and **Design** as distinct intents. A yellow patch could mean “discuss here”, “ponding seen on this date”, “keep clear” or “plant here”. Color alone conveys none of those meanings. Before a sketch contributes to a quantity, turn it into reviewable dimensioned geometry. Before it changes a model, show its specific proposed inputs and require confirmation. Painting soil color cannot establish conductivity.

Each device resolves its own ray or tap against the chosen surface. Send the resulting project-space coordinates. A hit on canopy or an ambiguous reconstruction needs an explicit ground or feature choice. Never anchor durable work to a splat index, display triangle, screen pixel or headset room coordinate. Keep control marks used for alignment distinct from ordinary project flags.

## Quantities and accuracy

For a fictional level-plan rectangle, a 5 × 4 m footprint has 20 m² of horizontal area and 18 m of perimeter. Extending it to 6 × 4 m gives 24 m² and 20 m. For a hypothetical uniform 100 mm vertical layer the corresponding geometric volumes are 2.0 and 2.4 m³. Neither estimate specifies a construction thickness, edging length to purchase or a delivered material quantity.

| Question | Basis and limits |
| --- | --- |
| How much paving? | Report plan and sloped surface areas separately. Deduct openings. Use an explicit unit size, layout and waste allowance for purchase estimates. Measure edging only on selected edges. |
| How much excavation? | Integrate positive existing-ground minus excavation-level differences over supported ground. Integrate the opposite sign separately for required fill to that surface. Track finish layers separately. Disclose gaps, soil assumptions, reuse, disposal, compaction and bulking. |
| Is the fall adequate? | A hypothetical 2% fall over 4 m is 80 mm. Compare against independently checked threshold, outlet and intermediate levels with suitable uncertainty. Geometry alone cannot establish that water will drain. |
| What does uncertainty change? | A uniform 50 mm error in existing ground relative to a fixed design across 20 m² changes net volume by 1 m³. A common shift of both surfaces cancels. A constant vertical offset also cancels from a relative fall. Check tilt and local residuals independently. |

Show design dimensions, ground evidence, photographic registration and current AR alignment separately at each selection. A crisp image may hide a height error larger than the intended drop. [USGS calibration guidance](https://pubs.usgs.gov/publication/ofr20231033/full) explains the role of independent checks. When uncertainty cannot support a decision, retain the concept and report the missing check instead of a precise field quantity.

Print a revision ID, feature IDs, dimensions, offsets to known references, assumed levels, units, uncovered areas and verification status. Use appropriate independent survey and construction layout checks. Field AR is advisory. Invalidate placement after tracking loss, drift or recentering. Preserve the existing [field](../../docs/field-ar.md) and [Quest](../../docs/quest.md) limits. Confirm underground services through the applicable local process before excavation, including planting. See [US guidance on 811](https://www.phmsa.dot.gov/safety-awareness/811-day) and [Penn State Extension on tree siting](https://extension.psu.edu/planting-trees-in-your-community-forest).

## Make collaboration additive

| Stream | Data and consistency |
| --- | --- |
| Presence | Share a display identity and deliberate pointer or presenter selection on opt-in. Drop late previews. Expire on departure or disconnect. Keep raw gestures, audio, physical locations, room imagery and tracking off the project stream. |
| Shared drawings | Persist authored operations with unique retry IDs, project and layer scope, survey identity, design and object revisions, geometry, units and intent. Order commits on the server. Batch a completed brush stroke into one operation. |
| Design revisions | A named option references a retained base revision plus edits. Pin source versions, calculation settings and result IDs to every reviewed option. The current project revision counter alone cannot recover an overwritten base. |
| Derived products | A confirmed edit invalidates dependent estimates, conflicts, sections and scenarios. Redraw affected tiles. Recompute connected drainage where needed. Share one reviewed calculation result per revision and label its computational source. Never calculate new material quantities on a decimated headset display. |

Keep the existing v1 pin and path contract. Introduce independently versioned capabilities alongside it with validators and cross-client fixtures in `shared/`. Unsupported clients retain ordinary project viewing. Identify missing design layers, disable incompatible writes and prevent review acceptance from an incomplete view. Never let an older save erase newer objects. Start with the existing polling mechanism for committed changes. If latency warrants streaming, send short-lived previews and ordered change notifications, with a snapshot and sequence cursor for recovery.

Commit independent marks concurrently. If two editors move the same corner, present both versions for resolution. Make erasers target identified strokes or a bounded set from a known layer revision. Undo one authorized operation without removing someone else's later work. On reconnect, reconcile server state and permissions before offering a pending draft. A revoked participant cannot continue reading, writing or reconnecting. Stop presenting stale shared content. Keep a local draft only where the privacy policy allows.

The Worker must check current project membership and role on every operation, bind writes to the applicable revisions and enforce author or owner deletion rights. Viewers can point. Editors can propose changes. Reserve access management and any future asset publication for the owner. Distinguish meeting decisions from construction authorization. Add D1 tables only with a retention, revocation and deletion plan. High-frequency previews should not create persistent rows per frame.

### Photographic participation and conversation

Keep raw captures, camera records and local models private by default. A future separately authorized sharing workflow could let the owner preview a clipped, redacted derivative, its date, extent, gaps and intended audience. Review recognizable details and content outside the boundary, including in splats viewed from unexpected angles. An eligible recipient can stream only authorized tiles. Gate the manifest, thumbnails, tiles and byte ranges on the Worker. Revoke future requests and remove dependent cached assets where possible. Disclose that existing downloads cannot be recalled.

Keep a common geometry fallback so a tablet can join without the photographic package. Participants should see when another device lacks a referenced layer. Use a separate call for the first release. A future voice channel would need independent participation and mute controls. Keep speech out of the project API and make all actions possible without a microphone.

## First delivery and tests

1. Add shared selection, named issue flags, a painted constraint layer and two dimensioned patio options. Compare the 2D plan and 3D tabletop, including linked corners and estimated quantities. No photographic publication is required.
2. Add revision review, field-check records and a printable plan. Then connect site grading, planting and storm comparisons to explicit scenario changes.
3. Add authorized photographic views and large-scene streaming once common geometry and role checks pass. Verify frame timing and independent physical alignment on actual devices.

Test with synthetic projects. Have a browser editor resize a patio while a Quest viewer points to the same corner. Confirm that only the design anchor moves, a hidden keep-clear area still reports the conflict, and the previous quantity becomes stale. Retry a stroke, interrupt a preview, edit the same corner concurrently, undo an earlier stroke, reconnect with missed changes and revoke membership mid-session. Test missing heights, inconsistent units and different survey frames. Verify a guest, an unsupported client and a participant without photo access receive no private data. Changing splat quality, display exaggeration or table scale must never alter a measured value.
