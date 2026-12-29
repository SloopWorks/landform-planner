"""Create a separate private survey comparison for a trusted local --catalog run."""

import argparse
import json
import os
import re
import sqlite3
import struct
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile

import numpy as np

from combine import visit
from source_catalog import digest
from splat import ROOT, check

MAX_BYTES = 16 * 1024


def survey_axes(code, unit, datum):
    """Verified unit combinations for offline registration. See shared/survey-axes.cjs."""
    metric = (
        code in (3857, 5070, 6542, 6596, 6598, 27700, 32119, 32148, 32149)
        or 26901 <= code <= 26923
        or 32601 <= code <= 32661
        or 32701 <= code <= 32761
        or 25828 <= code <= 25838
        or 28348 <= code <= 28358
        or 7846 <= code <= 7859
    )
    us_feet = code in (
        2227, 2236, 2263, 2264, 2276, 2285, 2286, 2877, 2926, 2927, 6505, 6539, 6543, 6597, 6599, 32019
    )
    feet = code in (2251, 2252, 2253, 2265, 2266)
    horizontal = (metric and unit == "m") or (us_feet and unit == "us-ft") or (feet and unit == "ft")
    return horizontal and bool(
        re.fullmatch(
            r"NAVD88|CGVD2013|CGVD28|EGM2008|NGVD29|EGM96|ODN|EVRF2007|EVRF2019|"
            r"EPSG:(?:3855|5621|5701|5703|5713|5714|5773|6647|7968|9389|9390)",
            datum,
            re.IGNORECASE | re.ASCII,
        )
    )


def study_frame(label):
    match = re.fullmatch(
        r"EPSG:([1-9][0-9]{3,5}) NW (\S+) (\S+) (m|ft|us-ft) EUS metres absolute up (\S+)",
        label,
    )
    return (
        match
        and survey_axes(int(match[1]), match[4], match[5])
        and all(np.isfinite(float(x)) for x in (match[2], match[3]))
    )


def matching_run(catalog, archive_hash, model_hash):
    check(0 < catalog.stat().st_size <= 8 * 1024**2, "Unexpected catalog size.")
    uri = catalog.resolve().as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.execute("PRAGMA trusted_schema = OFF")
        check(db.execute("PRAGMA user_version").fetchone() == (1,), "Unexpected catalog version.")
        row = db.execute("""
            SELECT model.digest, archive.digest FROM asset model
            JOIN dependency d ON d.output_id=model.id AND d.role='archive'
            JOIN asset archive ON archive.id=d.input_id AND archive.origin_id=model.origin_id
            WHERE model.kind='gaussian' AND archive.kind='training-zip'
        """).fetchall()
        check(
            row == [("sha256:" + model_hash, "sha256:" + archive_hash)],
            "Model and training ZIP must match the same --catalog run.",
        )


def recover_transform(model, audit):
    """Recover the one similarity from camera baselines, then verify every pose."""
    with model.open("rb") as stream:
        magic, count, n, start = struct.unpack("<8sIII", stream.read(20))
        poses = audit["recoveredCameras"]
        check(
            magic == b"LFGAUSS1"
            and 1 <= count <= 500_000
            and 5 <= n == len(poses) <= 48
            and start == n // 2
            and model.stat().st_size == 20 + n * 80 + count * 36,
            "Wrong model or camera list.",
        )
        stations = np.fromfile(stream, "<f4", n * 20).reshape(n, 20).astype(float)
    check(
        np.isfinite(stations).all()
        and (stations[:, 18] > 0).all()
        and np.allclose(stations[start, :3], [0, 0, 3.2], atol=1e-6, rtol=0),
        "Invalid local cameras.",
    )

    # The archived cameras look along +Z with Y down. The viewer uses
    # right/up/back, with display axes defined by its initial camera.
    eyes = np.array([c["eyeEUS"] for c in poses])
    rotations = np.array([c["cameraToEUS"] for c in poses]) @ np.diag([1.0, -1.0, -1.0])
    transform = rotations[start]
    check(
        np.allclose(transform.T @ transform, np.eye(3), atol=1e-6, rtol=0)
        and np.linalg.det(transform) > 0,
        "Invalid display basis.",
    )
    axes = stations[:, 3:12].reshape(n, 3, 3).transpose(0, 2, 1)
    check(
        np.allclose(transform @ axes, rotations, atol=1e-6, rtol=0), "Camera orientations disagree."
    )
    sizes = {f["name"]: f["size"] for f in audit["frames"]}
    for station, pose in zip(stations, poses):
        k = pose["pixelK"]
        lens = [k[0][0], k[1][1], k[0][2], k[1][2], *sizes[pose["name"]]]
        check(np.allclose(station[12:18], lens, atol=1e-5, rtol=1e-6), "Camera lenses disagree.")

    local = stations[:, :3]
    spans = np.linalg.norm(local - local[start], axis=1)
    metric = np.linalg.norm(eyes - eyes[start], axis=1)
    distant = spans > spans.max() * 0.1
    check(distant.any(), "Missing camera baseline.")
    scale = float(np.median(metric[distant] / spans[distant]))
    check(1e-4 <= scale <= 1e4, "Invalid camera scale.")
    origin = eyes[start] - scale * (transform @ local[start])
    check(
        np.abs(origin).max() <= 1e6
        and np.allclose(origin + scale * local @ transform.T, eyes, atol=1e-3, rtol=0),
        "Camera baselines disagree.",
    )
    return origin.tolist(), transform.ravel().tolist(), scale


