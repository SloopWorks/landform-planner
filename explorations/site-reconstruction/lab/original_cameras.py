"""Read a trusted private viewer and its original SIMPLE_RADIAL COLMAP solve.

The returned fingerprint binds a review to the selected original JPEGs and
calibration. It cannot establish who captured them or authenticate a survey.
This path never executes viewer code, writes a catalog or approves placement.
"""

import hashlib
import io
import json
import os
import re
import struct
from array import array
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import pycolmap
from PIL import Image

from gaussian import export_path, read_path
from source_catalog import digest
from splat import check

MIB = 1024**2
MAX_IMAGES = 128
MAX_POINTS = 100_000
MAX_EDGE = 4096


@dataclass(frozen=True)
class OriginalCameras:
    cameras: dict[str, dict]
    sizes: dict[str, tuple[int, int]]
    display_basis: np.ndarray
    first_center: np.ndarray
    display_scale: float
    stations: dict[str, int]
    sha256: str
    fingerprint: str
    image_digests: dict[str, str]
    xyz: np.ndarray


def _file(path, limit):
    check(not path.is_symlink() and path.is_file(), "Select regular, unlinked source files.")
    size = path.stat().st_size
    check(0 < size <= limit, "Source file exceeds the supported size.")
    return size


def _read(path, limit):
    size = _file(path, limit)
    with path.open("rb") as src:
        blob = src.read(size + 1)
    check(len(blob) == size, "Source file changed while reading.")
    return blob


def _sparse(folder):
    # Only the standard sparse binary tables are needed. Read bounded
    # records directly so file counts never drive unbounded native allocations.
    def table(name, limit, maximum):
        raw = _read(folder / name, limit)
        data = io.BytesIO(raw)
        (count,) = struct.unpack("<Q", data.read(8))
        check(0 < count <= maximum, "Unsupported sparse table count.")
        return data, count, hashlib.sha256(raw).hexdigest()

    data, n, cam_hash = table("cameras.bin", 64 * 1024, 128)
    lenses = {}
    for _ in range(n):
        cid, kind, w, h, f, cx, cy, k = struct.unpack("<IiQQ4d", data.read(56))
        check(kind == 2 and cid not in lenses, "Use original SIMPLE_RADIAL calibration.")
        check(
            0 < w <= MAX_EDGE
            and 0 < h <= MAX_EDGE
            and w * h <= 12_000_000
            and 0 < cx < w
            and 0 < cy < h
            and 0 < f < 1e6
            and abs(k) < 10,
            "Check camera calibration and JPEG dimensions.",
        )
        lenses[cid] = (w, h, f, cx, cy, k)
    check(not data.read(1), "Invalid camera table.")

    data, n, img_hash = table("images.bin", 48 * MIB, 256)
    views = {}
    ids = set()
    for _ in range(n):
        iid, qw, qx, qy, qz, tx, ty, tz, cid = struct.unpack("<I7dI", data.read(64))
        check(cid in lenses and iid not in ids, "Ambiguous sparse image or calibration.")
        ids.add(iid)
        raw = data.read(128)
        end = raw.find(b"\0")
        check(end > 0, "Missing original frame name.")
        data.seek(end + 1 - len(raw), os.SEEK_CUR)
        name = raw[:end].decode("ascii")
        check(
            re.fullmatch(r"[0-9]{1,12}\.jpe?g", name, re.IGNORECASE) is not None,
            "Use numeric JPEG basenames.",
        )
        frame = int(name.split(".")[0])
        check(frame not in views, "Ambiguous original frame number.")
        (m,) = struct.unpack("<Q", data.read(8))
        check(m <= 100_000, "Too many image observations.")
        points = np.frombuffer(data.read(m * 24), dtype=[("xy", "<f8", 2), ("id", "<u8")], count=m)
        q = np.array([qx, qy, qz, qw])
        t = np.array([tx, ty, tz])
        check(abs(np.linalg.norm(q) - 1) < 1e-7 and np.isfinite(t).all(), "Invalid sparse pose.")
        R = pycolmap.Rotation3d(q).matrix()
        views[frame] = (iid, name, lenses[cid], R, t, points)
    check(not data.read(1), "Invalid image table.")
    data, n, xyz_hash = table("points3D.bin", 24 * MIB, MAX_POINTS)
    return views, data, n, [cam_hash, img_hash, xyz_hash]


