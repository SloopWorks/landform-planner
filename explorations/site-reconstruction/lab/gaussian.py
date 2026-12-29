"""Extract a private Gaussian path for Site model. Never run the viewer or its scripts."""

import argparse
import base64
import json
import mmap
import os
import struct
from pathlib import Path

import numpy as np

from splat import MAX_COUNT, ROOT, check, inspect_camera


def read_path(source, index):
    # Read only the lab's JSON constant. The surrounding HTML, image data,
    # text labels and any unknown fields stay out of the exported format.
    with Path(source).open("rb") as stream:
        check(0 < os.fstat(stream.fileno()).st_size <= 192 * 1024**2, "Use a viewer up to 192 MiB.")
        with mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as text:
            marker = b"<script>const models="
            start = text.find(marker)
            check(start >= 0, "Use a saved Gaussian viewer from Site capture.")
            start += len(marker)
            end = text.find(b";</script>", start)
            check(end > start, "Incomplete viewer.")
            paths = json.loads(text[start:end])
    check(type(paths) is list and 0 <= index < len(paths) <= 6, "Choose a valid zero-based index.")
    path = paths[index]
    source_index = path.get("shared", index)
    check(type(source_index) is int and 0 <= source_index <= index, "Invalid shared path.")
    data = paths[source_index]
    return data["count"], data["payload"], path["cameras"], path["start"]


def quaternion_product_matrix(rotation):
    # The rows of 4 q q^T are individually proportional to a unit quaternion.
    # Starting at its largest diagonal component is stable even at a half turn.
    a, b, c, d, e, f, g, h, i = rotation.flat
    outer = np.array(
        [
            [1 + a + e + i, h - f, c - g, d - b],
            [h - f, 1 + a - e - i, b + d, c + g],
            [c - g, b + d, 1 - a + e - i, f + h],
            [d - b, c + g, f + h, 1 - a - e + i],
        ]
    )
    q = outer[outer.diagonal().argmax()]
    w, x, y, z = q / np.linalg.norm(q)
    return np.array([[w, -x, -y, -z], [x, w, -z, y], [y, z, w, -x], [z, -y, x, w]])


def export_path(destination, count, encoded, cameras, start):
    destination = Path(destination)
    check(
        not destination.resolve().is_relative_to(ROOT.parents[2]),
        "Choose a private output outside the checkout.",
    )
    check(destination.suffix.lower() == ".lfgauss", "Use a .lfgauss destination.")
    check(type(count) is int and 1 <= count <= MAX_COUNT, "Invalid Gaussian count.")
    check(len(encoded) == count * 48, "Unexpected payload size.")
    data = base64.b64decode(encoded, validate=True)
    check(len(data) == count * 36, "Incomplete payload.")
    check(type(start) is int and 0 <= start < len(cameras) <= 5000, "Invalid cameras.")
    for camera in cameras:
        inspect_camera(camera)
    first = cameras[start]
    # One arbitrary display frame for both viewpoints and ellipsoids. The first
    # shown camera looks along -Z at the model pivot from 3.2 display units.
    flip = np.diag([1.0, -1.0, -1.0])
    basis = flip @ np.asarray(first["R"]).reshape(3, 3)
    scale = 3.2 / first["depth"]

    def place(points):
        return (np.asarray(points) - first["C"]) @ basis.T * scale + [0.0, 0.0, 3.2]

    xyz = place(np.frombuffer(data, "<f4", count * 3).reshape(-1, 3))
    params = np.frombuffer(data, "<f2", offset=count * 12).reshape(-1, 12).copy()
    check(np.isfinite(params).all() and np.abs(xyz).max() < 1e6, "Invalid Gaussian data.")
    rot = params[:, 4:8] @ quaternion_product_matrix(basis).T
    lengths = np.linalg.norm(rot, axis=1)
    check((lengths > 1e-6).all(), "Invalid rotation.")
    params[:, 4:8] = rot / lengths[:, None]
    params[:, 8:11] = params[:, 8:11].astype(float) + np.log(scale)
    check(
        np.abs(params[:, 8:11]).max() <= 40 and not params[:, 11].any(),
        "Invalid scales or padding.",
    )
    records = np.empty((len(cameras), 20), dtype="<f4")
    for record, camera in zip(records, cameras):
        record[:3] = place(camera["C"])
        record[3:12] = (flip @ np.asarray(camera["R"]).reshape(3, 3) @ basis.T).ravel()
        record[12:18] = [camera[k] for k in ("fx", "fy", "cx", "cy", "width", "height")]
        record[18] = camera["depth"] * scale
        record[19] = camera.get("time", -1)  # Relative seconds only. Never derive a date.
    check(np.isfinite(records).all() and np.abs(records).max() < 1e6, "Invalid camera range.")
    # Check the serialized values. A lens valid in double precision can
    # round onto the image edge or underflow after converting to float32.
    for record in records:
        fx, fy, cx, cy, width, height, depth, seconds = record[12:]
        check(
            1 <= width <= 32768
            and 1 <= height <= 32768
            and 0.01 * float(width) <= fx <= 100 * float(width)
            and 0.01 * float(height) <= fy <= 100 * float(height)
            and 0 < cx < width
            and 0 < cy < height
            and depth > 0
            and (seconds == -1 or seconds >= 0),
            "Invalid camera lens or relative time.",
        )
    with destination.open("xb") as output:
        output.write(struct.pack("<8sIII", b"LFGAUSS1", count, len(cameras), start))
        records.tofile(output)
        xyz.astype("<f4").tofile(output)
        params.tofile(output)
    return count


def export(source, destination, index=0):
    return export_path(destination, *read_path(source, index))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("viewer", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "--index", type=int, default=0, help="Camera path in viewer order, starting at 0"
    )
    args = parser.parse_args()
    os.umask(0o077)
    try:
        n = export(args.viewer, args.output, args.index)
    except (
        ValueError,
        OSError,
        KeyError,
        TypeError,
        AttributeError,
        RecursionError,
        OverflowError,
    ) as err:
        parser.error(f"Could not export this private path. {err}")
    print(f"Wrote {n:,} local Gaussians for visual inspection.")