def place(archive, run, destination, *, frame, accuracy):
    check(
        destination.suffix.lower() == ".lfplace"
        and not destination.resolve().is_relative_to(ROOT.parents[2]),
        "Choose a new private .lfplace file outside the checkout.",
    )
    model = run / "model.lfgauss"
    check(
        20 <= model.stat().st_size <= 18_400_020 and 0 < archive.stat().st_size <= 513 * 1024**2,
        "Unexpected model or archive size.",
    )
    archive_hash, model_hash = digest(archive), digest(model)
    matching_run(run / "provenance.sqlite", archive_hash, model_hash)
    with ZipFile(archive) as pack:
        check(pack.getinfo("registration.json").file_size < 2_000_000, "Oversized audit.")
        audit = json.loads(pack.read("registration.json"))
    check(audit["synthetic"] is False, "Synthetic demos cannot be placed.")
    spec = audit["observations"]
    check(
        frame == spec["frame"] and len(frame) <= 200 and study_frame(frame),
        "Supply the exact projected frame label from the study and control survey.",
    )
    check(
        0 < accuracy <= 0.1 and accuracy == spec["accuracy"], "Check the original control accuracy."
    )
    # This reopens the registered model, validates each pose and lens, and
    # triangulates both fit and independent marks again from their pixels.
    with TemporaryDirectory() as temp:
        _, hull, record, *_ = visit(archive, Path(temp), set(), 100)
    residuals = record["residuals"]["check"]
    origin, rotation, scale = recover_transform(model, audit)
    check(archive_hash == digest(archive) and model_hash == digest(model), "An input changed.")
    result = {
        "format": "landform-gaussian-placement-1",
        "sha256": model_hash,
        "frame": frame,
        "accuracy": accuracy,
        "checks": residuals["n"],
        "maximum": residuals["maximum"],
        "originEUSm": origin,
        "displayToEUS": rotation,
        "metresPerUnit": scale,
        "hullESm": hull.tolist(),
    }
    payload = json.dumps(result, allow_nan=False).encode()
    check(len(payload) <= MAX_BYTES, "Oversized placement.")
    with destination.open("xb") as output:
        output.write(payload)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("training", type=Path, help="Original trusted training ZIP")
    parser.add_argument("run", type=Path, help="Private --catalog output directory")
    parser.add_argument("output", type=Path, help="New private .lfplace path")
    parser.add_argument("--frame", required=True, help="Exact projected study frame label")
    parser.add_argument(
        "--accuracy", required=True, type=float, help="Original reference uncertainty (metres)"
    )
    args = parser.parse_args()
    os.umask(0o077)
    try:
        place(args.training, args.run, args.output, frame=args.frame, accuracy=args.accuracy)
    except (
        BadZipFile,
        KeyError,
        ValueError,
        TypeError,
        OSError,
        RuntimeError,
        sqlite3.Error,
        struct.error,
        ArithmeticError,
    ) as exc:
        parser.error(f"Cannot release a private placement. {exc}")
    print("Wrote a private comparison. The checks apply to the controls only.")