def _stable(data, n, selected):
    # Use only source track observations from registered stations in this
    # path. Recompute error and depth in the original distorted image.
    xyz = np.empty((n, 3))
    seen = set()
    # Packed integer pairs limit storage to 8 bytes per observation. The
    # binary track table is itself capped at 24 MiB.
    records = {i: array("I") for i in selected}
    ambiguous = np.zeros(n, dtype=bool)
    for j in range(n):
        pid, x, y, z, _, _, _, _, count = struct.unpack("<Q3d3BdQ", data.read(51))
        check(pid not in seen and count <= 256, "Invalid sparse feature track.")
        seen.add(pid)
        xyz[j] = x, y, z
        track = data.read(8 * count)
        check(len(track) == 8 * count, "Truncated sparse feature track.")
        used = set()
        for i, k in struct.iter_unpack("<II", track):
            if i not in selected:
                continue
            if i in used:
                ambiguous[j] = True
                continue
            used.add(i)
            obs = selected[i][1]
            check(k < len(obs) and obs[k]["id"] == pid, "Mismatched source observation.")
            records[i].extend((j, k))
    check(not data.read(1) and np.abs(xyz).max() < 1e9, "Invalid sparse points.")
    support = np.zeros(n, np.int32)
    errors = np.zeros(n)
    for i, rows in records.items():
        check(len(rows) >= 50, "Too little image support.")
        j, k = np.asarray(rows).reshape(-1, 2).T
        cam, obs = selected[i]
        local = xyz[j] @ cam["R"].T + cam["t"]
        depth = local[:, 2]
        xy = local[:, :2] / np.maximum(depth[:, None], 1e-10)
        gain = 1 + cam["dist"][0] * (xy * xy).sum(1)
        projected = cam["K"][0, 0] * xy * gain[:, None] + cam["K"][:2, 2]
        e = np.linalg.norm(projected - (obs["xy"][k] - 0.5), axis=1)
        support[j] += 1
        errors[j] += np.where(depth > 1e-10, e, np.inf)
    valid = ~ambiguous & (support >= 3) & (errors <= 1.5 * support)
    check(valid.sum() >= 100, "Too few stable original tracks.")
    for rows in records.values():
        check(valid[np.asarray(rows)[::2]].sum() >= 25, "Too little stable image support.")
    return xyz[valid]


def load_original(
    viewer: Path, index: int, scene: Path, sparse: Path, images: Path
) -> OriginalCameras:
    """Check exact conversion and bind source observations to the selected path."""
    try:
        return _load(Path(viewer), index, Path(scene), Path(sparse), Path(images))
    except (
        OSError,
        KeyError,
        TypeError,
        IndexError,
        struct.error,
        OverflowError,
        RecursionError,
        Image.DecompressionBombError,
    ) as exc:
        raise ValueError("Check the original viewer, sparse calibration and JPEGs.") from exc


