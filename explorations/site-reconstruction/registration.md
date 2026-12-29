# Registration across visits

Keep two questions separate. Where did the camera stand relative to an earlier reconstruction? Can we place both reconstructions in the same measured site frame? A good answer to the first question does not establish the second. In particular a small pixel residual can coexist with a large distance error along the viewing ray.

For target placement, camera baselines and a proposed way to correct drift before training, see [Aligning property photos and Gaussian splats](anchor-networks.md) and the [synthetic comparisons](anchor-experiments.md).

## Choose an alignment method

| Evidence | Method | Release boundary |
| --- | --- | --- |
| Same rigid features seen across overlapping clips and stills | Match across sources and solve one camera bundle with a lens group per physical camera, crop and stabilization mode. Repeat with different starting pairs. | One local appearance model if the shared tracks, recovered poses and reserved views agree. |
| Established reference, new view of the same region | Estimate each new camera against a frozen set of triangulated reference tracks with [resection.py](lab/resection.py). | Relative camera poses and rejection reasons. Keep the reference unchanged until review. |
| Independent reconstructions with the same measured targets | Register each separately, then run [combine.py](lab/combine.py) on two to four local training exports. | A clipped, centered point view with a separate signed error report. |
| Similar wall or roof, few crossing angles, variable vegetation or mismatched height data | Keep separate. Capture another translated arc across the gap or measure controls. | No inferred connection between paths. |

Prefer fixed corners where several surfaces meet, features at different heights and features nearer and farther than the building. Keep sliding doors, parked vehicles, shadows, glossy windows, foliage and moving people out of control sets. Use dated contours and terrain to look for a systematic tilt, offset or implausible camera height only where datum and physical ground are comparable. A close fit to an estimated building shell cannot validate that shell.

## Repeated measured visits

