"""Localize new images in a frozen COLMAP model. Never assign metric or site coordinates."""

import argparse
import json
import os
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

import cv2
import numpy as np
import pycolmap
from PIL import Image

from register import require

# Screening thresholds for small outdoor studies, not uncertainty estimates.
MIN_TRAIN = 32
MIN_CHECK = 16
MAX_RATIO = 0.82
PIXELS_AT_1440 = 4.5


def features(database, image):
    row = database.execute(
        "SELECT rows,cols,data FROM descriptors WHERE image_id=?", (image,)
    ).fetchone()
    require(row and row[1] == 128, "Use COLMAP SIFT descriptors.")
    if not row[0]:
        return np.empty((0, 128), dtype=np.float32)
    d = np.frombuffer(row[2], dtype=np.uint8).reshape(row[0], 128).astype(np.float32)
    return np.sqrt(d / np.maximum(1, d.sum(axis=1, keepdims=True)))


def reference(model, database):
    """One RootSIFT descriptor per well-supported track, independent of track length."""
    centers, descriptors = {}, {}
    require(3 <= len(model.images) <= 512, "Use a local reference with 3–512 images.")
    for i, image in model.images.items():
        name = database.execute("SELECT name FROM images WHERE image_id=?", (i,)).fetchone()
        require(
            name and name[0] == image.name,
            "Reference database does not match the model.",
        )
        d = features(database, i)
        require(len(d) == image.num_points2D(), "Reference keypoint counts differ.")
        pixels = keypoints(database, i, len(d))
        require(
            np.allclose([p.xy for p in image.points2D], pixels, atol=1e-4, rtol=0),
            "Reference keypoint positions differ. Use the original distorted model.",
        )
        centers[i], descriptors[i] = image.projection_center(), d

    ids, xyz, means = [], [], []
    for key, point in sorted(model.points3D.items()):
        if point.track.length() < 3 or not 0 <= point.error <= 1.5:
            continue
        track = point.track.elements
        rays = point.xyz - np.stack([centers[o.image_id] for o in track])
        norms = np.linalg.norm(rays, axis=1)
        if not np.isfinite(norms).all() or norms.min() < 1e-9:
            continue
        rays /= norms[:, None]
        if np.abs(rays @ rays.T).min() > np.cos(np.deg2rad(2)):
            continue
        v = np.mean([descriptors[o.image_id][o.point2D_idx] for o in track], axis=0)
        if np.linalg.norm(v) < 1e-6:
            continue
        ids.append(key)
        xyz.append(point.xyz)
        means.append(v / np.linalg.norm(v))
    require(100 <= len(ids) <= 120000, "Use a reference with 100–120,000 stable tracks.")
    return np.asarray(ids), np.stack(xyz), np.stack(means)


def correspondences(index, uv, descriptors, size):
    """A match can vote once per track and once per small region of the image."""
    ids, xyz, means = index
    if not len(descriptors):
        return ids[:0], xyz[:0], uv[:0]
    raw = cv2.BFMatcher().knnMatch(descriptors, means, k=2)
    candidates = sorted(
        (a.distance / b.distance, a.queryIdx, a.trainIdx)
        for a, b in raw
        if a.distance < MAX_RATIO * b.distance
    )
    used, cells, pairs = set(), set(), []
    for _, query, ref in candidates:
        cell = tuple(np.floor(uv[query] / (max(size) / 160)))
        if ref in used or cell in cells:
            continue
        used.add(ref)
        cells.add(cell)
        pairs.append((query, ref))
    q, r = np.array(pairs, dtype=int).reshape(-1, 2).T
    return ids[r], xyz[r], uv[q]


def _pose(xyz, uv, lens, dist, mask, limit):
    """Use only the assigned fold. A check-only fit can veto but never refine the primary fit."""
    ok, rot, t, inliers = cv2.solvePnPRansac(
        xyz[mask],
        uv[mask],
        lens,
        dist,
        iterationsCount=3000,
        reprojectionError=limit,
        confidence=0.999,
        flags=cv2.SOLVEPNP_EPNP,
    )
    require(ok and len(inliers) >= 8, "Insufficient geometric consensus.")
    idx = np.flatnonzero(mask)[inliers.ravel()]
    rot, t = cv2.solvePnPRefineLM(xyz[idx], uv[idx], lens, dist, rot, t)
    R = cv2.Rodrigues(rot)[0]
    C = -R.T @ t.ravel()
    require(np.isfinite(C).all() and np.isfinite(R).all(), "Invalid camera pose.")
    return R, C


