# From a site visit to a 3D walkthrough

**Run the local prototype** to check whether photos and clips can place a small scene against surveyed marks. Use the [implementation plan](design.md) for the full product and the [model comparison](models.md) for photographic rendering, model licenses, privacy and cost.

This experiment is separate from the hosted planner, project API and native Quest app. It builds a **colored point cloud** and camera stops. The result is a visual estimate in the survey frame you supply. It cannot establish that the frame itself is correct, certify geographic accuracy, infer walkable terrain or locate a property by itself. The lab does not train a photographic model. It exports inputs for one.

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
5. When the browser advertises immersive VR, choose the mode first and then **Enter VR**. In tabletop, select turns the model in 22.5° steps. In first person, select moves to the next camera at true model scale. Use the system exit to leave VR. Each eye has its own projection. Missing tracking clears both views. The scene recenters when tracking returns. This is a stationary viewing experiment, with no field alignment or passthrough.
6. **Clear batch** removes the active job. Stop the server with Ctrl+C when done. A reload in the same tab tries to clear its previous batch. If the tab was closed, restart the server before the next batch.

## Record a small patch

- **Choose controls first.** Survey five fixed points A–E and independently measure F and G inside their footprint. Use one grid with an explicit origin and height datum. Enter metres east, up and south relative to that origin. For northing measurements, south is origin northing minus point northing. All heights must be known. The lab records your description and acknowledgement, with no automated CRS or geoid conversion.
- **Make them visible.** Either print the [seven target pages](http://127.0.0.1:8846/targets) and measure the center of each black square, or choose unmistakable fixed features and click them yourself. These are [OpenCV markers](https://docs.opencv.org/4.x/d5/dae/tutorial_aruco_detection.html) using the [AprilTag 36h11 dictionary](https://docs.opencv.org/4.x/de/d67/group__objdetect__aruco.html), IDs 0–6. Give each target a clear white border and enough size for sharp corners after downsampling. Keep them stationary. Never reuse one ID on two targets.
- **Walk a loop or arc.** Use landscape or portrait consistently, a fixed lens, crop and zoom per image size, and short exposures. Move sideways, look back and vary camera height. Capture textured ground and the sides of objects. Keep every target sharp in three or more widely separated frames. Spinning in place, windblown foliage, water and changing zoom often fail. Exclude passersby and private details before capture.
- **Drop a batch.** JPEG, PNG, HEIC/HEIF, MP4, M4V and MOV are accepted subject to the available decoder. Use 5–48 distinct prepared views and less than 384 MiB per request. Trim each clip to under 24 seconds, up to 3,000 frames and 12 megapixels per frame. Stills are limited to 55 megapixels. The lab keeps the sharpest frame in each half-second bucket using actual presentation times, normalizes upright orientation, scales the long edge to at most 1,440 px, and skips near duplicates. It reports the presence of some location tags without using them as a track. No audio is analyzed.
- **Review the marks.** Select a letter and check the dot in different frames. Click to add or correct it, or remove it from a view. The number beside the letter counts observations. On repeat visits drop the saved **target JSON** with the new media, then check that the targets have not moved. This file restores only coordinates and reference information. The lab detects targets again. Confirm the survey details before processing.

## What passes

These provisional cutoffs are for testing a visualization workflow. A different site extent, accuracy need or sensor requires its own validation.

| Test | Required for the local preview |
| --- | --- |
| Relative reconstruction | One accepted component, at least five well-supported cameras covering at least 80% of prepared views, at least 100 retained tracks. Each retained track has three views or more and mean reprojection error at most 1.5 px. Each retained camera observes at least 25 such tracks. |
| Reference | Declared worst uncertainty at most 0.10 m. Five fit marks span at least 3 m horizontally and 0.5 m vertically. Their horizontal convex hull covers at least 10% of squared span. Two checks are inside and separated by at least 30% of span. Marks must be distinct. |
| Triangulation | Each mark must be in at least three matched views with a ray pair separated by at least 5° and away from antiparallel. Every observation is in frame and in front of the camera. Worst reprojection error is at most 3 px. |
| Placement | Fit one positive-scale rotation and translation to A–E. Report fit and independent errors separately. Reject if any horizontal distance or absolute vertical error exceeds 0.30 m. The ZIP includes signed residuals and RMS by group. |
| Rendering | At least 100 sparse points inside the horizontal control hull before vertical outlier trimming. Add stereo estimates only from textured, color-consistent regions supported by two pairs with distinct left views. Cap the total at 240,000 points. A stereo vote is a heuristic. Even inside the hull there can be gaps, false surfaces and drift. Camera stops may lie outside the hull. |

A perfectly consistent survey shifted three metres as a whole can pass. So can a mistaken common datum. A passed check describes **only the sampled errors in the supplied frame**. Two checks cannot establish an accuracy distribution. Never transfer this preview into planning, staking, grading or routing.

## Private files

Use trusted inputs. The single-user server binds to IPv4 loopback, checks host and POST origin, and uses a per-job key. The server holds temporary images, the feature database and sparse model in OS temporary storage. Force-quitting can leave files behind. Clear the job and remove any remaining files on a shared machine. Clearing a batch does not erase downloads, browser history or the originals.

- **Target JSON** contains private surveyed coordinates. **3D view** contains centered geometry, colors, relative camera locations and check summaries. It omits source images and absolute coordinates, but a site may remain recognizable. A view file is editable and cannot prove a check was performed.
- **Train a photographic model** exports a private ZIP with prepared images, the transformed COLMAP reconstruction in `sparse/0` and `registration.json`. It includes camera observations, frame timing, all survey marks and areas outside the display hull. Adding `addToTrainingCoordinates` to centered training coordinates recovers local east, up, south metres. Verify model compatibility, undistort using the matching camera model, mask sensitive pixels and test the inverse transform before training. See the [rendering choices](models.md).
- Keep all three files private and outside the checkout. The lab never contacts a project, geocoder or model service. Only the synthetic generator is intended for shared testing.

## Verify

Run the following from the lab directory. For the browser test, first run `npm ci` at the repository root with Node 24, have Playwright Chromium available, and start a fresh, empty lab in another terminal.

```sh
uv run --python 3.12 --with-requirements requirements.txt python -m unittest -v
node browser.mjs
```

The Python tests generate camera views, encode video, mix video and stills, detect actual targets, exercise rejection cases, reopen a training export and verify a recovered camera. The browser journey checks a deliberately wrong height, successful correction, phone-sized layout, private export and reopening, two simulated WebXR viewports, tracking loss and selection. No site media is included. The [validation plan](design.md#validation-and-release) separates these tests from field and hardware work.
