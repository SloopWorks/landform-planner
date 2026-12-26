"""Combine two to four trusted local lab exports covering one surveyed footprint."""

import argparse
import base64
import hashlib
import json
import os
from itertools import combinations
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import BadZipFile

import numpy as np
import pycolmap
from PIL import Image

from media import MAX_EDGE, MAX_VIEWS
from reconstruct import components
from register import LIMIT, register, require
from surface import inside
from train import read_checked


def visit(archive, src, seen, point_budget):
    model, audit = read_checked(archive, src)
    spec = audit["observations"]
    require(type(audit["synthetic"]) is bool, "Missing capture type.")
    sizes = {f["name"]: tuple(f["size"]) for f in audit["frames"]}
    require(len(sizes) == len(audit["frames"]) <= MAX_VIEWS, "Invalid frame manifest.")
    for im in model.images.values():
        with Image.open(src / "images" / im.name, formats=["JPEG"]) as image:
            require(
                image.size == sizes[im.name] == (im.camera.width, im.camera.height)
                and max(image.size) <= MAX_EDGE,
                "Camera dimensions differ from the prepared image.",
            )
            fingerprint = hashlib.sha256(image.convert("RGB").tobytes()).digest()
            require(fingerprint not in seen, "Repeated image. Use independently captured visits.")
            seen.add(fingerprint)

    # Re-triangulate from pixels in the actual centered model. The archived
    # residuals alone cannot validate a visit or a repeated survey frame.
    cameras, xyz, colors = components(model, len(sizes))
    r, scale, offset, hull, stats = register(spec, cameras, sizes)
    targets = {m["id"]: {"role": m["role"], "eus": m["eus"]} for m in spec["marks"]}
    center = np.mean([m["eus"] for m in targets.values() if m["role"] == "fit"], axis=0)
    require(
        np.allclose(r, np.eye(3), atol=1e-6, rtol=0)
        and abs(scale - 1) <= 1e-6
        and np.allclose(offset, center, atol=1e-6, rtol=0)
        and np.allclose(audit["addToTrainingCoordinates"], center, atol=1e-6, rtol=0),
        "Exported model no longer agrees with the surveyed frame.",
    )
    # Preserve supported samples from each visit. Never average or fill gaps
    # between independently reconstructed surfaces.
    points = xyz + center
    mask = inside(points, hull)
    require(mask.sum() >= 100, "Too few stable points inside the control footprint.")
    span = np.ptp(hull, axis=0).max()
    low, high = np.percentile(points[mask, 1], [1, 99]) + np.array([-0.1, 0.1]) * span
    keep = np.flatnonzero(mask & (points[:, 1] >= low) & (points[:, 1] <= high))
    if len(keep) > point_budget:
        keep = np.random.default_rng(2).choice(keep, point_budget, replace=False)
    survey = {
        "frame": spec["frame"],
        "synthetic": audit["synthetic"],
        "targets": targets,
        "units": audit["units"],
        "axes": audit["axes"],
    }
    record = {
        "accuracy": spec["accuracy"],
        "residuals": stats,
        "points": len(keep),
        "views": len(cameras),
        "total": len(sizes),
    }
    stations = [(-c["R"].T @ c["t"] + center, c["R"][2]) for c in cameras.values()]
    return survey, hull, record, points[keep], colors[keep], stations


def compare(records):
    """Compare signed check errors before taking norms. Opposite drift must add."""
    checks = [
        {e["id"]: np.asarray(e["delta"]) for e in v["residuals"]["errors"] if e["role"] == "check"}
        for v in records
    ]
    pairs = []
    for i, j in combinations(range(len(records)), 2):
        deltas = {key: checks[j][key] - v for key, v in checks[i].items()}
        d = np.stack(list(deltas.values()))
        horizontal = np.linalg.norm(d[:, [0, 2]], axis=1).max()
        vertical = np.abs(d[:, 1]).max()
        require(
            max(horizontal, vertical) <= LIMIT,
            f"Visits {i + 1} and {j + 1} disagree on independent checks. "
            f"Worst horizontal {horizontal:.3f} m, vertical {vertical:.3f} m.",
        )
        pairs.append(
            {
                "visits": [i + 1, j + 1],
                "maximum": [float(horizontal), float(vertical)],
                "secondMinusFirst": {key: v.tolist() for key, v in deltas.items()},
            }
        )
    return pairs


