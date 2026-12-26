"""Package degree-zero Gaussian splats for the offline inspection viewer."""

import argparse
import base64
import json
import os
from pathlib import Path
from zipfile import BadZipFile, ZipFile

import numpy as np

ROOT = Path(__file__).resolve().parent
MAX_COUNT = 500_000
FIELDS = ["x", "y", "z", "opacity"] + [
    stem + str(i) for stem, n in [("f_dc_", 3), ("rot_", 4), ("scale_", 3)] for i in range(n)
]


def check(valid, why):
    if not valid:
        raise ValueError(why)


def encode(path):
    """Store centers as little-endian float32 and rotation, color and log scale as float16."""
    path = Path(path)
    props = []
    count = None
    with Path(path).open("rb") as source:
        check(source.readline(32).strip() == b"ply", "Expected PLY.")
        check(
            source.readline(128).strip() == b"format binary_little_endian 1.0",
            "Use binary little-endian PLY.",
        )
        for _ in range(128):
            line = source.readline(512).strip().decode("ascii")
            if line.startswith("comment "):
                continue
            if line.startswith("element vertex ") and count is None:
                count = int(line.split()[2])
                check(0 < count <= MAX_COUNT, "Use between 1 and 500,000 Gaussians.")
            elif line.startswith("property float ") and count:
                prop = line.split()[2]
                check(
                    prop not in props and prop in FIELDS + ["nx", "ny", "nz"],
                    "Use SH degree 0 and float properties.",
                )
                props.append(prop)
            elif line == "end_header":
                break
            else:
                raise ValueError("Unsupported PLY header.")
        else:
            raise ValueError("PLY header too long.")
        check(count and set(FIELDS).issubset(props), "Incomplete Gaussian fields.")
        size = count * len(props) * 4
        check(path.stat().st_size == source.tell() + size, "Truncated or extra PLY data.")
        raw = np.fromfile(source, dtype="<f4", count=size // 4).reshape(count, len(props))
    v = raw[:, [props.index(p) for p in FIELDS]]
    check(np.isfinite(v).all() and np.abs(v).max() < 1e7, "Invalid PLY numbers.")
    check(np.all(np.linalg.norm(v[:, 7:11], axis=1) > 1e-6), "Invalid Gaussian rotation.")
    check(
        np.abs(v[:, 3:]).max() < 65000 and np.abs(v[:, 11:]).max() <= 40,
        "Extreme Gaussian parameters.",
    )
    # No SH color clipping before alpha compositing. Two padding values keep rows aligned.
    packed = np.zeros((count, 12), dtype="<f2")
    packed[:, :11] = v[:, 3:]
    buf = v[:, :3].astype("<f4").tobytes() + packed.tobytes()
    return {"count": count, "payload": base64.b64encode(buf).decode("ascii")}, v[:, :3]


def inspect_camera(cam):
    for key, n in [("C", 3), ("R", 9)]:
        q = np.asarray(cam[key], dtype=float)
        check(q.shape == (n,) and np.isfinite(q).all(), "Invalid camera transform.")
    R = np.array(cam["R"]).reshape(3, 3)
    check(
        np.allclose(R @ R.T, np.eye(3), atol=1e-4) and np.linalg.det(R) > 0,
        "Expected a proper camera rotation.",
    )
    for key in ("width", "height", "fx", "fy", "depth"):
        check(0 < cam[key] < 1e7, "Invalid camera scale.")
    check(
        0 < cam["cx"] < cam["width"] and 0 < cam["cy"] < cam["height"], "Invalid principal point."
    )


def from_training(ply, archive):
    """Training cameras are centered by app.training_bundle. Keep their frame private."""
    data, xyz = encode(ply)
    with ZipFile(archive) as pack:
        check(pack.getinfo("registration.json").file_size < 2_000_000, "Oversized registration.")
        audit = json.loads(pack.read("registration.json"))
    check(
        audit["axes"] == ["east", "up", "south"] and audit["units"] == "metre",
        "Unexpected registration frame.",
    )
    center = np.array(audit["addToTrainingCoordinates"], float)
    sizes = {m["name"]: m["size"] for m in audit["frames"]}
    cameras = []
    for i, camera in enumerate(audit["recoveredCameras"]):
        eye = np.array(camera["eyeEUS"], float) - center
        R = np.asarray(camera["cameraToEUS"], float).T
        w, h = sizes[camera["name"]]
        K = camera["pixelK"]
        depths = (xyz[::8] - eye) @ R[2]
        check((depths > 0).any(), "No forward splats. Check the trainer's normalization.")
        cameras.append(
            {
                "frame": i,
                "R": R.ravel().tolist(),
                "C": eye.tolist(),
                "depth": float(np.median(depths[depths > 0])),
                "width": w,
                "height": h,
                "fx": K[0][0],
                "fy": K[1][1],
                "cx": K[0][2],
                "cy": K[1][2],
            }
        )
    return dict(data, relative=True, label="Training views", cameras=cameras, start=len(cameras) // 2)


def package(models, destination):
    check(
        not Path(destination).resolve().is_relative_to(ROOT.parents[2]),
        "Use a private output outside the checkout.",
    )
    check(0 < len(models) <= 6, "Use one to six studies.")
    # Different visits can share one exact trained payload without joining
    # camera paths or duplicating a large allocation on mobile.
    unique, paths = {}, []
    for item in models:
        m = dict(item)
        check("shared" not in m, "Supply the complete model for each path.")
        key = (m["count"], m["payload"])
        if key in unique:
            del m["payload"]
            m["shared"] = unique[key]
        else:
            unique[key] = len(paths)
        paths.append(m)
        check(
            0 < len(m["cameras"]) <= 1000 and 0 <= m["start"] < len(m["cameras"]),
            "Invalid path.",
        )
        for camera in m["cameras"]:
            inspect_camera(camera)
        tests = m.get("tests", [])
        check(len(tests) <= 100, "Too many comparison cameras.")
        for camera in tests:
            inspect_camera(camera)
            check(
                camera.get("original", "").startswith("data:image/jpeg;base64,"),
                "Missing comparison image.",
            )
    body = (ROOT / "splat.html").read_text()
    code = (ROOT / "splat.js").read_text().replace("</script", "<\\/script")
    payload = json.dumps(paths, allow_nan=False, separators=(",", ":")).replace("<", "\\u003c")
    html = body.replace("/*VIEWER*/", code).replace("/*MODELS*/", payload)
    with Path(destination).open("x", encoding="utf8") as f:
        f.write(html)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ply", type=Path)
    parser.add_argument("training", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        package([from_training(args.ply, args.training)], args.output)
    except (KeyError, ValueError, OSError, BadZipFile, TypeError) as exc:
        parser.error(
            f"Cannot export model. Use a new output path and a matching lab training archive. {exc}"
        )