def _load(viewer, index, scene, sparse, images):
    check(type(index) is int and 0 <= index < 6, "Choose a viewer path.")
    for folder in [sparse, images]:
        check(folder.is_dir() and not folder.is_symlink(), "Choose local source directories.")
    _file(viewer, 192 * MIB)
    _file(scene, 18_400_020)

    # Avoid combining two versions if an archive is replaced while loading.
    def stamp(p):
        s = p.stat(follow_symlinks=False)
        return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns

    before = {
        p: stamp(p)
        for p in [
            viewer,
            scene,
            *(sparse / k for k in ("cameras.bin", "images.bin", "points3D.bin")),
        ]
    }
    check(scene.suffix.lower() == ".lfgauss", "Choose the exact centered scene.")
    sha = digest(scene)
    count, encoded, path, start = read_path(viewer, index)
    check(
        type(path) is list and 5 <= len(path) <= 5000 and all(type(c) is dict for c in path),
        "Invalid camera path.",
    )
    with TemporaryDirectory() as temp:
        trial = Path(temp) / "check.lfgauss"
        export_path(trial, count, encoded, path, start)
        check(sha == digest(trial), "Scene bytes do not match this viewer path.")
    del encoded
    views, points, n, hashes = _sparse(sparse)
    labeled = any("pose" in c for c in path)
    cameras, sizes, stations, image_digests, selected = {}, {}, {}, {}, {}
    seen, content = set(), set()
    budget = 256 * MIB
    pixels_left = 200_000_000
    for j, c in enumerate(path):
        if c.get("pose") == "interpolated":
            continue
        frame = c["frame"]
        check(
            (not labeled or c.get("pose") == "registered")
            and type(frame) is int
            and frame in views,
            "Missing registered camera association.",
        )
        iid, name, lens, R, t, obs = views[frame]
        check(
            iid not in selected and len(selected) < MAX_IMAGES,
            "Repeated or excessive original frame.",
        )
        w, h, f, cx, cy, k = lens
        # The two archive formats differ only in whether they label every
        # pose. Both use the same rectification rule in the saved viewer.
        focal = f * (1 + max(k, 0) * 0.64)
        check(
            (w, h) == (c["width"], c["height"])
            and np.allclose(
                [f, cx, cy, k, focal, focal],
                [
                    c.get("sourceFocal", c["fx"]),
                    c["cx"],
                    c["cy"],
                    c.get("k1", 0.0),
                    c["fx"],
                    c["fy"],
                ],
                rtol=0,
                atol=1e-8,
            ),
            "Original lens or image dimensions disagree.",
        )
        check(
            np.allclose(R.ravel(), c["R"], atol=1e-8, rtol=0)
            and np.allclose(-R.T @ t, c["C"], atol=1e-8, rtol=0),
            "Original camera pose disagrees.",
        )
        pixels_left -= w * h
        check(pixels_left >= 0, "Choose at most 200 million total source pixels.")
        before[images / name] = stamp(images / name)
        raw = _read(images / name, min(16 * MIB, budget))
        budget -= len(raw)
        key = hashlib.sha256(raw).hexdigest()
        with Image.open(io.BytesIO(raw), formats=["JPEG"]) as jpeg:
            check(
                jpeg.size == (w, h) and jpeg.getexif().get(274, 1) == 1,
                "Check original JPEG size or orientation.",
            )
            pixel = hashlib.sha256(jpeg.convert("RGB").tobytes()).digest()
        check(key not in seen and pixel not in content, "Repeated original JPEG.")
        seen.add(key)
        content.add(pixel)
        # COLMAP uses pixel edges. register.py expects OpenCV pixel centers.
        K = np.array([[f, 0, cx - 0.5], [0, f, cy - 0.5], [0, 0, 1.0]])
        cameras[name] = {"R": R, "t": t, "K": K, "dist": np.array([k, 0.0, 0.0, 0.0])}
        sizes[name] = (w, h)
        image_digests[name] = key
        stations[name] = j
        selected[iid] = (cameras[name], obs)
    check(
        len(stations) >= 5 and start in stations.values(),
        "Need at least five original views including the start.",
    )
    xyz = _stable(points, n, selected)
    # Include source table hashes to bind calibration, track identity and
    # original filename/pose associations without persisting source paths.
    manifest = ["original-cameras-1", sha, index, hashes, stations, image_digests]
    fingerprint = hashlib.sha256(
        json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    check(sha == digest(scene), "The selected scene changed.")
    check(
        all(stamp(p) == prior for p, prior in before.items()),
        "The source files changed while loading.",
    )
    first = path[start]
    basis = np.diag([1.0, -1.0, -1.0]) @ np.array(first["R"]).reshape(3, 3)
    return OriginalCameras(
        cameras,
        sizes,
        basis,
        np.array(first["C"]),
        3.2 / first["depth"],
        stations,
        sha,
        fingerprint,
        image_digests,
        xyz,
    )