def combine(output, archives):
    """Write a player-compatible view and a separate private audit only after every visit passes."""
    output = Path(output).resolve()
    require(
        not output.is_relative_to(Path(__file__).resolve().parents[3]),
        "Choose a private directory outside the checkout.",
    )
    require(not output.exists(), "Use a new output directory.")
    require(2 <= len(archives) <= 4, "Supply two to four independent visits.")
    seen, records, points, colors, paths = set(), [], [], [], []
    common = None
    for archive in archives:
        with TemporaryDirectory() as temp:
            survey, hull, record, xyz, rgb, path = visit(
                archive, Path(temp), seen, 240000 // len(archives)
            )
        if common is None:
            common = survey
        require(
            survey == common, "Use identical survey frame, mark IDs, roles and target coordinates."
        )
        records.append(record)
        points.append(xyz)
        colors.append(rgb)
        paths.append(path)

    pairs = compare(records)
    xyz = np.concatenate(points)
    center = (xyz.min(0) + xyz.max(0)) / 2
    span = float(np.ptp(xyz, axis=0).max())
    require(0 < span <= 1e5, "Invalid display extent.")
    stations = []
    for path, record in zip(paths, records):
        usable = [
            {"eye": (eye - center).tolist(), "forward": forward.tolist()}
            for eye, forward in path
            if np.linalg.norm(eye - center) < span * 5 and abs(np.linalg.norm(forward) - 1) < 0.001
        ]
        require(usable, "Visit has no cameras near the control footprint.")
        count = min(len(usable), 48 // len(records))
        stations.extend(usable[i] for i in np.linspace(0, len(usable) - 1, count, dtype=int))
        record["stations"] = count
    checks = [r["residuals"]["check"] for r in records]
    view = {
        "span": span,
        "count": len(xyz),
        "dense": 0,
        "geometry": base64.b64encode(
            (xyz - center).astype("<f4").tobytes() + np.concatenate(colors).tobytes()
        ).decode(),
        "demo": common["synthetic"],
        "views": sum(r["views"] for r in records),
        "total": sum(r["total"] for r in records),
        "stations": stations,
        "maximum": np.max([item["maximum"] for item in checks + pairs], axis=0).tolist(),
        "checks": checks[0]["n"],
    }
    report = dict(
        **common,
        addToViewCoordinates=center.tolist(),
        fitHullEastSouth=hull.tolist(),
        visits=records,
        comparisons=pairs,
        limitHorizontalVertical=[LIMIT, LIMIT],
        scope="Checks cover the supplied marks only. Points and stations are grouped by visit in input order.",
    )
    audit_text = json.dumps(report, allow_nan=False, indent=2)
    view_text = json.dumps(view, allow_nan=False, separators=(",", ":"))
    output.mkdir(mode=0o700)
    (output / "report.json").write_text(audit_text)
    (output / "view.json").write_text(view_text)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New private folder outside the checkout")
    parser.add_argument("visits", type=Path, nargs="+", help="Own private-training.zip files")
    args = parser.parse_args()
    os.umask(0o077)
    pycolmap.logging.minloglevel = pycolmap.logging.ERROR
    try:
        combine(args.output, args.visits)
    except (BadZipFile, KeyError, ValueError, TypeError, OSError, RuntimeError) as exc:
        parser.error(f"Combination stopped. {exc}")
    print(f"Wrote view.json and a private report.json for {len(args.visits)} checked visits.")
