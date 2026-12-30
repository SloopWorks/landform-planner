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

## Edit and inspect

Choose **Edit** or select open space on the Plan map. The panel shows elevation, local slope and offsets east and south of the grid origin. A missing sample stays unknown. Existing plan lines still open their profiles. To select ground beneath a plan line, switch to Edit first.

1. Create a project layer with **+ New**. For example, keep an *Orchard* proposal alongside *Access road* on one property. The permanent **General** layer contains older marks. Every member starts with all layers visible. Toggle one in **Edit** or **Layers**, or use **Show all**. This only changes your own view.
2. Choose a drawing tool. A selected point can start a flag, line or shape. Otherwise pick the start on the map. Drag the handles to refine a path or shape. You can also focus the map, move with the arrow keys and place a vertex with Enter.
3. Select **Finish** for a path. Review the geometry, title and destination layer before choosing **Add mark** locally or **Share mark** on a saved property. A flag goes straight to review. **Cancel** discards the draft.
4. Select a visible mark on the map or in the layer list to inspect it. **Locate** brings its first point into view. **Edit mark** lets you change the title, notes, attachments, destination and geometry. Edits preserve the original author. **Manage** renames or deletes an empty layer. Move its marks first.

| Tool | How to use it |
| --- | --- |
| [Capture](#capture-a-field-observation) | Photograph the site or record a short clip, then place a flag where you stood. |
| Flag | Pick one location. The bottom dot marks the anchor. These flags are project annotations, separate from physical alignment references. |
| Line | Place two or more vertices. Drag a vertex or use **Undo point**. |
| Freehand | Drag across the ground. Release to preview. Another drag replaces the stroke. A second pointer or lost tracking cancels the drag. |
| Circle | Place the center, then a point on the circumference. |
| Rectangle | Choose opposite corners. The sides follow the survey grid. |
| [Grade](grade.md) | Drag across a fine survey to raise or lower the working surface. Review and apply, then save the property. The proposal affects all project layers. |

A property can have 24 named layers and 100 marks total, each with up to 256 points. A circle uses 64 edges and a closing point. Both shapes are stored as closed paths. The length and enclosed area use plan coordinates. Drawing across uncovered ground or beyond the outline is rejected. The surface retains its original elevation when adding a flag or line.

### Capture a field observation

For example, after rain you could stand at a crossing, face upstream and photograph where debris caught on the fence. Add a note about what you observed. The flag represents your position. Observations do not change modeled drainage or the survey.

1. Choose **Edit → Capture** on a phone or computer with a camera. To attach a view to an existing point or path, open **Edit mark → Camera**. This keeps the original geometry. The planner requests camera access only after you launch the camera. If direct access fails, use **Use device camera or files**.
2. Choose **Photo** or **Video**. In-app photos are JPEGs. The in-app recorder captures up to 22 seconds without sound. You can stop earlier. Check the review before continuing. Files from the device picker can include audio and embedded location tags.
3. For a new flag, **Use GPS** requests location access. Check the accuracy and age. **Direction** separately requests the bearing of the rear camera. Both start off. Direct capture freezes available readings at the shutter or start of the clip. A file selected from the device does not inherit a new GPS position, compass reading or timestamp.
4. Check the preview and direction. Enter a whole number from 0 to 359 clockwise from north, clear the field to omit direction, or choose **Retake**. Compass readings are approximate. Choose **Use GPS** or **Pick on map**. If GPS is unavailable, the same photo or clip stays ready while you choose a point.
5. Check the map preview and use **Move** to correct the pin. Moving it replaces the GPS accuracy label with manual placement. The arrow shows the first applicable camera direction on a geographically referenced map. Name the mark, select a project layer and add notes. Uncheck **Include field details** to omit the app's time, direction and placement details. The flag itself still reveals its position. Embedded tags in the original file are unchanged.
6. **Add mark** keeps a local drawing in this tab. **Share mark** or **Save edits** on a saved property uploads the selected files and shares the mark with every property member. A local flag joins a new property only if you explicitly include drawings on first save. You can also [save a private offline study](#keeping-local-work).

GPS placement requires a geographically referenced, field-eligible survey. The fix must be less than 15 seconds old, report at most 25 m uncertainty, fall inside the study and have terrain coverage. Unreferenced, coarse and proposed surfaces support manual placement. Facing direction requires a recent absolute rear-camera reading or manual input. The app never uses direction of travel as camera aim. Treat all readings as advisory.

### Save a private model batch

Choose **Add to model batch** when reviewing a JPEG in the camera or mark editor. You can also download the file from camera review without creating a mark. Repeat with overlapping photographs taken from different positions. Keep the same lens and zoom. The batch is independent of saving a mark. A photo stays in the batch if you remove it from a mark or cancel the mark. Check **Model batch** to remove photos, clear everything or **Download ZIP**.

The batch holds up to 48 JPEGs or 96 MiB in this tab. It is separate from shared properties, offline files and AI summaries. Saving the current local study as its first property keeps the batch on this device. Download it before changing studies, signing out, reloading or closing the tab. A change to viewer access clears it. If the shared revision changes, download your batch before reopening the property. Protect the downloaded originals as you would any field photographs.

On the Mac, run the local reconstruction lab described in the repository under `explorations/site-reconstruction`. Select the downloaded `landform-field.zip` in the lab. Use at least five distinct overlapping views, surveyed controls and independent check points. Inspect the recovered cameras before exporting a Gaussian training archive. The batch adds no geographic coordinates or camera poses. A flag or compass estimate never establishes survey alignment. Video attachments remain available on the mark.

### Notes, photos and videos

A flag, line, sketch, rectangle or circle can have a title (160 characters), a note (2,000 characters) and up to three attachments. Notes support Markdown headings, **bold**, *italics*, inline code and simple bullets.

1. While reviewing a drawing, use **Choose files** or drop files into the Edit panel. For an existing mark, select **Edit mark** first.
2. Select a thumbnail to check the photo or clip. The original stays on your device until you share it. Remove a file with **×**. To replace one, remove it and choose the new file before saving.
3. Choose **Add mark** locally, or **Share mark** or **Save edits** on a shared property. On a property, every member can view the original, including any location, date or audio it contains. Check metadata and permission to share first. Landform does not send the original filename. The separate Site model and camera capture tools do not provide files to marks automatically.
4. Select the mark to see its photos and play its videos inline. Use **Expand image** or **Expand video** for a larger view. Select **Close** or press Escape to return. A video uses the browser’s playback, volume, seeking and fullscreen controls. Nothing autoplays.
5. Save edits after removing an attachment. This ends access through the property. Copies someone already made remain with them. If an upload fails, keep the form open and retry. After a file expires, remove it and select it again.

The supported formats are JPEG, PNG, WebP, MP4 and WebM. Each file can be up to 24 MiB. The property holds up to 96 MiB of files. Video playback requires the browser to support the codec inside the file. Use a short clip and check the preview on the intended devices. Uploads retain original quality. There is no automatic transcoding.

**Add a link** is optional. Choose Image or Video for a direct HTTPS file, or Website for a page. Select **Load image** or **Load video** to contact the external host for a preview. Websites open separately. Members can see the entire URL, including query parameters. Avoid signed or private access links.

On [Quest](quest.md#edit-a-project-layer), select a saved mark and open **Details**. Read its formatted note and choose **View photo** to inspect an uploaded image. Keep the table in VR or switch to passthrough. For videos, web links or adding attachments, open the same property in a browser.

### Keeping local work

Local drawings last for this study in this browser tab. Signing in reloads the planner. Save an offline copy before signing in if you have local work. Before switching studies or closing the tab, choose one of these options.

- When first saving a property, check **Include my project layers and marks**. This saves the whole local set, including hidden layers, original files and URLs, under your account. Creating a copy of a shared property leaves other people's marks and the original layer catalog with that property.
- For a private downloaded study, check **Include drawings, links and original files in Landscape → Save offline** in Edit and then use **Landscape → Save offline**. A reopened file retains this selection for the next export. The offline study embeds your local originals for playback without a connection. This can make the file considerably larger. External links stay as links. Shared mark files and participants are excluded. Uncheck the option to omit all drawings and their files on the next export. Keep this file private.

## Inspect imagery before saving

An invited account can request live imagery in a newly loaded study. The packaged example and downloaded studies work without an account. A saved property opens with its saved image when available. Access to that property and permission to query a provider are separate.

Turn on **Aerial imagery** in Layers. Open [**Imagery choices**](imagery-phase-2/controls.md) to inspect the loaded images. Select **Finest detail** or **Most recent clear view** for a visual check. Choosing a priority keeps the acquisition filter. For another service, open **Review lookup**, check the recipient, area and possible zoom requests, then use the named **Search** button. The rectangle can identify the property. Opening the review sends nothing. **Cancel** stops pending work. For a side-by-side view, use [**Property atlas → Fields → Study imagery**](property-atlas.md#compare-two-dates).

**3D → Camera** disables **Save image** and **Record video** while a temporary imagery preview, the 2021 Sentinel-2 reference or an Atlas layer excluded from exports is visible. Showing one stops the recording and discards the unfinished clip. Choose **Original overview**, turn off the 2021 reference in **Layers**, hide restricted Atlas layers and wait for the scene to redraw before capturing a view. **Edit → Capture** uses your device camera separately.

## Save a study

1. Sign in, search for your property, complete the outline and open **Projects**.
2. Choose **Profile** to set a display name, avatar color and default units. Give collaborators the Landform handle shown here. It can differ from your current GitHub username.
3. Choose **Save current property**. Check the study name and outline, name the project, add notes and choose **Save project**. The new property is private. Signing in alone does not upload a study.
4. To reopen a project, select its row under **Saved & shared** or **Other projects**. Confirm only after saving anything you need from the current map. Close the panel to use the map.

Save explicitly after editing. **Save changes** updates the shared project, including its notes. **Save as a new project** creates a separate private copy without the original members or session marks. A second editor saving first will pause your save. Choose **Save a private copy** to preserve your draft or **Reopen saved version** to discard it. A different source survey also requires a separate project.

A saved project contains the outline, survey, permitted imagery, visible layer choices, plan, trace settings, field designs and landscape edits. The default image comes from the original study overview when available. [Temporary imagery](decisions/006-imagery-views.md), its dates, masks and comparison area stay out of projects, live tabletop sessions, Field AR, Quest, offline copies and print.

Field AR frames, local soil logs and headset room alignment stay on the device. Edit only shares the files and field details you choose to save. Shared marks are stored separately and appear without joining a live session. Previously downloaded exports and earlier browser-local studies are separate copies. Signing out does not erase them.

### Save a sharper view for Quest

When the live provider has finer pixels covering the full frame, the save form can offer **Save a sharper aerial if available**. Checking it requests the full projected extent from the original imagery provider. Applying a [grade](grade.md) ends live refinement, even after undo. You can still save the eligible original overview. The current preview and zoom window have no effect on that choice. The app checks registration, spacing and coverage within a seven-second budget. A sharper Sentinel JPEG must use the same contributing days. If finer sampling drops a day, the planner keeps the eligible overview and its credit. The displayed percentages always describe the overview. An incomplete image or ordinary outage can retain the authorized overview when it has no detected gaps. Project and Quest images use JPEG, which loses transparency. If the original has gaps and there is no eligible replacement, the planner saves the available dates and coverage without a picture. The original remains visible in this tab until you leave. Reopening the project shows terrain. A changed source record, corrected footprint or updated quality mask can withdraw the original even when it looked complete. The full-frame check compares both requested image dimensions with the projected grid, including a rounded short edge. If the evidence changes before submission, the planner stops the save and removes the sharper option. The form keeps the project name, notes and drawing choice for review. Saving again omits the disputed image, dates and coverage. Review [Imagery choices](imagery-phase-2/controls.md) for verified alternatives. Refusal, retirement, expiry or a study change stops the save, including while attachments are uploading. Review the current evidence before trying again. The status reports the outcome. After a failed write or cancelled upload, uncheck the option to retry with a still-eligible original overview. The first successful save ends Imagery choices searches, preview zoom and the Study imagery comparison. A late image cannot replace the approved one. Later saves preserve the accepted JPEG or its omission without another request. Editing notes after reopening keeps the exact saved image in the survey and Quest scene, avoiding another round of JPEG compression. Signed-in users can still load Atlas layers separately. Live HLS and OPERA results stay out of the saved project. A reopened project can show only its saved photograph. Saving a project does not invoke a vision model.

## Share with another account

The owner opens **Projects → Share**, enters a registered Landform handle, chooses a role and selects **Grant access**. Then use **Copy project link** and send the link to that person. The link identifies the project. The service checks account access for each request. It does not send an invitation message.

| Action | Viewer | Editor | Owner |
| --- | --- | --- | --- |
| Open the project and read notes | Yes | Yes | Yes |
| Join the session and point at the map | Yes | Yes | Yes |
| Save the shared plan, edit notes or add marks | No | Yes | Yes |
| Change, move or remove a mark | No | Own marks | Any mark |
| Create, rename or delete an empty project layer | No | No | Yes |
| Change roles, remove members or delete the project | No | No | Yes |

The owner can change a role in **People with access**, remove someone with the adjacent ×, or delete the stored project under **Save changes**. Removing access prevents future requests. It cannot recall copies someone already made. Current limits are 12 owned projects per account and 24 additional members per project.

## Present a tabletop

1. Open a saved property in **Projects**, choose **Join session** and confirm pointer sharing. On Quest, [pair the headset](#connect-a-quest) and open the same property from **Team**. Two devices using one account appear separately while live.
2. Choose **Open tabletop**. Select **Present** on one device. The other device can follow by name. Each person starts with independent controls. If you join during a presentation, look for **Follow** on the tabletop.
3. Turn and zoom the study, or choose **Focus** and select the ground. The other device follows the study center, compass heading, relative zoom and relief. Tilt and physical placement stay local. To point, choose **Point** and select or drag on covered ground. Choose it again to clear. Keyboard users can aim with the arrows and press Enter.
4. To compare a proposal, expand **Project layers** and switch individual layers. Followers can choose **Match project layers**. Stop matching or leave Follow to restore local choices. Choose **Explore freely** or move the view yourself to break away. To hand off, choose **Stop presenting**, let the next person choose **Present**, then opt in to follow again.
5. In **Study**, choose **Shared marks** under **Lines and points**. Select a pin or path to read its formatted note, author and layer. Choose **View photo** or **View video** to open an uploaded item beside the study. Press Play for a clip. Your selection stays on this device. Close the item to return to the note. Choose **Open resources in Edit** for external links. Owners and eligible editors can add notes, photos, videos or links using **Edit mark**.

These controls apply to the study tabletop. First person, immersive browser views and private camera views do not broadcast their viewpoints. A lost connection ends the presentation on that device. **Periodic updates** shows the older account-level session. Changes may take several seconds. Rejoin Follow after the live connection returns. A new saved map revision still needs to be reopened. A room supports up to twelve live connections.

## Plan together

Opening a property reads its layers and marks without broadcasting your location. Each property also has one optional live session. Choose **Join session** and confirm that you want to share your display name and map pointer. Close the panel to keep working. The green bar above the map shows who is connected. Reopen it to see people, locate a participant who has a current pointer, or jump to a mark. Leave with **Leave** in the bar or **Leave session** in the panel.

The live session retains quick tools for **General**. Owners and editors can enter a label or note, then choose a tool on the map. Use **Edit** for layer selection, custom notes and a review before sharing.

- **Place pin** shares one position immediately.
- **Draw line** lets you place two or more points and adjust the vertices. The arrow keys move the map cursor and Enter places a point. **Place my location** reveals that point to the project when the mark is shared.
- **Paint ground** lets you drag a finger, pen or mouse across covered terrain. Release to preview the stroke in your profile color. Drag again to replace it, or use **Clear**. A second finger, lost pointer or stroke across missing terrain cancels the current drag and restores the previous preview. Use **Draw line** for keyboard input.

Choose **Finish** to share a line or painted stroke. Escape or **Cancel** discards the draft. By default only the regular pointer is visible while drawing. Turn on **Show sketch live** before starting a line or painted stroke to share a temporary preview of up to 32 recent points. Cancel clears it. Previews disappear on interruption and are never saved as marks. Sharing uses the same terrain coordinates and note format across the map, 3D, Field AR and Quest. A stroke is a line on the terrain, with no physical width or change to the surface. The current limit is 100 marks, each with at most 256 points. At the point limit the preview stops growing and still needs **Finish**. Shared marks persist when you leave.

In **Site model → Study**, choose **Shared marks** under **Lines and points** to see the whole set or isolate a pin or path by note. Choose **Drainage** and use **Shared marks** below it to see a proposal beside the moving water. When someone saves a different mark, your selection and playback continue. Editing, deleting or hiding the selected mark clears the selection. A disconnect stops private playback in both Tabletop and First person. The picker lists saved pins and paths. Live pointers and sketch previews appear separately on the table. Leaving stops live pointer sharing. The visible saved marks remain available while you have access to the property.

In **Site model → Water → Trace**, drag the profile to a crossing and choose **Prepare check pin**. Read the east and south offsets from the grid origin. Write what to check, for example “Does water enter the culvert here after rain?” **Share pin** posts the note at the exact profile stop. Moving the profile keeps your map probe in place. Choose **Show on map** to move it.

In **Site model → Preview a patio**, choose **Review shared outline**. Check the finish, dimensions and project name. **Share outline** posts a single closed line with the proposed label on existing terrain. The preview, source imagery and quantities stay local. The line leaves terrain and drainage calculations unchanged.

Both actions require a connected session, editor or owner access and the current saved revision. **Cancel** discards the review without posting. Losing editing access or receiving a newer project version closes it. Confirm site conditions before acting on a shared mark.

The open tab checks for updates about every 25 seconds, or every four seconds while in a live session. A map revision still needs to be reopened to see another person's terrain or design changes. A hidden browser tab pauses updates. A disconnected presence expires after about 35 seconds. Pointing uses model coordinates and does not synchronize participants’ physical spaces.

## Connect a Quest

Open Landform on your Quest and request a pairing code. On your signed-in phone or computer, choose **Projects → Profile → Pair headset** and enter the eight characters shown in your headset. Approve only a code you started on a device you control. Codes expire after five minutes. A pairing link opens a blank form and ignores any code embedded in the URL.

Pairing authorizes the headset to read the projects your account can open and edit marks where permitted. Sessions last up to 12 hours. Use **Sign out all headsets** in your profile to revoke headset access earlier. Browser **Sign out** clears the open account project on the web and leaves headset sessions independent.

## Development and checks

- `landscape/edit-tools.ts` defines the drawing tools, ground geometry and hit tests. `edit-panel.ts` handles review, revisions and visibility. `edit-view.ts` renders forms and notes. `edit-store.ts` validates reviewed commands for both local drafts and the shared API. `profile-badge.ts` provides the account avatar and name. See the [data flow](platform-plan.md#editing-a-property).
- Run `node --test tests/edit-tools.test.mjs tests/grade.test.mjs`, then build and run `LANDFORM_OFFLINE_BROWSER=1 node --test tests/browser/{edit-layers,grade}.test.mjs tests/offline-browser.test.mjs`.
- `landscape/workspace.ts` coordinates account state, confirmations, revision conflicts and session membership. `landscape/workspace-client.ts` owns the same-origin JSON requests and room polling. `landscape/workspace-ui.ts` and `workspace.css` present the controls. Keep user-provided text escaped, including values inside attributes.
- The app mounts the controls through `landscape/project-bridge.ts`. The planner owns study capture, restoration, map interactions and cleanup. Use `shared/ar-contract.ts` for AR geometry, `shared/project.ts` for project wire types and `shared/schema.ts` for runtime validation. Keep authentication and role enforcement in the Worker.
- Use Node 24. After `npm ci`, run `npm run typecheck` and `npm run build`. Run `node --test tests/workspace-paint.test.mjs tests/browser/workspace.test.mjs` against the generated bundle. This checks desktop and narrow layouts, capture and restoration, consent, sharing, stale saves, viewer controls, stroke coverage, interruptions, explicit sharing and access loss. The browser test intercepts HTTP requests and uses fictional identities.
- Run `node --test tests/platform.test.mjs` for server behavior. Test configured OAuth, a local D1 instance and physical headset pairing separately. Keep codes, cookies, credentials, screenshots with private data and private project exports out of source control.
