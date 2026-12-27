# Projects and shared planning

Explore the sample without an account. [Join the waitlist](https://sloopworks.com/landform/#waitlist) to request an invitation. Enter the confirmation code on the SloopWorks page. This only verifies your interest. A separate invitation enables the live planner.

## Sign in and manage your account

Choose **Sign in**. You can use any method shown that matches your invitation. Provider sign-in opens in another tab so you can return to your map.

- **Email** — Enter the invited address, choose **Email me a code** and enter the eight digits in the same window within ten minutes. For a shared or former address, the code goes to your personal invitation inbox.
- **Google** — Choose the invited Gmail or Google Workspace address. For Workspace, the domain in the invitation must match the organization Google verifies.
- **Apple** — Share the invited iCloud, me.com or mac.com address. To use **Hide My Email**, connect Apple from your profile first.
- **GitHub** — Choose the GitHub account named in your invitation.

To use a different address or private relay, sign in with your invitation first. In **Projects → Profile → Sign-in methods**, choose **Connect** next to Google or Apple. Complete the provider prompt using your own account. You can connect one account from each provider. A connection opens the same Landform profile and projects even when a provider omits your email on a later visit. If your invitation changes you may need to connect again.

**Sign out** ends this browser’s Landform session. Google, Apple and GitHub manage their own sessions. **Disconnect** removes the selected connection and signs out your other Landform browsers and headsets. Your current browser stays signed in. A verified address that still matches a personal invitation can still sign in directly. Contact the operator to change invitation access.

## Save a study

1. Sign in, search for your property, complete the outline and open **Projects**.
2. Choose **Profile** to set a display name, avatar color and default units. Give collaborators the Landform handle shown here. It can differ from your current GitHub username.
3. Choose **Save current property**. Check the study name and outline, name the project, add notes and choose **Save project**. The new property is private. Signing in alone does not upload a study.
4. To reopen a project, select its row under **Saved & shared** or **Other projects**. Confirm only after saving anything you need from the current map. Close the panel to use the map.

Save explicitly after editing. **Save changes** updates the shared project, including its notes. **Save as a new project** creates a separate private copy without the original members or session marks. A second editor saving first will pause your save. Choose **Save a private copy** to preserve your draft or **Reopen saved version** to discard it. A different source survey also requires a separate project.

A saved project contains the outline, survey, available aerial imagery, visible layer choices, plan, trace settings, field designs and landscape edits. Some imagery providers restrict image capture. Camera frames, local soil logs and headset room alignment stay on the device. Shared marks are stored separately. Previously downloaded exports and earlier browser-local studies are separate copies. Signing out does not erase them.

### Save a sharper view for Quest

When the live provider has finer pixels covering the full frame, the save form can offer **Save a sharper aerial if available**. Checking it requests the projected extent from that provider. The app checks registration, spacing and coverage within a seven-second budget. If the image is incomplete or the provider fails, the save uses the existing overview when available. The status reports the outcome. The current study can reuse a successful refinement on later saves without another request. A reopened project uses its saved photograph. Saving a project does not invoke a vision model.

## Share with another account

The owner opens **Projects → Share**, enters a registered Landform handle, chooses a role and selects **Grant access**. Then use **Copy project link** and send the link to that person. The link identifies the project. The service checks account access for each request. It does not send an invitation message.

| Action | Viewer | Editor | Owner |
| --- | --- | --- | --- |
| Open the project and read notes | Yes | Yes | Yes |
| Join the session and point at the map | Yes | Yes | Yes |
| Save the shared plan, edit notes or add marks | No | Yes | Yes |
| Remove session marks | No | Own marks | Any mark |
| Change roles, remove members or delete the project | No | No | Yes |

The owner can change a role in **People with access**, remove someone with the adjacent ×, or delete the stored project under **Save changes**. Removing access prevents future requests. It cannot recall copies someone already made. Current limits are 12 owned projects per account and 24 additional members per project.

## Plan together

Each property has one shared session. Choose **Join session** and confirm that you want to share your display name and map pointer. Close the panel to keep working. The green bar above the map shows who is connected. Reopen it to see people, locate a participant who has a current pointer, or jump to a mark. Leave with **Leave** in the bar or **Leave session** in the panel.

To share a pin or line, enter a label, choose **Place pin** or **Draw line** and select points on the map. For a line, select **Finish** after at least two points. You can use the arrow keys to move the map cursor, Enter to place a point and Escape to cancel. If you choose **Place my location**, that point will reveal a location to the project. Marks persist when you leave. The current limit is 100 marks, each with at most 256 points.

Changes to shared marks appear within a few seconds. A map revision still needs to be reopened to see another person's terrain or design changes. A hidden browser tab pauses updates. A disconnected presence expires after about 35 seconds. Pointing uses model coordinates and does not synchronize participants’ physical spaces.

## Connect a Quest

Open Landform on your Quest and request a pairing code. On your signed-in phone or computer, choose **Projects → Profile → Pair headset** and enter the eight characters shown in your headset. Approve only a code you started on a device you control. Codes expire after five minutes. A pairing link opens a blank form and ignores any code embedded in the URL.

Pairing authorizes the headset to read the projects your account can open and edit marks where permitted. Sessions last up to 12 hours. Use **Sign out all headsets** in your profile to revoke headset access earlier. Browser **Sign out** clears the open account project on the web and leaves headset sessions independent.

## Development and checks

- `landscape/workspace.ts` coordinates account state, confirmations, revision conflicts and session membership. `landscape/workspace-client.ts` owns the same-origin JSON requests and room polling. `landscape/workspace-ui.ts` and `workspace.css` present the controls. Keep user-provided text escaped, including values inside attributes.
- The app mounts the controls through `landscape/project-bridge.ts`. The planner owns study capture, restoration, map interactions and cleanup. Use `shared/project.ts` and `shared/schema.ts` for spatial contracts. Keep authentication and role enforcement in the Worker.
- Use Node 24. After `npm ci`, run `npm run typecheck` and `npm run build`. Run `node --test tests/browser/workspace.test.mjs` against the generated bundle. This checks desktop and narrow layouts, real capture and restoration, consent, sharing, stale saves, viewer controls, marks and access loss. The browser test intercepts HTTP requests and uses fictional identities.
- Run `node --test tests/platform.test.mjs` for server behavior. Test configured OAuth, a local D1 instance and physical headset pairing separately. Keep codes, cookies, credentials, screenshots with private data and private project exports out of source control.
