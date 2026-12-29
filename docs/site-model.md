# Review a site model

Go to **Plan → Site model · Photos & video**, choose **Site model** in Landscape or Property atlas, or open the planner with `#model`. Start with the packaged study. You can explore the terrain and use **Guide** without an account, camera, headset or AI. Opening the model does not request a live data source.

## Read the study

1. In **Study**, choose a surface and optionally a group of lines or points. Read the source note and available color key. Aerial pixels supply color. Elevation comes from the grid. The viewer leaves holes where ground support is missing and clips to the outline. A point can cover more than one screen pixel. Inspect the source grid to check coverage.
2. Drag to orbit **Tabletop**. Pinch, scroll or use the zoom buttons. **First person** normally steps between eight virtual viewpoints. A selected water route provides its own stops. Switch layers to compare the same view. Focus the canvas for arrow keys, plus, minus and Home.
3. Choose **Property atlas & imports** to manage other evidence, **Explore 3D** for the main terrain tools or **Field AR** to preview a supported tint and line or point group. The available actions follow the study and access level. The surface and group choices here do not change saved layer defaults.
4. When available, **Change study area** opens the existing elevation and field outline importers. Switching studies clears a private capture. Finish choosing the study before importing a view.

Open **Sources & accuracy** to check the provider date, grid spacing, height datum and available probe evidence. The small grid-north preview shows ground support and gaps at its sampling resolution. A provider date can be a release date. Missing dates stay unknown. A complete-looking preview cannot establish measurement accuracy.

With a shared property open, choose **Lines and points → Shared marks** to inspect saved pins and paths. Filter to one note, or choose **Drainage** first and then pick a mark to view with the flow. Add notes and paint paths in the [workspace](workspace.md). Participant pointers are temporary. The [grade brush](grade.md) creates a proposed surface. Restore original terrain for a surveyed comparison.

## Share a tabletop

On a saved property, confirm **Projects → Join session** and choose **Open tabletop**. A team member can choose **Present**. Choose **Follow** to adopt the presenter's focus, grid heading, relative zoom and relief. Your tilt stays local. **Match project layers** temporarily uses their hidden layers. **Explore freely**, orbit, zoom or change the focus to resume independent control and restore your previous layer visibility. When the presenter stops, another device can present. Choose Follow again for the new presentation.

