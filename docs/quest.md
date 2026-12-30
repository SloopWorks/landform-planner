# Landform on Quest 3 and 3S

The native Android app opens the public Transou terrain offline. Look down to see the tabletop and look ahead for controls. The center of the model starts 1.2 m ahead and 90 cm below eye level in both passthrough and the VR studio. With a tracked floor, initial placement and Home keep the center at least 25 cm above it when seated. Open **View** to change scale, exaggeration, height or mode. Unsupported passthrough falls back to the VR studio. The APK is a developer build for sideloading. Treat hardware usability, field placement and performance as experimental until you have completed the headset checks below.

![Quest renderer showing the aerial terrain, tree clusters and buildings against Pine ridge](quest-previews/pine-ridge.png)

The image above and the hand control examples show an earlier layout with fixed camera views and simulated pointing on a Quest 3S GPU with the public sample. The forest skyline is a decorative VR background. Only the survey model and its overlays describe the study. [Welcome panel](quest-previews/guide.png) · [Soil details](quest-previews/soil.png) · [Ask panel](quest-previews/ask.png) · [Phone guide](quest-previews/phone-guide.png)

## First session

Use the headset in a clear, stationary space with tracking and the system boundary enabled. The eighteen-part guide opens on first use. Select **Continue** to walk through it, try a linked control or **Close** to skip. Reopen **Guide** at any time. The headset remembers dismissal locally.

### Arrange the controls

The information strip and expanded control panel start at eye level about 1.85 m ahead. **Guide**, **Details** and other tabs share the expanded panel. Select **Legend** on the strip to keep the key above and to the right of the terrain. Adjust each of these three surfaces separately.

1. Aim at **Move**. Hold either trigger or keep an index pinch closed. Point where you want the panel and release.
2. Hold **Size** and point right for a wider panel or down for a taller one. Move left or up to shrink it. Release to save. With **Head aim** active, turn your head while holding the selection on the expanded panel.
3. Use **Reset layout** on the expanded panel to restore all three positions and sizes. This keeps the terrain and pin choice in place. **Home** refits the study and keeps your layout.

The headset keeps offsets, sizes and legend visibility locally between modes, study changes and launches. It applies them relative to the current viewing direction when recentered. Interrupted drags are discarded. Panel adjustments never change a field alignment or a shared project. See [ADR-002](decisions/002-immersive-panel-layouts.md).

### Selecting controls by hand

1. Keep your hand in view with your elbow relaxed. Point from where you are. A small ring marks where your ray meets the panel. When the intended button turns **gold**, pinch thumb and index finger together, then release.
2. To open the panel without targeting **Menu**, briefly pinch thumb to middle finger and release. The panel opens about 1.85 m ahead. You can turn to read the buttons without moving them. It comes back into view if you turn away or lean too close.
3. **If your hand ray misses**, hold thumb to middle finger for just over half a second, then release. **HEAD AIM** appears on the panel. Turn your head to move the ring, then pinch thumb to index finger to select. Keep your hand visible. Close the panel to resume hand pointing. Head aim only operates the panel.
4. Use **Home** on the panel or strip to bring the study back. **AR** and **VR** on the strip switch the room on or off without moving the table.

### Push, pull, turn and zoom with both hands

At either the AR or VR table, finish or cancel any active tool. You can leave **Details** open. Aim away from the panels, pinch each index finger to its thumb and hold. A gold line connects the pinches.

- Push both hands forward to move the table away. Pull both toward you to bring it closer. The table follows the midpoint of your hands along the horizontal line from you to its center when you grabbed it. Its height stays fixed.
- Turn the line like the edge of a table, moving one hand forward and the other back. Keep the midpoint steady to turn in place.
- Spread your hands to enlarge the model or bring them together to shrink it. You can combine all three movements in one grip.

Release both hands before grabbing again. The gesture limits the center to 45 cm through 3 m of horizontal reach. If you step closer than that, push the table back into range. Field alignment, editing, panel drags and full-scale walking keep their own controls.