def assess(ids, xyz, uv, size, lens, dist):
    """Inputs use COLMAP pixel-edge coordinates. Return diagnostics even on rejection."""
    w, h = size
    require(0 < w <= 8192 and 0 < h <= 8192, "Invalid prepared image size.")
    require(
        ids.ndim == 1
        and np.issubdtype(ids.dtype, np.integer)
        and xyz.shape == (len(ids), 3)
        and uv.shape == (len(ids), 2)
        and len(np.unique(ids)) == len(ids)
        and np.isfinite(uv).all()
        and np.all(uv >= 0)
        and np.all(uv < [w, h])
        and np.isfinite(xyz).all(),
        "Expected distinct finite reference tracks and in-frame pixels.",
    )
    require(
        lens.shape == (3, 3)
        and dist.shape == (4,)
        and np.isfinite(lens).all()
        and np.isfinite(dist).all()
        and 0.25 * max(size) <= lens[0, 0] <= 4 * max(size)
        and 0.25 * max(size) <= lens[1, 1] <= 4 * max(size)
        and 0 <= lens[0, 2] <= w
        and 0 <= lens[1, 2] <= h
        and np.array_equal(lens[2], [0, 0, 1])
        and lens[0, 1] == lens[1, 0] == 0,
        "Check the lens calibration for the prepared images.",
    )
    # Stable partition for the entire reference. A feature used to fit a frame
    # cannot be counted as independent validation on its neighbours.
    check = ids % 3 == 0
    fit = ~check
    limit = PIXELS_AT_1440 * max(size) / 1440
    report = {
        "accepted": False,
        "candidates": len(ids),
        "checkCandidates": int(check.sum()),
        "limitPx": limit,
    }
    try:
        require(
            fit.sum() >= MIN_TRAIN and check.sum() >= MIN_CHECK,
            "Too few independent matches.",
        )
        R, C = _pose(xyz, uv, lens, dist, fit, limit)
        predicted = cv2.projectPoints(xyz, cv2.Rodrigues(R)[0], -R @ C, lens, dist)[0].reshape(
            -1, 2
        )
        depth = (xyz - C) @ R[2]
        error = np.linalg.norm(predicted - uv, axis=1)
        good = (depth > 0) & (error <= limit)
        for name, subset in (("fit", fit), ("check", check)):
            selected = good & subset
            n = int(selected.sum())
            hull = cv2.convexHull(uv[selected].astype("f")) if n >= 3 else None
            report[name] = {
                "medianAllPx": float(np.median(error[subset]))
                if np.isfinite(error[subset]).all()
                else None,
                "count": n,
                "total": int(subset.sum()),
                "coverage": cv2.contourArea(hull) / (w * h) if hull is not None else 0,
                "medianInlierPx": float(np.median(error[selected])) if n else None,
            }
        for name, minimum, area in (
            ("fit", MIN_TRAIN, 0.12),
            ("check", MIN_CHECK, 0.06),
        ):
            group = report[name]
            require(
                group["count"] >= max(minimum, 0.25 * group["total"])
                and group["coverage"] >= area
                and group["medianInlierPx"] <= limit / 2,
                f"Insufficient {name} support or image spread.",
            )
        points = xyz[good & fit]
        axes = np.linalg.svd(points - points.mean(0), compute_uv=False)
        require(axes[-1] > axes[0] * 0.025, "Reference support is nearly planar.")
        other_R, other_C = _pose(xyz, uv, lens, dist, check, limit)
        angle = np.rad2deg(np.arccos(np.clip((np.trace(other_R @ R.T) - 1) / 2, -1, 1)))
        displacement = np.linalg.norm(C - other_C) / np.median(depth[good & fit])
        report.update(centerFraction=float(displacement), rotationDeg=float(angle))
        require(
            angle <= 1 and displacement <= 0.02,
            "Independent camera solutions disagree.",
        )
        report.update(accepted=True, R=R.tolist(), C=C.tolist())
        return report, (predicted, error, good, check)
    except (ValueError, cv2.error) as exc:
        report["reason"] = str(exc) if isinstance(exc, ValueError) else "Unstable pose solution."
        return report, None


def database(path):
    return sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)


def keypoints(queries, image_id, expected):
    n, cols, blob = queries.execute(
        "SELECT rows,cols,data FROM keypoints WHERE image_id=?", (image_id,)
    ).fetchone()
    require(n == expected and (not n or cols >= 2), "Malformed keypoint table.")
    if not n:
        return np.empty((0, 2))
    return np.frombuffer(blob, np.float32).reshape(n, cols)[:, :2].astype(float)


def read_mask(folder, name, size):
    path = (folder / (name + ".png")).resolve()
    require(path.is_relative_to(folder.resolve()) and path.is_file(), "Missing query mask.")
    with Image.open(path, formats=["PNG"]) as img:
        require(img.mode == "L" and img.size == size, "Use an exact-size grayscale query mask.")
        values = np.asarray(img)
        require(np.all((values == 0) | (values == 255)), "Use a binary mask with 0 or 255.")
        return values == 255