- Choose **Focus** and tap covered terrain to center the table. Choose **Point** to show others a ring at a tap or along a drag. On a keyboard, use the arrows and Enter after selecting either tool. Choose Point again or press Escape on the view to clear it. When several people point at the same place, follow the colored rings to each device label. A dashed **Preview** is a temporary sketch.
- Open **Project layers** to show or hide a layer. Choose a pin or path in **Shared marks** to read its formatted note, author, layer and resource counts. Reading a saved mark also works outside a live session.
- Choose **View photo** or **View video** to open one uploaded original beside the tabletop, or below it on a phone. Press Play to start a clip. Your selection and playback stay on your device. **Close** or Escape returns to the note. Changing marks, hiding the layer, leaving the tab or disconnecting clears the preview. Select the file again to reopen it.
- **Open resources in Edit** closes the tabletop and opens the selected mark. Use Edit to follow an external link, or **Edit mark** to change notes and attachments if you have editing permission. The tabletop never contacts external media sites.
- The browser shares the Study tabletop on screen. Opening a private view, a first-person stop or a browser headset experience ends presenting and following. Native Quest has its own [Team controls](quest.md#work-together). Temporary pointers and sketch previews disappear if the connection is interrupted.

## Compare a local orthophoto

On a referenced study choose **Compare orthophoto or relief**. Select **Orthophoto** for an orthorectified photograph or **Shaded relief** for a rendered surface or bare-earth image. Use one north-up, uncompressed classic GeoTIFF in the exact study CRS and horizontal units. Use PixelIsArea, 8-bit RGB with optional unassociated alpha, no overviews or separate mask. Limits are 24 MiB, 4096 pixels per side and 6 million source pixels. A camera photo without a map transform needs processing first.

For shaded relief, record the provider, surface type, acquisition period and any datum limitations. Use only the known date precision. A surface model can show trees and roofs while bare earth can omit a building entirely. This display accepts rendered colors and supplies no elevation samples. The alignment editor keeps the relief label with visual picks, leaves height blank and starts with snapping off. If the outline disagrees with what you observe, turn off **Mapped buildings** and check another source before choosing landmarks.

Drag the slider to compare the local image on the left with available study imagery on the right. Record the source and any known capture date. Inspect stable corners before using **Show on study table**. The percentage describes visible samples in the displayed study rectangle. An edge tile can cover only part of it. Transparent gaps stay blank here and show relief on the table. The original imagery, terrain, elevation measurements and water products remain intact. The local image can also be used in **Align with landmarks** and **Preview a patio** when selected. Choose **Compare or remove local image** to discard it. It stays out of projects and downloaded studies.

## Preview a patio

Choose **Preview a patio**. The center starts at the study probe. Tap the map to move it. Use **Fit site** or **Fit patio** to change the extent. Compare three sizes and finishes, adjust width and depth in metres or rotate clockwise from grid north. The area and perimeter belong to the horizontal design. The app checks the footprint against the study boundary and available terrain. **Ground range** is the spread of sampled existing heights where resolution supports that comparison. It stays unknown on coarse or unsupported terrain.

**3D table** drapes a pattern over existing ground. **Show study runoff in 3D** overlays the original study channels. To test a change in grading or drainage, use the existing field design tools. The pattern supplies no design elevation, infiltration, cut or fill, slope correction or procurement allowance. **Done** closes the local draft. In a joined project, editors and owners can review and share a proposed outline and its label. Other participants can inspect it as a path. No imagery is sent.

## Follow modeled water

Choose **Explore water flow** or set **Lines and points** to **Drainage**. Tap a channel to trace its path. The dedicated study view draws a solid terrain mesh and animated lines. A confirmed terrain comparison can also display the moving channels over a local point cloud.

Use **Network** to compare branches, **Trace** for a ground profile and **Catchment** for the land feeding the start or last visible link. **Minimum upstream area** changes the shared Landscape threshold. Surface choices and camera stops remain local to this view. **Pause** and the speed control are independent of scenario time. The opening through the model at a survey gap indicates unknown elevation.

From **Trace** or **Catchment**, move the profile cursor and choose **First person** to see the route from that point. In a supported browser, **AR table** offers the miniature. **Enter VR** uses either the miniature or the selected first-person stop. Select to turn the table or advance one stop in VR. See [Water](landscape.md#follow-a-route) for interpretation and [Field AR](field-ar.md) for room placement, alignment and an in-headset layer menu.

At a selected trace station inspect **Ground**, mapped soil and available evidence dates. **Show on map** moves the study probe. In a joined project **Prepare check pin** lets an owner or editor review a note and its audience before sharing.

## Review Gaussian scenes

Under **Photos & video**, select one or more private `.lfgauss` files. **Local scene** switches between paths. **Cameras** gives a first-person view at saved stops. Drag to look around or scrub along the path. Stops can be interpolated. **Tabletop** orbits a cropped model of the subject. **Overhead** is a local perspective view and can be tilted. Keep measurements on the study map. Open **Model properties** to inspect opacity, which has no hydraulic meaning.

Choose [**Explore**](gaussian.md#explore-a-generated-view) at a camera to move away from its saved position. Drag to look and hold a direction button to move. On a keyboard use **W A S D**, with **Q** to lower and **E** to rise. Select **← Camera** or press **Home** to return. **Generated view** has no camera observation, ground following or collision detection. Return to a camera before inspecting photo landmarks or entering XR.

For an independently surveyed visit, select the matching browser-only `.lfplace` and its one `.lfgauss` together. See the [Gaussian guide](gaussian.md) for preparation. Compare only after checking the displayed reference, fit and independent checks. The runoff overlay is clipped to the survey marks and drawn through the scene. Toggle it to check the same viewpoint. **Sources & accuracy** shows a white outline of the surveyed area. Inspect underlying slope and visual height offsets with **Inspect Gaussian properties**. Returning to a closed dialog requires confirmation again.

To inspect a point in multiple original camera positions, open the matching `.lfanchors` with a centered scene. **Photo landmarks** lets you select a detail on the table, step through its observed cameras and check whether the original pick depends on a particular view. [Inspect photo points before mapping](landmarks.md#inspect-photo-points-before-mapping) explains the controls. A photo landmark has no geographic position.

For an estimated position use [Align with landmarks](landmarks.md). Reopen a saved estimate by choosing its `.lflandmarks` with the scene. A separate `.lfdates` can supply camera source dates. Neither file enables a surveyed comparison. In a **confirmed** Gaussian survey comparison, choose **Shared marks** to show a pin, path or all eligible annotations within the control area. Marks start hidden. They can remain visible through buildings or vegetation. New project data clears the selection.

After confirming a comparison, open **Sources & accuracy** and inspect the point or Gaussian properties. The report samples the available ground, slope, canopy and mapped land cover at the projected location of each eligible point. Counts describe the distribution of captured samples. Use the original grids or polygons to calculate property area. A tree canopy visible over a patio cannot tell you what the surface beneath it is made of.

## Compare visits

1. Start with the matching referenced study. In **Photos & video**, select each centered `.lfgauss` together with its optional `.lfdates`, `.lfanchors` and either its `.lflandmarks` estimate or its `.lfplace` survey file. Each companion must match the model bytes. Multiple paired scenes open **Visit map**. A single landmark file opens the editor first. Choose **Done** to return to the scene.
2. Choose **Add visit** to append another scene or **Visit map** to map a gallery you already opened. You can also reach the map from **Study** while a local scene is loaded. Map up to 16 distinct scenes and 256 MiB of files per tab. A plain gallery can still list up to 64 models.
3. **Fit visit** frames the selected camera path and fit points. **Fit site** returns to the full study. A dashed outline shows where the selected fit has control. Positions beyond it are extrapolations. Map estimates can be shifted together. A survey file requires separate reference and terrain checks for each visit every time you open the map.
4. **Coverage** shows cells with color from one or more scenes inside each fit area. A colored cell can be a leaf or roof. A gap can mean missing observations or insufficient control. Percentages describe the study outline at this grid resolution. The same footage can contribute to multiple reconstructions. **Scene colors** uses the highest Gaussian center in each cell, preferring the selected scene, then the other visits in file order. Gaps show the study. **Study** hides the color grid.
5. Pick a location or move the cursor with arrow keys and press Enter. Visits with color in that cell come first. Use **Nearby cameras** to switch to another approximate horizontal position. A nearby camera might face away or be on another level. **Open camera** shows the selected first-person stop. **Tabletop** opens the selected model in orbit mode. Return to **Cameras** to see that stop. Each scene renders separately. **Done** dismisses the map.

The visit map is a private visual index. It cannot establish absolute accuracy, supply a ground height, authorize a terrain comparison, place field marks or change runoff. Save individual alignment files before replacing a gallery, changing study or leaving the tab. Private visits, reference files and survey decisions stay out of projects, offline study exports, AI summaries and native Quest.

## Bring in a visit

**Photos & video** accepts the local lab's private 3D view JSON, including in a downloaded study. Pick or drop the file. **Remove view** releases the copy in this tab. Closing the panel keeps it available until a study or profile change, page exit or reload. An invalid replacement leaves the previous view intact.

For new media, use a computer with a trusted copy of this repository. From the checkout, run the following in a terminal and keep it open.

```sh
cd explorations/site-reconstruction/lab
uv run --python 3.12 --with-requirements requirements.txt python app.py
```

The first run downloads dependencies. See the [capture instructions](https://github.com/SloopWorks/landform-planner/tree/main/explorations/site-reconstruction) for targets, camera setup, the synthetic garden and optional GPU training.

1. From the supported planner origin or the local preview on port 8789, choose **Open local Site capture** to try the synthetic garden. For your own batch, choose files, review the count and size and choose **Send to local Site capture**. Only proceed if you started the lab at `http://127.0.0.1:8846`. The selected files go to that window. Use **Prepare** there to start processing. If a popup or connection is unavailable, use the lab directly and move the JSON privately.
2. Use overlapping photos, short clips or a private Quest capture ZIP. The picker accepts up to 48 media files under 384 MiB combined, plus one optional target JSON within the same byte limit. The lab applies additional checks and keeps at most 48 prepared views. Use five surveyed fit marks and two independent checks in the same frame. A clip alone supplies no survey reference.
3. Confirm the marks, solve and review the residuals. Fix wrong measurements or collect better views if the checks fail. Keep the check marks independent. Choose **Open in planner** or **Save private 3D view**. Both transfer the centered model with its camera stops and check summary. Clear the lab batch separately.
4. Review camera coverage and step between recovered positions. A direction counts saved camera positions around the center. It cannot tell you how much of a surface was visible. Gaps, blur and stereo artifacts can resemble real features. Record any independent observation at the **study probe** after checking its location.

Keep original files and all exports private. Even centered points can identify a place. Disconnecting ends the planner handoff. It does not delete a running lab job or downloads. Neither private view is included in projects, notes, saved studies, image review or collaboration. The optional Gaussian viewer and training bundle stay in the lab workflow.

## Compare a surveyed capture

The default centered view has no location. If **Use this study reference** is available, first verify the projected grid and height datum independently. Copy the full line into **Survey frame** before reconstruction. The line records the projected northwest grid corner in the grid's native horizontal units. For every target, supply east and south **offsets from that corner in metres** and **absolute elevation in metres** in the named vertical datum. The order is east, up, south. There is no automated reprojection or vertical conversion.

Choose **Save private study view** in the lab. This additional file includes location data. Open it in **Photos & video**, expand **Compare with terrain**, check the reference and confirm. Toggle **Show capture** to compare the same viewpoint with the terrain alone. Leaving the comparison restores separate views. Confirmation is required again on reentry.

After confirming, choose **Lines and points → Drainage**. Orbit the tabletop or use **First person** to step between recovered cameras. **Show capture** keeps the camera and channel geometry fixed while hiding or showing reconstructed points. Use **Pause** and the speed control on screen before entering AR or VR. Motion starts paused with reduced motion enabled.

The overlay follows the modeled direction on the study elevation grid. It can appear through objects and keeps gaps in the survey open. Pale blue indicates incomplete contributing areas. A narrow crop may contain no visible channels at the current threshold. Open **Study** for threshold changes, profiles and catchment analysis. Reconstructed points never contribute to drainage calculations. Playback speed is illustrative. Depth and velocity remain unknown.

The browser checks the exact reference string, reported reference uncertainty up to 0.10 m, reported horizontal and vertical check errors up to 0.30 m, center coverage and a coarse height bound. The reference requires compatible grid dimensions, an EPSG identifier and a recognized height datum label. These are consistency checks on an editable file. Only the surveyor can verify what the labels and marks actually mean. Unsupported, synthetic and mismatched captures stay separate. Comparison clips to covered ground. It never changes elevation, supplies missing data, places a flag or authorizes field alignment.

## Choose a display

| Mode | What you see | Controls |
| --- | --- | --- |
| Site model on a screen | Study, centered capture or explicitly confirmed comparison | Orbit or review viewpoints. Reset with Home. |
| Site model in a supported secure XR browser | **AR table** places a miniature relative to the initial tracked pose. **Enter VR** uses the selected table or first-person view. | Stay stationary. Select to turn the miniature or advance a camera in VR. Use system controls to exit. Loss of tracking clears the placement. |
| [Field AR](field-ar-xr.md) | Study layers only. The separate placement tools use a detected surface or, for qualifying surveys, manually identified flags. | Start in preview. **Guide → Review a site model** ends field viewing before returning. |
| [Native Quest](quest.md#open-a-private-site-model) | Centered private view from the Android local document picker in **Local demo** | Open **Guide → Bring a site model**. Inspect the AR or VR table and close it to resume the demo. |

## Get guidance

**Guide** offers three local steps before capture and adapts after import. Review the worst reported errors, sparse areas and neighboring camera stops. On supported, signed-in desktop sessions, **Ask AI to prioritize** can reorder the work for a specific goal. Run `npm run vision`, preview the exact summary in its separate window and decide whether to send it. The [desktop guide](intelligence.md) accepts a fixed goal and optional counts, detail type and rounded errors. Only predefined lessons can return. It cannot change a model, infer a missing surface or start a sensor. **Replay local guide** restores the local sequence.

## Data flow and review loops

```mermaid
flowchart TD
  Study[Survey, imagery and plan] --> Layers[Study surfaces and AR layers]
  Layers --> Table[Site model viewer]
  Layers --> Field[Field AR preview]
  Field -->|End session| Table
  Visit[Photos, video or Quest ZIP] --> Lab[Local reconstruction]
  Lab --> Check{Fit and independent checks}
  Check -->|Correct or reshoot| Visit
  Check -->|Centered view| Table
  Check -->|Centered JSON or Gaussian file| Headset[Native Quest local table]
  Lab -->|Optional Gaussian training| Scene[Local appearance file]
  Scene --> Table
  Scene -->|Matching private placement| Match
  Check -->|Separate private study file| Match{Reference and confirmation}
  Study --> Match
  Match -->|Match| Table
  Match -->|Mismatch| Separate[Keep separate]
  Table --> Inspect[Review errors, gaps and cameras]
  Inspect -->|Optional summary and consent| Guide[Prioritized lessons]
  Guide --> Inspect
  Inspect -->|Improve coverage| Visit
```

For changes, run the browser and host checks in the checkout's `docs/platform-plan.md`. Use synthetic fixtures for the media round trip. A browser simulator can check both eye buffers, selection and tracking loss. It cannot validate lens comfort, passthrough, the headset picker or field accuracy.