[See a simulated two-hand spread at 170%](quest-previews/spread.png) · [Compare the old and new zoomed textures](https://landform-planner-explorer.patjackson52.workers.dev/docs/quest-previews/compare.html)

![A hand ray ends in a ring on the gold Layers button](quest-previews/hand-aim.png)

| Action | Touch Plus | Hands when hand tracking is active |
| --- | --- | --- |
| Select or inspect | Trigger on either controller | Aim and pinch index to thumb |
| Open or close panel | A | Brief middle pinch and release |
| Aim the panel with your head | Either trigger confirms | Hold a middle pinch, release, then index pinch to confirm |
| Cancel, undo last draft vertex or return from field | B | Ring pinch |
| Save a multi-vertex sketch | X or Edit → Save path | Middle pinch, then select Save path |
| Recenter and reset to a table | Y | Little finger pinch |
| Pan table | Left stick | Push or pull both pinches for distance, or use View → third page |
| Zoom or rotate | Right stick | Spread and turn both pinches, or use View → next page |
| Raise or lower | View → next page | View → next page |

- **View** switches between the passthrough tabletop and VR studio without losing placement, rotation, zoom, layer switches, a draft path or the team session. Use the footer arrows to position the table or choose **Pine ridge**, **Black**, **Spruce**, **Slate** or **Dusk** on page four. **Walk here in VR** lets you select a surface point and teleport at full scale. Select again to move. Back returns to the previous tabletop. **Aerial** compares the image with elevation shading. Relief exaggeration only affects the table. Field alignment keeps passthrough on.
- **Layers** has independent switches for 3D canopy clusters and buildings. **Plan only** and **Water only** filter vector overlays and keep the study outline. **Hide overlays** and **Saved overlays** clear or restore those vectors. Open **Legend** for the visible colors or use the arrows for Plan, Water, Soil & rock and Context. Each section appears only when populated. Aim at an overlay for a note, toggle it, then select **Details** for its record. Planning lines remain visible through hills on the table. [Follow the runoff](#follow-the-runoff) to inspect a saved drainage reach.
- **Details** opens directly when you inspect the map with no tool active. Point at a visible line, flag, saved mark or the terrain. A gold ring and heavier strokes identify the target. Pinch and release one index finger, or press either trigger. Aim at another feature to preview it while keeping the current record. Select again to replace the record and return to its first page. You can move the table with both hands or the sticks while reading. The panel catches presses across its whole face. Drag **Move** to uncover a feature. **Close details** leaves the selection in mint when you aim away.
- Read ground elevation and survey coordinates at the ring. For a saved line, page forward for horizontal length, vertex elevations and relief. Further pages include available overlay notes, mark author and terrain source. Ground remains the reference under a tree or roof. A gap in the terrain has no ground reading.
- **Ask** offers property questions and optional voice control. The same data is available by pinch or trigger.
- **Edit** lets you add pins, paths, circles and rectangles to the [current project layer](#edit-a-project-layer). Pick a visible feature to inspect it first. Choose **Edit here** in Details to start at the selected point. Pins save immediately. Paths and shapes wait for **Save path** or X. Use desktop or mobile for custom note text, [photo and video upload or playback](workspace.md#notes-photos-and-videos), links and freehand drawing. Quest can display one uploaded photo at a time inside **Details**.
- **Team** pairs with a signed-in browser. Select **Pair with phone**, open the displayed Landform address on a trusted device, and approve only the matching code. Choose a project you own or can access. Grant or revoke access on the web. Save a study on the web first if the list is empty. In a shared property, choose **Team → Projects ›** for the list and account controls. **Local demo** leaves a project. **Sign out** ends the headset session.

## Read the tabletop legend

Select **Legend** on the strip or **Layers → Legend → Pin legend** to keep the key visible while inspecting the map. Hold **Move** or **Size** on the floating key to arrange it independently. Use its arrows for four symbols at a time. The key follows changes to the visible layers and steps aside while the menu or Details is open. Choose **Hide legend** to put it away.

To browse inside the menu, open **Layers → Legend** on the first page. **Sources** opens the study records. **Back to Layers** or **B** returns to the switches.

- A line shows a path or boundary. A circle identifies a point such as a flag, a pin or a teammate’s pointer. A saved sketch has a start flag and a path. When several features share a color and symbol, **Includes** gives one example. Select the ground nearby to check the feature name.
- Compare **Channels** with **Drainage** in the public example. Violet connectors belong to the mapped network. Pale blue runoff marks incomplete modeled catchments. Line colors give no water depth. When available, the footer previews a saved note about contours, grades or runoff on that page.
- Green crowns show canopy clusters. Blue-gray roofs use estimated heights and cream roofs use mapped heights. Lighting affects the shade. Field mode keeps the view transparent, omits 3D cover from the key and identifies the two reference flags. Verify placement against known marks.

Use the arrows in **Layers** for individual switches. A check mark shows which layers are on. Dots preview the saved colors. On these topic pages **Details** opens the last overlay changed on that page, or the first if none was selected. Page through its key and full notes, or show and hide it without changing other overlays.

The headset uses the saved scene and current team markers. Browser raster legends stay with their maps. Aerial photographs have no numerical color scale. For a newly saved project with a recognized original NAIP or Sentinel image, check **Sources** for the credit. The Sentinel years identify contributing acquisitions across the frame. They do not date a feature under the pointer. [Saving a sharper project image](workspace.md#save-a-sharper-view-for-quest) requires the same Sentinel days. Older scenes can lack this credit.

## Follow the runoff

1. Choose **Layers → Water only**. This keeps the outline and water overlays, then opens the flow controls if the scene has modeled drainage. For the same controls without changing other layers, choose **Layers → ›**. **Guide → Follow the runoff** also links there. On an older or sparse save with no visible routes, check terrain coverage and the upstream threshold in **Landscape → Water** in the browser and save again.
2. White crests move downstream on blue lines. Pale blue means the contributing area can be incomplete at a data gap or grid edge. Choose **Pause pulses** to freeze the pattern or **Speed** to cycle through 1×, 2× and 0.5×. Animation shows direction only. It cannot tell you water depth, velocity, travel time or whether a line carries water today. Mapped water features remain separate. Set the threshold and run storm scenarios in the browser.
3. With no tool active, select a visible runoff line to open its profile directly. At crossings, use **Pick reach** in the flow controls to target only water. Aim and pinch or press either trigger. A gold edge marks the selected reach. Open the menu to see its horizontal length and signed change in ground elevation in feet. **Max** in newer labels gives the largest modeled upstream area along the saved reach. Adjacent contributions overlap. Gaps can split the displayed length into shorter pieces while retaining the same source label.
4. With the flow controls open, select **Details**. The ground profile follows the visible piece from upstream to downstream. The gold line marks your current station. The chart retains peaks and dips when simplifying longer profiles and uses its own height scale. A rise is possible because routing can fill a depression while the chart retains the saved ground heights. The end of a line can be a junction, data gap or study boundary. Verify the actual outlet, ponding and culverts after rain. Leave the profile open to move the tabletop or select a different station, flag or terrain point. Use **Flow controls** to return.
5. From either table, choose **Face flow in VR**. Stay stationary. Open the menu and choose **Next downstream** to jump along that same visible piece, or **Start of reach** to return to its beginning. At eye level the terrain can hide distant lines. Close the menu and use **Back** to recover the table. **Clear pick** removes the gold edge. Hiding drainage clears the selection. These controls are local and work without a microphone or a shared project.

In aligned field mode the vectors use their saved heights over transparent passthrough. Jump controls are disabled. Treat alignment as advisory and check an independent mark before comparing any modeled location with the ground. Never use a flow line for navigation.

## Ask about the study

Select **Ask → Listen once**. If Android requests microphone permission, choose whether to allow it and select **Listen once** again. Say one English command. The app asks Android for on-device recognition only. If the service or language model is unavailable, use the buttons. Listening ends after a result, cancellation, leaving Ask, focus loss or a ten-second timeout. Landform does not save audio or transcripts. It passes only a supported command or status to the renderer. No cloud model or API key is used.

| Example | Result |
| --- | --- |
| “Show soil levels” | Enable mapped boundaries and read available representative horizons, with textures and depths in centimetres. Profiles describe map units. They cannot establish the soil under a specific point. |
| “Show groundwater” | Show available in-study well locations and stored observations. With no included wells, depth stays unknown. This does not infer an aquifer surface. |
| “Summarize geodata sources for this property” | Build a summary from the saved scene and page through publisher notes. |
| “Show contours”, “show trees”, “show drainage” | Enable that available layer locally. |
| “Pause flow”, “resume runoff” | Pause or play direction cues and open the flow controls. |
| “Go home”, “open layers”, “switch to VR”, “help” | Recover the map, navigate or switch tabletop settings. |
| “Open site model” | Open the import instructions. Only **Open 3D view** starts file selection. |

Only supported intents change the display. Voice cannot save, delete or share data. It cannot calibrate field placement.

## Bring the 3D model to Quest

The study and the site model have separate coordinate frames. To inspect a property with its survey layers, use a saved project or the public demo. To view a small reconstruction from photos or video, use **Site model**. Closing the model restores the demo placement. If the tracking space changed, Landform fits the demo in front of you again.

### Open a private site model

1. Build a view in the [local capture lab](../explorations/site-reconstruction/README.md). Try the synthetic garden first. For points, review the independent checks and choose **Save private 3D view**. For Gaussian splats, use the local `.lfgauss` export. Training with `--catalog` also produces this file. Transfer only the centered JSON or `.lfgauss` file privately to the headset. Keep survey coordinates, raw media, training files and the provenance database on your computer.
2. From the table, open **View** and select **‹** to reach **Site model**. The same page is available from **Guide → Bring a site model**. Finish editing before import. If a project is open, choose **Team → Projects › → Local demo** first. This leaves the project. Finish or cancel pairing before opening a file.
3. Choose **Open 3D view** and select the local file. No account or microphone is required. The app asks Android for one local document with temporary read access. It never stores the path or uploads the file. Leaving the import page discards a pending selection. Starting pairing closes a private model. Headset file picker availability needs device verification. If unavailable, use **Site model** in the browser.
4. With both hands, push or pull the tabletop, spread to zoom or twist to turn. You can keep **Details** open while repositioning the model. The distance on the strip is the horizontal distance from you to the table center. It does not establish the scale of a capture. The menu offers **Scale**, **Move** and **Studio** for placement and backdrop changes. Switch between passthrough and VR on the strip. **View → Camera … in VR** puts the selected camera at eye level with a level horizon. Stay stationary. Look up or down for a tilted capture. Use **Next camera** or **Previous camera** to jump to another stop. Back returns to the previous table. Home fits the model in front of you.
5. **Details** shows the model size. For point JSON, review the reported horizontal and vertical errors at the check marks. For Gaussian views, switch between **Use points** and **Use splats**, jump back to the start camera or skip through longer clips in groups of 10 or 100. A clip time is a relative offset within the recording. The headset does not infer a capture date from it.
6. **View → Close site model** releases the model and restores the demo. Delete the original file separately before sharing the headset.

The viewer accepts the lab’s centered JSON up to 6,000,000 bytes, 240,000 points and 48 camera stops. It uses relative east, up and south in metres. The file has no absolute position. Reported checks can be edited and apply only at the measured marks.

The separate `LFGAUSS1` format supports up to 500,000 splats and 5,000 camera stops in 18,400,020 bytes. It has no physical scale or location. A soft edge follows the selected camera’s recorded lens. The table also crops to the central subject and reduces unusually large background splats. To change the area in view, try another camera and return to the table. Nearby objects and gaps may still show stretched or missing detail. Color uses the stored diffuse term. The first view can show points while the depth order is prepared. Adaptive detail starts with at most 125,000 splats, reduces the sample after repeated missed display intervals and increases it after sustained smooth rendering. If splat rendering is unavailable, points remain available.

Both formats are for visual inspection only. The model cannot be aligned in field mode, used for picking, measured, edited or shared. It has no survey, collision or walkable surface.

### Inspect a survey

Lighting follows the triangles of the displayed terrain. The **Relief** setting adjusts the shading with the shape of the table. The aerial image receives a lighter shading effect. Missing survey cells stay open and never contribute to adjacent normals. The survey elevations used for measurements remain unchanged.

The offline demo stitches 40 registered JPEGs into a 4,000 × 2,400 texture on the sync thread. It keeps the same photography at 1 foot per pixel, with the 1,500 × 900 overview underneath any unavailable tile. Mipmaps let the GPU use smaller versions when the table is distant. Shared projects use their own saved images. Eligible live projects can request a sharper full-frame image on save in the browser.

The offline demo includes LiDAR-derived canopy clusters, building footprints with estimated roof heights, terrain, imagery and soil profiles. Crowns illustrate vegetation height and distribution. They are not counted individual trees. For a live study, open **Landscape** on the web, let available survey layers load and save the project. Older projects can be opened without the new model. Save a new revision on the web to include it. The headset skips unsupported cover at missing terrain cells. Display geometry and representative soil notes have size limits. For detailed profiles and evidence review use the full browser study.

## Work together

Open a saved property in **Team** to join and share your name. On desktop, open the same property, select **Projects → Join session** and confirm. Choose **Open tabletop**. Both devices can use one profile. Each counts as a separate participant in the live session, up to twelve connections. Your other device appears as **You · Web** or **You · Quest**.

- **Present** on either tabletop shares the study point at its center, heading, relative zoom, relief and project layer visibility. To center a specific location, inspect it, then choose **Team → Focus selection**. A turn to face east is 90° clockwise from study north. Zoom 1× is each device’s fitted view. Physical placement, room height, passthrough, field alignment and headset movement stay local.
- **Follow** moves your tabletop to the confirmed presenter’s view. You can inspect a feature or move a panel while following. Choose **Explore freely**, move the table yourself or start drawing to take back control. **Match project layers** temporarily uses the presenter’s visibility choices. **Use my layers** or ending follow restores yours. Your editing destination stays local.
- **Stop presenting** releases the table so another participant can present. Each new presentation needs a fresh **Follow**. Full-scale VR walks and field alignment stay independent.
- **Team → Share pointer** or **Edit → Share pointer** continuously shares your aim on covered terrain as a named ring. No trigger press or index pinch is required while pointing live. Press B, use a ring pinch or choose **Stop pointing** to finish. Opening the property alone does not share your aim. A colored line joins each pointer to its name and device. Nearby labels stack, and duplicate names on the same device type are numbered.
- Owners and editors can choose **Team → Show sketch live** before or during a path. Everyone here can see a lighter line labeled **Preview** showing up to 32 recent points. **Hide live sketch**, cancellation, loss of tracking or leaving clears it. Other participants cannot select the preview. Use **Save path** or X to keep a drawing. Preview sharing starts off.

If the live link drops, **Periodic updates** appears in Team. Saved work still uses the regular project service while connected. To point during periodic updates, select the ground with a trigger or index pinch. This slower view groups presence by account. Presenting and following end, and you must opt in again after reconnection. Choose **Team → Projects › → Local demo** to leave the property.

The app uses the same identity across phone, laptop and headset. Integrating [Meta Avatars](https://developers.meta.com/vr/documentation/unity/meta-avatars-config-project/) would require additional platform dependencies and permissions. The cross-device name and color representation works with an ordinary Landform account.

The headset keeps the access token in memory. Sign out before handing it to someone else. After pause the prior private frame stays hidden while the app rechecks account access. Network failures on resume return to the demo. Demo edits use local app preferences and are excluded from Android backup. The app requests internet, OpenXR, optional hand tracking and a microphone permission only when you choose to listen. Passthrough runs in the compositor. No camera frames, room geometry or controller poses are sent to the service.

### Edit a project layer

Open a saved property in **Team**. All members see every project layer when the property opens. **General** includes marks made before the owner created named layers. To create, rename or remove an empty layer, use the owner's browser.

When a new map revision arrives during a visit, your target and visibility choices follow the surviving layers, even if they changed names. New layers start visible. A removed target returns to **General**. Finish drafts before changing the shared map because a replacement scene discards them. Leaving the property, losing access or signing out clears these choices.

1. In **Edit** or **Layers**, choose **‹** to see the last page of project layers. Use the arrows to see the others. Select **Hide** or **Show** next to a name, or choose **Show all projects**. Hiding a layer removes its marks from the map, picking and both legends on this headset. Pointers stay visible. When you present, only followers who chose **Match project layers** also see the change.
2. As an editor or owner choose **Use for marks**. The layer appears and becomes your target. **General** is the initial target. If your target is hidden, show it before drawing. A layer shown only while matching a presenter still needs **Use for marks** so it stays visible when you begin editing. Finish or cancel a draft before switching targets. Losing the target or editing access cancels the draft.
3. Choose **Label** in Edit. Select **›** for the selection tools. Cycle **Note** to attach a short field check to the next saved mark. Select **Edit tools** to **Place a pin** or **Sketch path** with 2–256 vertices. Or select the terrain with no tool active and choose **Edit here** to share a pin or start a path on the ground under the ring.
4. For a shape, choose **Edit → › → ›**. Select **Circle** and pick a center and an edge, or **Rectangle** and pick opposite corners. **Center at selection** and **Corner at selection** start from an inspected point. Check the white preview, then select the second point to review the gold outline. Select again to adjust it. Keep the entire perimeter on covered ground inside the study. Use B or a ring pinch to undo a control point. Choose **Save path** or X to save a closed path. A shape leaves elevations unchanged.
5. Inspect a mark in **Details**. Read its note, layer and author. Longer notes continue on the following pages. Continue for the location, measurements and a **Resources** page counting photos, videos and links when present. Choose **View photo** to [inspect an uploaded photo](#inspect-a-photo). Open the mark in **Edit** on the web for video playback, links or adding resources.
6. Use **Edit here → Delete selection** on a mark in your target layer, or **Edit → Delete latest** for the latest mark you can remove there. Confirm the label and author. Owners can remove any mark, editors their own and viewers can inspect and point. A changed mark requires another review.

Marks and previews follow the headset's display mesh. Its resolution can differ from the browser survey. Missing cells can hide part of a path or prevent drawing near a gap. Details measures the displayed portions. For dense drawings the renderer limits extra triangle crossings to 24,000 across the visible marks. Further lines use their saved horizontal vertices on the current mesh when the intervening area is covered.

Grading runs in the browser. After the shared map is saved, the headset loads the revised scene and shows **Proposed elevation** when inspecting the proposed surface. The terrain source names the base survey. A proposed grade disables field alignment and reference flags. Use an unmodified eligible survey and verify the marks independently for alignment.

### Inspect a photo

1. Select a visible mark with an index pinch or either trigger. The note preserves headings, emphasis, bullets, code and line breaks. No attachment is fetched from the selection alone.
2. Choose **View photo** to open one uploaded JPEG, PNG or WebP privately. The entire image fits beside the note, including portrait photos. Move or resize Details as usual. Aim outside the panel to move the tabletop with both hands.
3. Use the arrows for another uploaded photo. **Close photo** or Back returns to the note. A failed load keeps the note available and offers **Try again**. External images, links and videos stay on the web.
4. Your selection and photo never appear on a follower’s table. Selecting another item, hiding the layer, closing Details, leaving the property, pausing the headset or losing the connection clears the preview. Open it again after reconnecting. Local demo files never trigger a network request.

## Field alignment

Use a controlled test site with two known marks. Keep the headset user stationary within a safe tracked area. Use a separate observer. Stop if tracking, visibility or the system boundary becomes unreliable. This is an advisory visualization with no survey accuracy guarantee. Never use it for staking, excavation, navigation or safety decisions.

1. Confirm the scene allows field placement. Synthetic terrain, coarse sources and older scenes with no eligibility indicator display **Overview only** and disable both manual flags and field mode. Identify two visible marks at least 3 m apart on the model. A must be at the tracked floor level. Both marks should be reachable by downward rays from your stationary position. Prefer a nearly level pair. Use **Edit → Set flags A + B** to replace a saved reference pair for the current scene.
2. Choose **View → Field · review A + B**. It requires both passthrough and a tracked stage. The suggested gold A and mint B marks appear on the table. Select the terrain only after confirming that both match known physical marks. Cancel with B or ring pinch if uncertain. Aim first at the physical base of A, then B. Each selection intersects a horizontal plane. B's height comes from the DEM difference. There is no independent vertical measurement or ground-height check.
3. A fixes translation. The direction to B fixes yaw. The model uses 0.3048 m per foot with no vertical exaggeration. A horizontal spacing mismatch larger than 3% of the baseline, bounded to 0.25–0.65 m, rejects the placement. This consistency check cannot detect incorrect matches of the same length.
4. The aerial mesh disappears in field mode, leaving the chosen vectors over passthrough. Check an independent third landmark. Press **Y** to leave or restart if anything drifts. Loss of head tracking or recentering invalidates the placement. Spatial alignment is session-local.

## Build and verify

From the repository root use Node 24 and install dependencies with `npm ci`. Set `JAVA_HOME` to JDK 17 and `ANDROID_HOME` to the SDK. Install Android SDK platform 36, platform tools, NDK 27.2.12479018 and CMake 3.22.1. The Gradle wrapper downloads Gradle 8.13. Dependency setup needs internet. The app targets API 34 and arm64. The build regenerates the public demo through `scripts/quest-demo.mjs`. Keep private studies out of generated assets.

```sh
cd quest
./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
cmake -S app/src/main/cpp -B app/build/host -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build app/build/host
ctest --test-dir app/build/host -V
node app/src/test/shaders.mjs
node app/src/test/gaussian-stereo.mjs
```

The host checks need CMake, Ninja, a C++20 compiler and Playwright Chromium (`npx playwright install chromium`). CMake verifies the SHA-256 of the pinned JSON parser. JVM tests exercise pairing, expiry, revocation, revision changes, roles, a blocked command queue, pointer cleanup on interrupted HTTP requests, late photo responses, file signatures, portrait and landscape bounds and offline behavior. The C++ checks cover the generated demo, ray picking, null heights, model matrices, controls, calibration and private site models. For an additional interoperability test, pass the path to the lab’s synthetic garden **Save private 3D view** export to `app/build/host/site_tests`. The shader check compiles and links the actual GLSL ES source with WebGL2 and samples terrain relief, point colors, anisotropic footprints, premultiplied overlap, clipping at distant camera stops, downstream motion, selected banks, field heights and near clipping. The host suite also exercises route gaps, signed elevation change, profile simplification, picking, station jumps, playback and field visibility. The stereo check passes the shared synthetic Gaussian fixture through the native decoder, depth sort, camera matrices and Quest shaders. It checks visible pixels and disparity in both a fixed tabletop view and a camera stop. To also check a private file, set `LANDFORM_LOCAL_GAUSSIAN` to its absolute path outside the checkout. No preview is saved by default. Set `LANDFORM_STEREO_PREVIEW` to `camera` or `table` to save one private PNG alongside that file. Existing previews are never overwritten. These checks do not measure headset frame rate or validate the OpenXR compositor.

For a wearer check of **Water only**, pick a reach with each hand and each trigger. Test a miss, pause and resume, change rate and compare the selected profile on both tables. Confirm that switching AR and VR keeps the same selection. Check direction, occlusion and comfort at full scale. Try stepping downstream, returning to the table, hiding the layer, Home, tracking loss and playback after resume. If testing alignment, verify transparent passthrough and an independent point without moving the wearer. Check the panel chart, stereo consistency, on-device voice and frame timing separately. Host shader renders use fixed cameras and do not verify any of these hardware behaviors.

For a wearer check of **Site model**, use synthetic JSON and Gaussian files. Test picker cancellation, an invalid file and a successful import. Try hand and controller input, both tables, zoom, two camera stops, tracking loss, Home, closing and restoring the study. Compare splats and points, try the camera jumps, then push and pull while turning and scaling the model with **Details** open. Verify the panel stays fixed, measure frame timing and confirm the table returns to its last position after leaving a camera stop. Check both eyes for consistent depth, clipping and blending. Verify that survey, field and team controls stay hidden.

Connect a developer-enabled headset, approve USB debugging in the headset, and select its serial from `adb devices -l`. Set `QUEST_SERIAL` in your shell. Keep the headset awake, complete any system dialogs and run from `quest/`.

```sh
adb -s "$QUEST_SERIAL" install -r app/build/outputs/apk/debug/app-debug.apk
adb -s "$QUEST_SERIAL" shell am start -a android.intent.action.MAIN -c com.oculus.intent.category.VR -n com.sloopworks.landform/.MainActivity
adb -s "$QUEST_SERIAL" logcat -s Landform
```

Check for **OpenXR stereo**, **First stereo frame submitted** with GL error zero, and **Scene uploaded**. A successful install or cached activity launch alone does not establish rendering. On each target model, inspect both eyes, aerial orientation, contrast, table manipulation, Touch and hands, VR teleport, tracked floor placement, rejected flag mismatch, recentering, pause and resume. Pair a second client, check pointer position and saved annotations in each direction, then verify viewer restrictions, owner revocation and logout. Turn on Channels and Drainage together. Open **Layers → Legend**, compare both sets of lines in each eye, then return and verify the switches stayed on. Hide a layer and reopen the legend to check that only its symbols disappeared. Page through Example patches in **Details** and check that every label clears the controls. Check actual frame timing on hardware before making performance claims.

## Quest 3S device check

A sideloaded debug build with the native sources in `3e31f63` ran the public demo on a Quest 3S. After the system boundary prompt, OpenXR reached focused state, reported a tracked stage and hand aim support, and submitted two layers at 1680 × 1760 per eye. The first submitted frame reported GL error zero. The renderer then confirmed the aerial texture upload. The headset reported about 72 frames per second in a short steady sample at a 72 Hz target. There were stale frames during startup. This is a single launch check, with no sustained performance guarantee.

The later guide and 3D cover build also reached focused state on a Quest 3S and submitted two layers with zero initial GL errors. The app reported aerial, canopy and building buffers present. A separate, offscreen device test rendered the public study with its real GLES shaders, fixed viewpoints and no camera input. The bundled model produced 1,730 canopy clusters and 14 buildings. These checks do not evaluate human comfort or speech recognition quality.

The turn, inspection and floating legend update ran on the Quest 3S GPU in an offscreen test. It rendered both eye positions with the packaged study, Android text and synthetic input. The test checked a quarter turn with simultaneous zoom, the highlighted outline, direct Details and the pinned layout passed through the Android bridge. Live compositor output and the feel of tracked pinches require a separate wearer check.

The Quest 3S also rendered stereo pairs offscreen with Details open on the study outline. Synthetic hands pushed the table 35 cm while turning and spreading, then pulled it 55 cm closer. Aiming at a marker highlighted it while the outline record stayed open. Selecting the marker updated the record.

The hand control regression suite uses offset hand positions, seated and standing eye heights, both controller triggers, simultaneous input sources, pinch drift, interrupted tracking, missed targets and head aim. For a physical check, point at both ends of the strip and at Layers with each hand, try with an idle Touch controller present, then select a tab with head aim. Close the panel, confirm both pointers and test a quarter turn while spreading around a steady midpoint. Check that the center stays put. Open Details on a line. Push and pull with both hands, then combine that motion with a turn and spread. Release in both orders and interrupt tracking mid-turn. Verify that the card keeps the line until you select a pin. Try a single pinch and each trigger. Check gold emphasis, panel overlap and paging in both AR and VR. A debug build reports the first tracked hand pointer, index pinch and accepted hand selection, paired pointers and two-hand gesture separately in the local Landform log. No button identities, poses or images are logged.

Check the view seated and standing. Look down across the entire table, then up at the horizon. Pin the key. Move each surface to a different side with one hand and resize it with the opposite trigger. Check the corner buttons, legend and help text. Move the key over a line. Check that paging works without selecting the line. Interrupt a drag by losing tracking. Switch AR and VR, use Home, reopen the app and check that the last completed adjustments survived. Verify **Reset layout** restores all three surfaces and leaves the model and any draft path in place.

Run `npm run test:collaboration` from the repository root for pairing, access grants, shared edits and revocation. The live journey pairs a browser and the Java room client on one synthetic account against the public sample in local Miniflare. It checks presentation handoff, pointers and preview cleanup. Private process pipes replace the Android TLS transport. Any reported times describe the local test harness. They exclude a real network and headset rendering.

For a wearer check, pair a headset and browser on the same account. Take turns presenting. Focus an off-center selection, turn east and zoom to twice the fitted view. Verify the local room anchor stays still, then match layers and move a panel. Break away with each stick or both hands and confirm your local layer choices return. Verify that a fresh **Follow** is required on handoff and reconnect. Test interruption while pointing and sharing a draft, a role change, a link failure with periodic updates and sign-out. Check comfort, visibility of labels in both eyes, actual network delay and frame timing separately on each target device. Physical alignment at independent landmarks and multiple headsets sharing a space need separate checks.

For a wearer check of shared evidence, have three people point to nearby features. Check label separation in both eyes, then choose a mark with a long formatted note and two synthetic uploads. Use either trigger and both hands to open a portrait and landscape photo in turn. Move Details and use two hands over the map while reading. Try a slow or failed request, access change, layer hide, pause, Home and reselection during loading in passthrough and VR. Confirm that a dismissed image never returns on its own.

For a wearer check of project layers, open a synthetic property with two layers and inspect a pin, a note with attachments and a crossing path. Hide one layer and verify both legends and picking. Switch targets, set a note and draw a circle and rectangle with each trigger and each hand. Review the white and gold previews in AR and VR. Try a boundary crossing, a missing cell, undo and save. Verify the author and layer in the browser. Revoke editing access with a draft open. Confirm that nothing posts and that returning to **Local demo** clears private data. Save a proposed grade from the browser and confirm the proposed height and disabled alignment on Quest.

## Implementation references

Quest reads the scene's `proposedGrade` boolean to label elevations. Only scenes without the flag use the legacy `Proposed grade · base ` caption prefix. Proposed surfaces always disable alignment.

The [room protocol](project-service.md) lets the headset reuse unchanged marks and layers while refreshing the current role and peers. Saved paths share the draped inspection geometry in survey coordinates. The renderer uploads a new path buffer on scene, mark or visibility changes, including an empty set after removal. Both eyes reuse that buffer with the current placement. Flags, pointers and draft lines still update every frame.

`ProjectLayers.hpp` keeps target and visibility choices by ID in memory. `MarkGeometry.hpp` checks controls against the outline and terrain, expands two-point shapes into ordinary paths and projects marks onto the scene. Its grid crossings come from the same `Terrain` routine as runoff. `LandformRoom.java` supplies the property revision and checks the mark version before removal. `LandformPhotos.java` keeps uploaded file references in Java. Native scene data has only the attachment types and the count of available photos. `PhotoPreview.java` loads a selected file from the authenticated project route without redirects or disk caching. It checks the expected media type, signature and size up to 24 MiB, rejects animated images, limits source dimensions to 16,384 pixels per side and 60 million pixels total, and requests a software decode up to 640 pixels on the longer side. The room rechecks the role, revision, mark version and chosen file before display. `XrHud.java` composes the selected image into the panel texture in memory. Original bytes, file names, URLs and file identifiers stay out of graphics commands and session messages.

The Android activity delegates room state to one Java worker. `LandformSync.java` uses OkHttp to upgrade the fixed HTTPS origin to a secure WebSocket with the paired bearer in the authorization header. `LandformLive.java` coalesces motion at up to 20 messages per second. The live roster replaces HTTP account presence while connected. `LiveTable.hpp` converts study focus and relative rotation to each headset’s placement and eases the view locally. The regular HTTP service remains authoritative for role, revision and saves. Motion updates cross the bridge separately from durable marks. While HTTP is busy, the command queue coalesces aim, view and sketch updates between ordered actions such as Stop and Save. The native render thread receives immutable versions, parses updated data and prepares the terrain on a background task, then uploads changed buffers and textures. The [platform plan](platform-plan.md) describes the shared property contract. Terrain picking tests bounds on 12-by-12-cell patches before testing the exact drawn triangles. The private picker reads on a separate thread. `SiteModel.hpp` validates camera stops and point or Gaussian data on a background task outside the project scene and room code. For Gaussians, it expands half precision rotations and scales into covariances once. `Gaussian.hpp` provides a stable radix sort in the model’s local view direction. At most one sort is pending, shared across eyes. Each eye projects the covariance into a screen ellipse with its own OpenXR matrix. The GPU draws depth-ordered instanced quads with premultiplied alpha. `FlowModel.hpp` prepares display ribbons from the browser’s ordered drainage paths alongside the terrain. It splits each line at the display grid and triangle diagonals, omits edges touching unsupported cells and limits work to 90,000 display intervals per study. Only supported saved vertices contribute to a reach profile. Both eyes use the same animation phase and static instance buffer. OpenXR owns the two eye projections and swapchains. GLES 3 draws the indexed elevation surface, textured panels and instanced line strips. See Meta’s [manifest requirements](https://developers.meta.com/vr/documentation/native/android/mobile-native-manifest/?device=QUEST), [passthrough API](https://developers.meta.com/vr/documentation/native/android/mobile-passthrough/), [hand tracking declarations](https://developers.meta.com/vr/essentials/app-compatibility/) and [hand ray guidance](https://developers.meta.com/vr/design/indirect_interactions_bp/).