def localize(index, queries, image_id, size, lens, dist, mask=None):
    desc = features(queries, image_id)
    pixels = keypoints(queries, image_id, len(desc))
    if mask is not None:
        require(mask.shape == size[::-1] and mask.dtype == bool, "Query mask mismatch.")
        require(np.all(pixels >= 0) and np.all(pixels < size), "Unexpected keypoint position.")
        x, y = np.floor(pixels).astype(int).T
        included = mask[y, x]
        pixels, desc = pixels[included], desc[included]
    ids, xyz, uv = correspondences(index, pixels, desc, size)
    report, details = assess(ids, xyz, uv, size, lens, dist)
    if details is None:
        return report, None
    predicted, error, good, check = details
    return report, {
        "ids": ids,
        "xyz": xyz,
        "uv": uv,
        "predicted": predicted,
        "error": error,
        "good": good,
        "check": check,
    }


def extract(folder, destination):
    """One fixed lens per folder of upright, already prepared JPEGs."""
    names = sorted(p.name for p in folder.iterdir() if p.is_file() and p.suffix.lower() == ".jpg")
    require(1 <= len(names) <= 512, "Use a folder with 1–512 prepared JPEGs.")
    opts = pycolmap.FeatureExtractionOptions(num_threads=4)
    opts.sift.max_num_features = 4500
    opts.sift.peak_threshold = 0.0045
    pycolmap.extract_features(
        destination,
        folder,
        image_names=names,
        camera_mode=pycolmap.CameraMode.SINGLE,
        reader_options=pycolmap.ImageReaderOptions(camera_model="SIMPLE_RADIAL"),
        extraction_options=opts,
        device=pycolmap.Device.cpu,
    )
    with closing(database(destination)) as db:
        found = db.execute("SELECT name FROM images ORDER BY name").fetchall()
        require([row[0] for row in found] == names, "Some prepared views could not be read.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path, help="Trusted sparse/0 folder")
    parser.add_argument("reference_db", type=Path, help="Original features.db")
    parser.add_argument(
        "query_db",
        type=Path,
        help="A folder of upright JPEGs (camera 1) or a separate COLMAP SIFT database",
    )
    parser.add_argument(
        "lenses", type=Path, help="JSON mapping query camera IDs to [w,h,f,cx,cy,k1]"
    )
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "--masks", type=Path, help="One grayscale image.jpg.png per query, 255 to include"
    )
    args = parser.parse_args()
    os.umask(0o077)
    require(
        not args.output.resolve().is_relative_to(Path(__file__).resolve().parents[3]),
        "Use a new, private output outside the checkout.",
    )
    require(
        not args.reference_db.samefile(args.query_db),
        "Supply a separate query capture.",
    )
    lenses = json.loads(args.lenses.read_text())
    model = pycolmap.Reconstruction(args.model)
    cv2.setNumThreads(4)
    cv2.setRNGSeed(1)
    pycolmap.logging.minloglevel = pycolmap.logging.ERROR
    with TemporaryDirectory() as scratch, closing(database(args.reference_db)) as ref:
        queries = args.query_db
        if queries.is_dir():
            queries = Path(scratch) / "queries.db"
            extract(args.query_db, queries)
        with closing(database(queries)) as db:
            rows = solve(model, ref, db, lenses, args.masks)
    with args.output.open("x") as f:
        json.dump(
            {
                "frame": "reference reconstruction only",
                "units": "arbitrary",
                "cameras": rows,
                "convention": "p_camera = R @ (X_reference - C), right down forward",
                "lenses": lenses,
                "masked": args.masks is not None,
            },
            f,
            allow_nan=False,
            indent=2,
        )
    print(f"{sum(r['accepted'] for r in rows)}/{len(rows)} relative poses. No site release.")


def solve(model, ref, db, lenses, masks=None):
    index = reference(model, ref)
    images = db.execute(
        "SELECT image_id,name,camera_id,width,height FROM images JOIN cameras USING(camera_id) "
        "ORDER BY name"
    ).fetchall()
    require(1 <= len(images) <= 512, "Use 1–512 query images.")
    rows = []
    for key, name, cid, w, h in images:
        require(str(cid) in lenses, "Missing query lens calibration.")
        width, height, f, x, y, k = lenses[str(cid)]
        require((w, h) == (width, height), "Prepared dimensions do not match calibration.")
        result, _ = localize(
            index,
            db,
            key,
            (w, h),
            np.array([[f, 0, x], [0, f, y], [0, 0, 1]], float),
            np.array([k, 0, 0, 0], float),
            read_mask(masks, name, (w, h)) if masks is not None else None,
        )
        rows.append(dict(image=name, cameraId=cid, **result))
    return rows


if __name__ == "__main__":
    try:
        main()
    except (
        ValueError,
        OSError,
        TypeError,
        KeyError,
        RuntimeError,
        sqlite3.Error,
        cv2.error,
    ) as exc:
        raise SystemExit(f"Registration stopped. {exc}") from None