1. Establish an origin, axes, units, height datum and independent reference uncertainty. Use the [capture instructions](README.md#try-it-locally). Measure **A–E** for fitting across and around the area. Include a raised fit point away from the common plane. Leave **F and G** inside the footprint and well apart. Include an independent check away from the plane as well. Put the targets on stable supports and document their centres. A slope by itself does not resolve a reflection.
2. Walk overlapping arcs with translation. Observe each target sharply at least three times with a wide baseline. Repeat from another height and angle. Keep a fixed lens and crop per stream. Record bridge views that include the end of one arc and start of the next. Keep a separate pass out of model development.
3. Solve each batch separately in the lab. Inspect the recovered pixels. Save the target JSON and the private training ZIP. For later visits, load that target file alongside fresh media. Recheck the actual marks, references and independent measurements. Never reuse pixel locations, fit a failed check, or assume a moved target is unchanged.
4. In the lab directory, run the following with **trusted local lab ZIPs only**. Keep all inputs and outputs outside the checkout. The output directory must be new.

```sh
umask 077
uv run --offline --python 3.12 --with-requirements requirements.txt python combine.py \
  "$HOME/private/combined" "$HOME/private/visit-one.zip" "$HOME/private/visit-two.zip"
```

5. Open [player.html](lab/player.html) and choose **view.json** for tabletop, first person or a supported stationary WebXR session. Review **report.json** privately, including signed errors per check and visit pair. Use `addToViewCoordinates` to recover the supplied east, up, south metres. Do not substitute the training offset. The two files together remain sensitive.

The merger verifies the original cameras against the export, triangulates the observations again, checks the centered transform and requires identical axes, frame description, mark IDs, roles and targets. It rejects mixed synthetic/real data and repeated decoded images. Different encodings or adjacent frames may still duplicate observations. The operator must establish independent acquisition.

Each visit must pass the [single-visit checks](README.md). For each pair and each held-out mark, subtract the two **signed** error vectors before taking horizontal distance and absolute vertical error. Reject the entire merge if either exceeds 0.30 m. For example, vertical errors of +0.20 and −0.20 m fail together. The viewer summary shows the worst individual or pairwise check in each component. The report keeps the individual and pairwise values. A shared error in the reference itself is invisible to this test.

Combine only supported sparse points within the common horizontal hull, with vertical outlier trimming and an equal allocation per visit. Keep at most 240,000 points and 48 representative stations. This deliberately preserves conflicting surfaces for inspection. It cannot separate seasonal change from reconstruction drift. The merge does not train a new Gaussian model, change the shared project format, or send data to any service.

## Localize new images without changing a reference

Use an original trusted COLMAP sparse reconstruction and its matching SIFT database. Keep original **distorted** image observations and feature order. Rectified training models, normalized trainer outputs and standalone PLY files cannot substitute for this pair. To create a small reference, prepare 5–48 upright overlapping JPEGs in one private folder and run the following from the lab directory. Keep a single fixed lens per resolution. Use the calibrated COLMAP workflow separately if multiple lenses share a size.

```sh
umask 077
export STUDY="$HOME/private/study"
uv run --offline --python 3.12 --with-requirements requirements.txt python - <<'PY'
from pathlib import Path
import os
from reconstruct import reconstruct
root = Path(os.environ["STUDY"])
work = root / "reference"
work.mkdir()
reconstruct(root / "originals", work)
PY
uv run --offline --python 3.12 --with-requirements requirements.txt python resection.py \
  "$STUDY/reference/sparse/0" "$STUDY/reference/features.db" \
  "$STUDY/new" "$STUDY/lenses.json" "$STUDY/relative.json"
```

Use a new folder of 1–512 upright, prepared JPEGs from one fixed lens, or a separate COLMAP SIFT database for multiple query cameras. Supply calibrated parameters for the exact prepared resolution. For example, the synthetic fixture uses `{"1":[1200,800,1040,600,400,0]}`. Keys are query database camera IDs, 1 for a folder. Values are width, height, common focal length in pixels, principal x and y in COLMAP pixel-edge coordinates, then the SIMPLE_RADIAL coefficient k1. Use a separate camera for a changed crop. Do not copy these synthetic numbers to a real camera.

For persistent placement, repeat with `--masks "$STUDY/masks"`. Provide one upright grayscale PNG per prepared query at the exact same resolution, for example `frame.jpg.png` for `frame.jpg`. Use 255 where keypoint centres can be trusted and 0 everywhere else. Leave a margin around moving objects because descriptors sample adjacent pixels. A missing or invalid mask stops the run. Record masks before scoring. If a full image passes but fixed surfaces alone fail, keep the result specific to that recording. Add more stable landmarks before using it across dates.

The reference remains fixed. The solver rejects a mismatched feature table or an invalid calibration. It keeps tracks with at least three observations, at most 1.5 px mean error and a ray pair at least 2° away from parallel or antiparallel. Average normalized RootSIFT descriptors per track. Require a nearest-to-second distance ratio below 0.82. Keep one vote per reference track and per small image cell. Partition reference IDs once across all query views, reserving every third ID from the main camera fit.

| Relative pose test | Acceptance rule |
| --- | --- |
| Positive depth and reprojection | 4.5 px at 1440 px long edge, scaled proportionally. Median accepted residual at most half this limit per fold. |
| Inlier support | At least 32 fit and 16 check inliers, each at least 25% of its fold. Convex hulls cover at least 12% and 6% of the image respectively. |
| Geometry | Smallest singular value of centered fit inliers exceeds 2.5% of the largest. |
| Independent pose | A separate solution on reserved correspondences agrees within 1° and 2% of median fit depth. The second pose can veto the first. It never adjusts it. |

Inspect all-candidate medians, counts, support and rejection reasons together. A few good matches among repeated windows can look convincing. Try disjoint negative views and a new baseline. These thresholds are provisional screening rules. The check folds share the same calibration and reference model. They cannot test absolute location, rule out symmetric structures or establish independence of neighbouring video frames.

The output contains only accepted poses and diagnostics for all candidates. For a point X in the reference frame the camera coordinates are `R @ (X - C)`, right, down, forward. R is a row-major 3×3 array. Units and origin are arbitrary. Never send this output to a geographic layer or interpret a pixel error as a distance in metres.

## Review appearance separately

Freeze the geometric reference, pose split, image tests and negative controls before comparing trainers. Keep reserved images out of colour fitting and stereo initialization. Document any earlier use for intrinsics or geometry. When adding accepted views, preserve the exact reference frame and lens when rectifying both pixels and intrinsics. Compare old and mixed models at the **same** camera poses and resolution. Record full-frame PSNR, SSIM, opacity coverage, regressions and example failures. Compare against the nearest training image when there is no older model. Also test the interpolated path at unsampled times.

In [splat.package](lab/splat.py), pass one study per continuous route. Identical encoded payloads share storage and GPU uploads. Supply optional `tests` as separately localized cameras with rectified JPEG data URLs in `original`. The viewer uses those exact poses for comparison and restores the original playback position. Avoid blending across different visits, gaps in registration or unrelated models. A visually plausible Gaussian center is not a survey observation.

Run the [lab tests](README.md#verify) for changes. They include independent rendered cameras, actual feature extraction, a blank view, biased checks, planar and mirrored controls, changed targets, repeated views, a shifted export and two independently reconstructed visits. All repository fixtures are synthetic.
