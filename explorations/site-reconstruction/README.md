# From a site visit to a 3D walkthrough

**Run the local prototype** to check whether photos and clips can place a small scene against surveyed marks. Use the [implementation plan](design.md) for the full product and the [model comparison](models.md) for photographic rendering, model licenses, privacy and cost.

This experiment is separate from the hosted planner, project API and native Quest app. It builds a **colored point cloud** and camera stops. The result is a visual estimate in the survey frame you supply. It cannot establish that the frame itself is correct, certify geographic accuracy, infer walkable terrain or locate a property by itself. An optional local GPU stage trains a Gaussian appearance model after those checks. The [Quest capture panel](quest-capture/README.md) is a separate Android experiment.

For a second pass, follow [Registration across visits](registration.md). The local tools can recheck and combine measured visits or test new cameras against a frozen visual reference.

## Bring field photos from Edit

1. In Landform Planner, add selected JPEG captures to the **Model batch**. Move sideways between shots, keep the same lens and zoom, and overlap neighboring views. Include the measured targets and separate check points needed for registration.
2. Open **Model batch** and review the photos. Use **Download ZIP** before switching study or account, reloading or closing the tab. Keep the ZIP private and transfer it to the computer running this lab.
3. [Start the local lab](#try-it-locally) and choose **Choose media or capture ZIP**. Select `landform-field.zip` directly. If a batch is short, select additional photos or batches at the same time. Prepare at least five distinct overlapping views. The lab discards near duplicates and accepts at most 48 distinct views.
4. Review the detected targets, confirm the measurements and check registration. Only a checked reconstruction can provide the calibrated views needed for Gaussian training. Field pins and camera direction do not establish alignment.

Each batch holds up to 48 original JPEGs, 24 MiB per photo and 96 MiB total. The versioned archive uses numbered photos with no project IDs, account names, mark notes, GPS readings or camera headings added by the app. Original files may retain embedded metadata, including GPS. The lab reports the presence of location tags and strips them from prepared images. Adding a photo to the model batch is independent of sharing an attachment on a mark. Clearing one leaves the other intact.

## Try it locally

Use Python 3.12 with [uv](https://docs.astral.sh/uv/) from the repository root. The first launch downloads the listed software dependencies. No account, GPU, model weights, external inference or API key is needed. With dependencies cached, add `--offline` after `uv run`.

```sh
cd explorations/site-reconstruction/lab
uv run --python 3.12 --with-requirements requirements.txt python app.py
```

1. Open [Site capture](http://127.0.0.1:8846/) in one tab. Choose **Try the synthetic garden**. The lab renders 16 views and reads the seven printed targets back from the pixels. The survey positions are known by construction.
2. Select G. Change its **Up** value from 1.5 to 3 m. Choose **Check location & build 3D**. The check fails and the viewer stays closed. Restore the known fixture value and retry. The relative camera solve is reused. For real observations investigate the discrepancy and preserve independent tests. Never adjust a check to make the result pass.
3. Orbit and zoom the tabletop. **First person** starts at a recovered camera. Drag to look around and use the arrows to jump between captured positions. Grid bearing uses the declared local north. Empty patches mean there is insufficient support for a surface.
4. **Save private 3D view** writes a compact JSON file. Transfer this file privately to the viewing device. Open [player.html](lab/player.html) in a WebGL 2 browser and choose that file. For a browser that blocks local HTML or for immersive VR, serve **only the standalone player** from a trusted secure origin accessible to that device. Keep the JSON on the device and select it there. The player has no external dependencies. Do not expose the lab server over a network.
5. When the browser advertises immersive VR, choose the mode first and then **Enter VR**. Look down for the tabletop, centered 90 cm below your eyes and 1.2 m ahead. Hold both triggers or two tracked index pinches. Push both hands forward to move the model away or pull them back to bring it closer. Turn the line between your hands to rotate the model and spread or narrow the gap to zoom. Combine these movements in one grip. Release both hands before grabbing again. A single select turns the model 22.5°. In first person, select moves to the next camera at true model scale. Use the system exit to leave VR. Each eye has its own projection. Missing tracking clears both views. The scene recenters when tracking returns. This is a stationary viewing experiment, with no field alignment or passthrough.
6. **Clear batch** removes the active job. Stop the server with Ctrl+C when done. A reload in the same tab tries to clear its previous batch. If the tab was closed, restart the server before the next batch.

## Record a small patch

- **Choose controls first.** Survey five fixed points A–E and independently measure F and G inside their footprint. Raise a fit point and a check away from the common plane. Use one grid with an explicit origin and height datum. Enter metres east, up and south relative to that origin. For northing measurements, south is origin northing minus point northing. All heights must be known. The lab records your description and acknowledgement, with no automated CRS or geoid conversion.
- **Make them visible.** Either print the [seven target pages](http://127.0.0.1:8846/targets) and measure the center of each black square, or choose unmistakable fixed features and click them yourself. These are [OpenCV markers](https://docs.opencv.org/4.x/d5/dae/tutorial_aruco_detection.html) using the [AprilTag 36h11 dictionary](https://docs.opencv.org/4.x/de/d67/group__objdetect__aruco.html), IDs 0–6. Give each target a clear white border and enough size for sharp corners after downsampling. Keep them stationary. Never reuse one ID on two targets.
- **Walk a loop or arc.** Use landscape or portrait consistently, a fixed lens, crop and zoom per image size, and short exposures. Move sideways, look back and vary camera height. Capture textured ground and the sides of objects. Keep every target sharp in three or more widely separated frames. Spinning in place, windblown foliage, water and changing zoom often fail. Exclude passersby and private details before capture.
- **Drop a batch.** JPEG, PNG, HEIC/HEIF, MP4, M4V and MOV are accepted subject to the available decoder. Use 5–48 distinct prepared views and less than 384 MiB per request. Trim each clip to under 24 seconds, up to 3,000 frames and 12 megapixels per frame. Stills are limited to 55 megapixels. The lab keeps the sharpest frame in each half-second bucket using actual presentation times, normalizes upright orientation, scales the long edge to at most 1,440 px, and skips near duplicates. It reports the presence of some location tags without using them as a track. No audio is analyzed.
- **Review the marks.** Select a letter and check the dot in different frames. Click to add or correct it, or remove it from a view. The number beside the letter counts observations. On repeat visits drop the saved **target JSON** with the new media, then check that the targets have not moved. This file restores only coordinates and reference information. The lab detects targets again. Confirm the survey details before processing.

## Try a Quest photo batch

Use the separate [Quest 3 and 3S capture experiment](quest-capture/README.md) in a controlled indoor space. Meta [recommends indoor use](https://www.meta.com/quest/safety-center/). Use a phone for a site walk. The panel takes one forward RGB photo per deliberate shutter press and exports accepted photos to a local ZIP. Remove the headset before moving between stations. Keep the raw ZIP private.

Drop the original ZIP into the lab. Use at least five distinct overlapping views with translation, measured controls and two independent check points. The importer accepts only the version 1 manifest and its exact JPEG list, with at most 48 images and 192 MiB per pack. It keeps decimal nanosecond timestamps intact, binds each headset batch to a separate camera calibration and estimates the prepared lens from the images. It does not assume the sensor array exactly matches the exported image. A clock reading and static lens transform cannot place a camera in a room or on a site.

After a successful solve the private training ZIP records each recovered camera center in the supplied frame, the rotation from camera to east/up/south, and the estimated image calibration. The standalone point viewer omits those absolute positions and raw headset metadata. The panel has no GPS, live tracking or depth capture. See [future spatial integration](quest-capture/README.md#future-spatial-integration) for stereo, image-time poses, depth and tracking resets.

## Train an offline Gaussian viewer

For a GPU-equipped computer, obtain a trusted local copy of [Brush 0.3.0](https://github.com/ArthurBrussee/brush/releases/tag/v0.3.0) for your platform. This optional path was exercised on Apple Silicon. From the lab directory, start the server with the executable path specified at launch.

```sh
uv run --python 3.12 --with-requirements requirements.txt python app.py --brush /path/to/brush_app
```

1. Start with the synthetic garden or a small authorized batch. Verify the marks and build the point model. Review the residuals, including both check points.
2. Select **Train & save Gaussian viewer**. Keep this tab open. The single-user server will be busy during training. It passes only its own checked model and prepared imagery to the trainer. The trainer can see details beyond the checked footprint. The browser cannot choose an executable or pass arbitrary trainer inputs.
3. Open the downloaded HTML locally in a WebGL 2 browser. Drag slightly to inspect parallax, scrub or **Glide** through recovered cameras, switch to **Full frame**, or inspect Gaussian **Centers**. Long jumps between cameras cut directly to the next view. Phone browsers that block local HTML require a trusted private viewing origin. On secure devices with immersive WebXR, **VR** opens a seated stereo inspection. Select advances between studies when present. Use system exit to return. Lost tracking clears both eyes. There is no field alignment, passthrough or collision testing.
4. Keep the viewer private. It embeds learned appearance and relative camera positions. Treat stretches, gaps and floaters as reconstruction error. Centers can move to improve an image. Coverage and smooth rendering cannot certify geometry. The rendering uses illustrative stereo scale, even for a checked input.

To also retain the PLY, choose **Export photographic training data → Save training ZIP**. Use a fresh private output folder outside the checkout. Use only your own newly generated local lab ZIP. Native COLMAP readers expect trusted files.

```sh
uv run --python 3.12 --with-requirements requirements.txt python train.py /private/path/private-training.zip /private/path/new-folder --brush /path/to/brush_app
```

The command writes `model.ply` and `view.html`. It checks the registered camera transforms, rectifies the images and sparse model into matching pinhole cameras, and runs a fixed preview with 2,400 steps at up to 768 pixels and 145,000 degree-zero Gaussians. No language or image model calls are needed. The output keeps the centered coordinate system. Do not apply another trainer's normalization without undoing it. The temporary workspace is removed on normal completion. The original archive, outputs and browser downloads remain.

For a matching, unnormalized binary little-endian degree-zero PLY from this export, `python splat.py model.ply private-training.zip new-view.html` in the same environment packages another viewer without training. It accepts at most 500,000 Gaussians with WXYZ rotations, log scales and opacity logits. The browser uses a pinhole view with the prepared camera's intrinsics. The viewer applies screen-space covariance projection and depth-sorted compositing. Highlight precision depends on float framebuffer support. Keep the training archive to recover the original frame. The viewer omits the registration offset and survey record.

A custom study can attach held-out, rectified reference images to the corresponding virtual camera for **Compare**. The default trainer uses all registered images. It has no independent appearance test. For a quality evaluation, exclude test images from color initialization and training, render at a specified resolution, compare against a nearby training image, and separately disclose any use of those views for geometry or choosing a checkpoint. Hold back a new pass and independent survey points for an external check.

## What passes

These provisional cutoffs are for testing a visualization workflow. A different site extent, accuracy need or sensor requires its own validation.

| Test | Required for the local preview |
| --- | --- |
| Relative reconstruction | One accepted component, at least five well-supported cameras covering at least 80% of prepared views, at least 100 retained tracks. Each retained track has three views or more and mean reprojection error at most 1.5 px. Each retained camera observes at least 25 such tracks. |
| Reference | Declared worst uncertainty at most 0.10 m. Five fit marks span at least 3 m horizontally and 0.5 m vertically. Their horizontal convex hull covers at least 10% of squared span. Two checks are inside and separated by at least 30% of span. Marks must be distinct. The RMS thickness of fit points about their best plane and at least one check distance from that plane must each exceed the larger of 0.04 m and twice the stated reference uncertainty. |
| Triangulation | Each mark must be in at least three matched views with a ray pair separated by at least 5° and away from antiparallel. Every observation is in frame and in front of the camera. Worst reprojection error is at most 3 px. |
| Placement | Fit one positive-scale rotation and translation to A–E. Report fit and independent errors separately. Reject if any horizontal distance or absolute vertical error exceeds 0.30 m. The ZIP includes signed residuals and RMS by group. |
| Rendering | At least 100 sparse points inside the horizontal control hull before vertical outlier trimming. Add stereo estimates only from textured, color-consistent regions supported by two pairs with distinct left views. Cap the total at 240,000 points. A stereo vote is a heuristic. Even inside the hull there can be gaps, false surfaces and drift. Camera stops may lie outside the hull. |

A perfectly consistent survey shifted three metres as a whole can pass. So can a mistaken common datum. A passed check describes **only the sampled errors in the supplied frame**. Two checks cannot establish an accuracy distribution. Never transfer this preview into planning, staking, grading or routing.

## Private files

Use trusted inputs. The single-user server binds to IPv4 loopback, checks host and POST origin, and uses a per-job key. The server holds temporary images, the feature database and sparse model in OS temporary storage. Force-quitting can leave files behind. Clear the job and remove any remaining files on a shared machine. Clearing a batch does not erase downloads, browser history or the originals.

- **Target JSON** contains private surveyed coordinates. **3D view** contains centered geometry, colors, relative camera locations and check summaries. It omits source images and absolute coordinates, but a site may remain recognizable. A view file is editable and cannot prove a check was performed.
- **Export photographic training data** exports a private ZIP with prepared images, the transformed COLMAP reconstruction in `sparse/0` and `registration.json`. It includes camera observations, frame timing, all survey marks and areas outside the display hull. Adding `addToTrainingCoordinates` to centered training coordinates recovers local east, up, south metres. Verify model compatibility, undistort using the matching camera model, mask sensitive pixels and test the inverse transform before training. See the [rendering choices](models.md).
- Keep all captures, models and exports private and outside the checkout. The lab never contacts a project, geocoder or model service. Only the synthetic generator is intended for shared testing.

## Verify

Run the following from the lab directory. For the browser test, first run `npm ci` at the repository root with Node 24, have Playwright Chromium available, and start a fresh, empty lab in another terminal.

```sh
uv run --python 3.12 --with-requirements requirements.txt python -m unittest -v
node browser.mjs
node field-browser.mjs
```

For camera and Gaussian changes run the [panel host checks](quest-capture/README.md#build-and-host-checks), then run the following from this directory with JDK 17 and the Brush-enabled lab. The first command exercises the actual Java ZIP writer and the checked camera solve with synthetic inputs. The second performs a real GPU training run and checks the downloaded viewer with a phone-sized viewport.

```sh
TEST_QUEST_ZIP=1 uv run --python 3.12 --with-requirements requirements.txt python -m unittest -v
TEST_BRUSH=1 node browser.mjs
```

The Python tests generate camera views, encode video, mix video and stills, detect actual targets, exercise rejection cases, reopen a training export and verify a recovered camera. The browser journey checks a deliberately wrong height, successful correction, phone-sized layout, private export and reopening, two simulated WebXR viewports, tracking loss and selection. The field browser journey transfers 16 synthetic photos through the phone batch review, opens the ZIP with a separate target file, verifies the required registration step and checks the resulting Gaussian training archive. No site media is included. The [validation plan](design.md#validation-and-release) separates these tests from field and hardware work.
