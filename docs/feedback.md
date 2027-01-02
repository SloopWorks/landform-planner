# Feedback and updates

Open **Info → Feedback & updates** in the hosted planner. If you are signed in, the same control appears in **Projects → Profile**. The panel opens over the current map or profile. Use **Escape** or the close button to return to the control that opened it. Closing discards the draft.

## Send feedback

1. Choose **Report a bug** or **Request a change**. Choose an action and a description only if both match. If either differs, choose **Other** for human review. **Add a tool** also goes to human review.
2. Write up to 2,000 characters. Leave out addresses, names and private property details. An optional PNG must be at most 4 MB, no larger than 4,096 pixels on either axis and at most 8 megapixels. The editor copies the pixels into a fresh PNG of at most 2 MB. Check the visible details yourself.
3. Select **Review** to check the note, categories, image if selected, build and channel. Use **Edit** to change the draft. Only **Send feedback** on the review screen submits it.
4. A receipt confirms acceptance. If the reply is lost, choose **Try again** to retry that same report. Closing stops the local upload. A report already accepted cannot be recalled from this screen.

Guests and sessions without verified delivery access see **Preview only**. Saved offline studies do not include the reporting panel. No map, study, location, file name, logs or account details are attached automatically. Access checks use the existing web session. The receipt stays visible for the current confirmation. The planner keeps no receipt history, draft queue or feedback analytics.

## How the choices work

Your selections alone can start an automated task. The task uses a sample study. Your note and optional image stay available to the authorized reviewer. The coding agent receives a preset interaction and acceptance criteria.

| Area | Interaction the agent can check |
| --- | --- |
| Fit area | Pan the map and use **Fit study area** to restore the outline. |
| 3D to Map | Orbit in 3D and return to the same study in Map. |
| Toggle layer | Switch one overlay, reopen Layers and check its state. |
| Cancel flag | Start a flag in Edit, then cancel without saving it. |
| Guest panel | Open and close the guest sign-in panel. |
| Other | Send the report for human review. |

For example, choose **Other** for a problem with the Map button itself. **Fit area** is specific to recentering the study.

## Read updates

**What’s new** lists general changes for the installed build and earlier versions. The **New** badge clears for both launch buttons when you read the latest entry. The read marker is in memory for this page and account only. Reloading or changing accounts clears it. Cancel a pending draft before switching to the history.

## Implementation and verification

The shared web host and editor come from the revision and digests in [the component lock](../landscape/vendor/swip-feedback/swip-feedback.lock.json). The public build includes the browser host in the landscape bundle and loads the editor on demand. The browser verifies the template digest before opening a same-origin frame. The Worker adapter stays under `worker/platform/swip/`. The build checks the bytes of all three source files. Update the lock and sources together using the reviewed component exporter with its separate `--worker` directory. Never hand-edit these files or the generated bundle.

[The product adapter](../landscape/feedback.ts) supplies the two code lists and privacy hint. The release document cannot enable submission. Delivery uses a grant scoped to the original browser session, checked on every submission and retry. The page closes the editor on account changes, denied delivery and page exit. A new editor requires a fresh grant.

Run `npm run build`, `npm run typecheck` and `node --test tests/browser/feedback.test.mjs tests/platform-feedback.test.mjs tests/platform-feedback-runtime.test.mjs` with the local test prerequisites in [AGENTS.md](../AGENTS.md). The browser tests intercept requests and use only the packaged study and synthetic reports. Set `LANDFORM_FEEDBACK_SHOTS` to a private output directory for desktop and phone screenshots.
