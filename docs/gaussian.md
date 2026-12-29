# Private Gaussian scenes

Open **Site model → Photos & video** and choose one or more `.lfgauss` files. An ordinary gallery lists up to 64 files and decodes the selected scene. [Visit map](site-model.md#compare-visits) can index up to 16 distinct scenes with separate alignments and dates. Each retains its own camera path and local frame. Reopening a different scene never aligns it to the previous one. Treat these files as sensitive images of a place, even without coordinates.

- **Cameras** starts near the training views. Some paths include interpolated positions. Scrub or step between camera positions, drag to look around and press Home to reset the current view. A different window aspect crops the recovered lens. Expect the most detail close to photographed viewpoints.
- **Explore** starts at the selected camera on screen. Hold a direction button or use **W A S D** to move forward, left, back and right. **Q** lowers the view and **E** raises it. Drag to look or use the arrow keys. On a touchscreen, hold a direction with one finger and drag on the image with another. Select **← Camera** with its number, or press **Home** or **Escape**, to return to the original position and orientation.
- **Tabletop** and **Overhead** show a cropped region near the initial subject. Drag to orbit and pinch or scroll to zoom. Overhead looks down the initial camera's local up axis using perspective. It can be tilted relative to gravity. It provides no map registration, north bearing or measurable ground surface.
- On supported secure WebXR browsers, use **AR table** for a miniature, or **Enter VR** to inspect the selected view. Stay stationary. Select turns the miniature or advances the VR camera. Tracking loss clears the view. See [Quest](quest.md) for the native client.

A Gaussian describes learned color, opacity and shape. Its center can move during training. A convincing image can contain missing ground, stretched foliage, invented surfaces or floating objects. **Use surveyed terrain and independent checks for analysis and placement.** The appearance file alone supplies no study coordinates, physical unit, capture date, location envelope, measurement accuracy or flow surface. The [Site model](site-model.md) keeps these views out of saved studies, shared projects and AI context.

### Explore a generated view

The viewer keeps the lens and levels any camera roll against the scene’s local up axis while exploring. That axis can be tilted relative to gravity. Forward follows your gaze. Sideways movement stays level in this frame. Travel is limited around the starting camera. For a different area, return and choose a nearby camera. The scene has no collision detection, measured travel distance or verified walking surface.

**Generated view** hides the camera source timestamp, photo observations, camera scrubber and XR entry. The scene summary still describes the whole source. Returning restores the camera's roll and any photo evidence. Alignment opens on a saved camera. Explore never creates an observation, updates the model or authorizes an overlay. An already confirmed comparison can show supported study runoff and marks while moving. Changing those layers preserves the local view and stops any held input.

Movement stops on release, interruption or loss of focus. Press or touch again to move. Changing scenes and closing the viewer discard the local offset. A context loss cancels exploration. The screen controls do not move the viewer in XR.

## Create a view locally

Use the site reconstruction lab environment from `explorations/site-reconstruction/lab`. Choose a new private output outside the checkout. The converter reads the lab viewer's JSON constant as data without executing the surrounding HTML. It accepts one selected path per file, a zero-based path index and a viewer of at most 192 MiB. It drops labels, comparison photos, survey metadata and any other extra fields. Keep the original viewer and training audit separately if needed.

```sh
uv run --python 3.12 --with-requirements requirements.txt python gaussian.py /private/view.html /private/scene.lfgauss --index 0
```

For **new** training from a trusted local lab ZIP, the optional command below also writes `model.lfgauss` and `provenance.sqlite` alongside `model.ply` and `view.html`. It runs Brush locally for 2,400 steps. Use a fresh directory. Native COLMAP readers require trusted data.

```sh
uv run --python 3.12 --with-requirements requirements.txt python train.py /private/training.zip /private/new-run --brush /path/to/brush_app --catalog
```

The SQLite snapshot records only that run's input and output lineage. It contains archive and model SHA-256 digests, recovered camera input membership, available source digests and acquisition evidence. It never pairs an unrelated existing model to an archive. The catalog describes the model's inputs collectively. Individual Gaussians have no inferred date. No background task, recurring index or upload is enabled. Remove unwanted downloads and runs yourself.

The private ZIP's `registration.json` records `provenance.format = landform-sources-1`. Join `trainingFrames` to `frames[].name`, then `frames[].source` to `provenance.sources[].source`. Only recovered inputs belong to the training set. Stills retain validated EXIF DateTimeOriginal with any usable fractional seconds and offset. An offset permits UTC indexing. An unzoned time retains its civil day only. Video presentation ticks and Quest device nanoseconds are independent clocks. File times, model generation and relative camera stops supply no acquisition date. Unknown dates stay unknown. Source hashes and camera dates stay out of the prepared browser manifest and display files. Keep the ZIP and catalog private.

## Private source dates and visual alignment

A catalog run can provide a compact camera index without changing the model or retraining it. From the lab run the following with the original trusted inputs.

```sh
uv run --python 3.12 --with-requirements requirements.txt python -B scene_dates.py /private/training.zip /private/new-run /private/scene.lfdates
```

Choose the resulting `.lfdates` alongside its `.lfgauss`. You can include either one `.lflandmarks` or one `.lfplace` in the same selection. The camera caption identifies its source and known acquisition time. A missing clock zone stays unknown. A video date belongs to the source recording. Frame offsets and Quest device clocks are retained separately in the local audit.

`shared/camera-dates.ts` checks a strict JSON file up to 16 KiB containing the exact scene digest, a bounded list of sources with a digest and acquisition time or null, and a source index per camera. The list excludes file paths, coordinates and images. Existing scenes without a trusted matching catalog still open and keep unknown dates. Individual Gaussians have no asserted acquisition timestamp. Keep all companion files private.

[Align with landmarks](landmarks.md) matches map references to calibrated camera views and recomputes a local visual estimate. Survey overlay checks remain separate.

## Compare a registered scene with surveyed terrain

This separate, opt-in step needs the original trusted training ZIP, its own `--catalog` output directory, surveyed control uncertainty and the exact projected study label. Copy the label from the study used to survey the controls. Enter the same uncertainty in metres that was declared at solve time. Do not substitute a nearby frame or estimate a reference from appearance. The example below uses shell variables for these two values.

```sh
uv run --python 3.12 --with-requirements requirements.txt python place.py /private/training.zip /private/new-run /private/site.lfplace --frame "$STUDY_FRAME" --accuracy "$CONTROL_UNCERTAINTY_M"
```

The command checks both file hashes against the catalog, rejects the synthetic demo, rereads the registered camera model and re-triangulates the original observations. It requires five or more fit marks, two or more independent checks, reference uncertainty at most 0.10 m and maximum horizontal and vertical residuals each at most 0.30 m. It recovers display scale from camera baselines and verifies all camera centers, orientations and lenses. Hashes check consistency within a trusted run. They cannot authenticate a survey or establish the quality of individual splats.

In **Photos & video**, open one `.lfgauss` together with its matching `.lfplace`. Expand **Compare with terrain**, review the reference and confirm only after checking the survey. Choose **Compare runoff in 3D**. Runoff comes from the study terrain. It is drawn over the image, so lines can remain visible through vegetation or structures. Motion indicates routing direction. It cannot establish water depth or prove that a visible obstacle will divert flow.

Keep `.lfplace` private. It can identify the site. It is a browser-only JSON file up to 16 KiB, separate from `model.lfgauss`. The `landform-gaussian-placement-1` record binds the model SHA-256 to the frame, reference accuracy, check count, horizontal and vertical maxima, and the convex fit footprint in east/south metres. Use the row-major rotation in `EUS = originEUSm + metresPerUnit × displayToEUS × displayXYZ`. The origin can fall outside the fit polygon. Compare supported observations only inside the polygon with known study elevations. The checks apply to the control survey. Terrain and water calculations remain independent of appearance.

## Check an existing scene against original photos

For older local exports, a separate offline lab path can test real survey observations without training again. It needs the original viewer, exact converted scene, matching SIMPLE_RADIAL COLMAP binary tables, registered numeric JPEGs and an independently measured survey for location verification. You can inspect the original photo points before a survey. An existing `.lflandmarks` provides a visual hypothesis only. Keep the original catalog workflow for scenes prepared by that lab.

1. Run `original_survey.py prepare` with the exact study frame. In the checkout open the lab’s `original-control.html` as a local file. Choose **Open worksheet**, optionally including the matching private `.lflenses` file from **lenses**. Use **Choose JPEGs** for this camera path. The editor checks photo hashes and dimensions and omits generated views.
2. Select a stable physical detail. Pick the same point in at least three originals. With **Show camera guides**, one observation can show an amber search line. With multiple views, a ring can help locate the point. **Zoom to guide** only adjusts the view. Inspect the underlying image and click the detail yourself. The arrow keys move the cross and Enter records a pick. A plausible match on a repeated feature can still be wrong.
3. Start with five fit points and two reserved checks. **Add survey point** creates an extra fit point or reserved check, up to 32 points. Choose roles before looking at survey errors. Keep the checks out of the fit. Spread the marks in two horizontal directions and at different heights, with depth away from a single wall. **Save draft** writes a private JSON file. Use **screen** with **--omit-one** before surveying to see which individual photos are indispensable.
4. Optionally run `original_survey.py anchors` to export only the successfully triangulated display points. Open the resulting `.lfanchors` with the scene in **Photos & video** to [inspect the original camera positions](landmarks.md#inspect-photo-points-before-mapping). No geographic measurement or location file is needed.
5. **Field sheet** pairs the saved picks with original image details for identification on site. Verify the precise corner, surface or fastener and whether it has moved. The printout leaves the measurement fields blank. It still contains private images, labels and a study origin. Keep it off shared printers and public drives.
6. Under **Survey position**, enter east and south from the northwest study corner in metres, or switch **Horizontal reference** to the study grid and enter easting and northing in its native units. You can also [import a survey CSV](#exchange-a-survey-table). Height is always absolute up in metres in the stated vertical datum. The editor stores east, up, south in metres. Unknown values stay empty. It cannot convert between coordinate systems, correct a datum or determine the measuring instrument’s uncertainty.
7. Enter the survey identifier, date and documented uncertainty. Confirm the evidence and independence only after checking them. Edits clear the declarations. Save a new draft, run **check**, review fit and withheld errors, then use **release** only for a verified survey. Keep the source archive. Camera guidance is ignored during verification.
8. The resulting `.lfplace` applies to this scene and study only. Follow the same browser confirmation process as above. The app reports errors at measured points. It cannot certify a survey, infer drainage-grade precision or place an AR session in the field.

See the [lab instructions](https://github.com/SloopWorks/landform-planner/tree/main/explorations/site-reconstruction#check-original-photos) for commands, acceptance limits and unsupported inputs.

### Exchange a survey table

1. In **Original photos**, open the worksheet with its study frame. Save the photo picks. Choose **Survey CSV → Download blank CSV**. Keep the file with the **Field sheet** for the same scene. The scene code, roles and point descriptions identify the targets. Point numbers can repeat between visits. The export contains no prior measurements or survey declarations.
2. Complete only the three measurement columns. Use projected easting and northing in the units printed in the headers and absolute elevation in metres in the stated datum. Keep zero when measured. Leave all three cells empty for an unknown or changed feature. Use UTF-8, comma delimiters, decimal points and no thousands separators. Keep the column names, every row and the link column intact. You can sort whole rows.
3. Reopen the same worksheet and choose **Survey CSV → Open completed CSV**. Review the point names, roles and values. A different scene, changed picks, a missing row or a conflicting value prevents the whole import. Points added to the worksheet after export are left untouched. Blank rows never erase measurements. Apply only when the measurements belong to one survey record and date. For partial returns, keep that record with each draft.
4. **Apply to draft** fills missing values and clears the previous evidence fields and declarations. Enter the survey record, date and documented uncertainty again. Save a new draft and run the lab checks. The table link helps detect a mismatched worksheet. It cannot tell whether someone measured the right feature or moved values between rows. Keep the completed CSV, worksheet, photos and survey record private.

## LFGAUSS1

All numbers are little-endian. Exact length is `20 + 80 × camera count + 36 × Gaussian count` bytes, at most 18,400,020 bytes. The runtime contract is in `shared/gaussian.ts`. Every floating-point value must be finite.

| Field in order | Layout |
| --- | --- |
| Header | Eight ASCII bytes `LFGAUSS1`, then three unsigned 32-bit integers for Gaussian count (1–500,000), camera count (1–5,000), zero-based initial camera |
| Cameras | Twenty float32 per camera. Eye XYZ, right XYZ, up XYZ, back XYZ, fx, fy, cx, cy, width, height, illustrative depth, optional relative seconds (`-1` for unknown) |
| Centers | Three float32 XYZ per Gaussian, contiguous across all Gaussians |
| Attributes | Twelve float16 per Gaussian. Opacity logit, degree-zero spherical harmonic RGB, unit quaternion WXYZ, natural logarithms of three standard deviations, zero padding |

The camera basis is orthonormal and right handed. The initial eye is `(0, 0, 3.2)`, looking down −Z toward the origin at depth 3.2, with +X right and +Y up. All positions and sizes are in arbitrary display units. Camera lens parameters are in pixels. Opacity uses a sigmoid. Color channels use `0.5 + 0.282094792 × coefficient`. Reordering or transforming the model changes its identity. A future attribute or attribution buffer must match the exact model digest and index order.

WebGL 2 uploads packed attributes once, sorts by depth in 65,536 bins, projects each ellipsoid through the current eye matrix and composites instanced, premultiplied ellipses back to front. Parallel eyes reuse an order. When an optional photo landmark file would otherwise leave points outside the crop, inspection can center the tabletop on a compact group of those points. This affects presentation only. Table views limit the subject to a horizontal radius of 3.65, a vertical half-height of 2.4 and per-axis deviations up to 0.5 display units to exclude large distant backgrounds. Screen rendering caps the long edge at 1,280 pixels and redraws on interaction. WebGL 1 displays centers only. Performance depends on screen size, overlap and device. Stereo simulation verifies both eyes and tracking loss, without establishing headset frame rates.

## Verify

Run the browser checks from the repository root after a build. The synthetic file in `tests/fixtures/gaussian.mjs` also feeds the native checks.

```sh
LANDFORM_OFFLINE_BROWSER=1 node --test tests/gaussian.test.mjs tests/capture-model.test.mjs tests/explore-motion.test.mjs tests/browser/{gaussian-explore,site-model,landmarks}.test.mjs
node scripts/benchmark-site.mjs
cd explorations/site-reconstruction/lab
uv run --python 3.12 --with-requirements requirements.txt python -B -m unittest -v test_gaussian
```

The Python check uses a stand-in for the external trainer. Exercise actual GPU training separately with the lab's optional `TEST_BRUSH=1` browser check.
