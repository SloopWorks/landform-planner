"""Turn a trusted private lab training export into a local PLY and an offline viewer."""

import argparse
import json
import os
import re
import shutil
import sqlite3
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile

import numpy as np
import pycolmap

from gaussian import export_path
from source_catalog import digest, write_catalog
from splat import check, from_training, package

MODEL_FILES = {
    f"sparse/0/{stem}.bin" for stem in ("images", "cameras", "points3D", "rigs", "frames")
}


def read_checked(archive, src):
    """Use only freshly generated local exports. Native COLMAP readers require trusted data."""
    with ZipFile(archive) as pack:
        entries = pack.infolist()
        check(11 <= len(entries) <= 54, "Unexpected training file count.")
        check(sum(f.file_size for f in entries) < 512 * 1024**2, "Training bundle is too large.")
        check(pack.getinfo("registration.json").file_size < 2_000_000, "Oversized audit.")
        audit = json.loads(pack.read("registration.json"))
        cameras = {c["name"]: c for c in audit["recoveredCameras"]}
        check(5 <= len(cameras) == len(audit["recoveredCameras"]), "Unexpected camera count.")
        check(
            all(re.fullmatch("[0-9]{3}[.]jpg", name) for name in cameras), "Unexpected image name."
        )
        files = MODEL_FILES | {"images/" + name for name in cameras}
        check(
            len(files) + 1 == len(entries)
            and set(pack.namelist()) == files | {"registration.json"},
            "Unexpected file list.",
        )
        check(
            audit["units"] == "metre" and audit["axes"] == ["east", "up", "south"],
            "Unexpected registration frame.",
        )
        # Only known model and image data enter the trainer's directory.
        for name in files:
            path = src / name
            path.parent.mkdir(parents=True, exist_ok=True)
            with pack.open(name) as f, path.open("xb") as out:
                shutil.copyfileobj(f, out)

    sparse = src / "sparse/0"
    m = pycolmap.Reconstruction(sparse)
    check(
        len(m.images) == len(cameras) and {im.name for im in m.images.values()} == set(cameras),
        "Camera list mismatch.",
    )
    center = np.asarray(audit["addToTrainingCoordinates"], dtype=float)
    for im in m.images.values():
        c = cameras[im.name]
        check(im.has_pose and im.camera.model_name == "SIMPLE_RADIAL", "Unsupported input camera.")
        check(
            np.allclose(im.projection_center(), np.asarray(c["eyeEUS"]) - center, atol=1e-6, rtol=0)
            and np.allclose(
                im.cam_from_world().rotation.matrix().T, c["cameraToEUS"], atol=1e-6, rtol=0
            )
            and np.allclose(im.camera.calibration_matrix(), c["pixelK"])
            and np.isclose(im.camera.params[3], c["radialK1"]),
            "Mismatched registration.",
        )
    return m, audit


def prepare(archive, src, dataset):
    model, audit = read_checked(archive, src)
    sparse = src / "sparse/0"

    # Preserve the checked, centered frame. Rectify both images and feature observations.
    rect = src / "rectified"
    rect.mkdir()
    level = pycolmap.logging.minloglevel
    try:
        pycolmap.logging.minloglevel = pycolmap.logging.ERROR
        pycolmap.undistort_images(
            rect,
            sparse,
            src / "images",
            num_threads=4,
            jpeg_quality=96,
            undistort_options=pycolmap.UndistortCameraOptions(max_image_size=1440),
        )
    finally:
        pycolmap.logging.minloglevel = level
    fixed = pycolmap.Reconstruction(rect / "sparse")
    check(
        fixed.num_reg_images() == len(model.images)
        and all(cam.model_name == "PINHOLE" for cam in fixed.cameras.values()),
        "Incomplete rectification.",
    )
    check(
        all((rect / "images" / image.name).is_file() for image in model.images.values()),
        "Missing rectified images.",
    )
    (dataset / "sparse").mkdir(parents=True)
    (rect / "sparse").rename(dataset / "sparse/0")
    (rect / "images").rename(dataset / "images")
    return audit


def train(archive, output, brush, *, quiet=False, catalog=False):
    """Run Brush 0.3.0 with a local archive and a startup-configured executable."""
    archive, output, brush = (Path(x).resolve() for x in (archive, output, brush))
    check(brush.is_file() and os.access(brush, os.X_OK), "Supply a local Brush executable.")
    check(archive.is_file(), "Supply the lab training ZIP.")
    repo = Path(__file__).resolve().parents[3]
    check(not output.is_relative_to(repo), "Choose a private directory outside the checkout.")
    output.mkdir(mode=0o700)
    with TemporaryDirectory(dir=output) as temp:
        work = Path(temp)
        dataset = work / "dataset"
        if catalog:
            check(archive.stat().st_size <= 513 * 1024**2, "Training archive too large.")
            archive_hash = digest(archive)
        audit = prepare(archive, work / "source", dataset)
        cache = work / "cache"
        cache.mkdir()
        env = dict(os.environ, HOME=str(work), TMPDIR=str(cache), XDG_CACHE_HOME=str(cache))
        subprocess.run(
            [
                str(brush),
                str(dataset),
                "--export-path",
                str(work),
                "--export-name",
                "fit_{iter}.ply",
                "--sh-degree",
                "0",
                "--max-resolution",
                "768",
                "--total-steps",
                "2400",
                "--export-every",
                "2400",
                "--max-splats",
                "145000",
                "--refine-every",
                "42",
                "--growth-stop-iter",
                "1750",
                "--growth-select-fraction",
                ".39",
                "--growth-grad-threshold",
                ".000025",
                "--lr-coeffs-dc",
                ".004",
                "--lr-opac",
                ".01",
                "--seed",
                "42",
            ],
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL if quiet else None,
            stderr=subprocess.DEVNULL if quiet else None,
            cwd=work,
            timeout=1800,
            check=True,
        )
        ply = work / "fit_2400.ply"
        model = from_training(ply, archive)
        package([model], work / "view.html")
        if catalog:
            # Associate only this run's own input and product. Never infer
            # lineage by pairing an arbitrary viewer or model with a ZIP.
            check(digest(archive) == archive_hash, "Training archive changed during training.")
            appearance = work / "model.lfgauss"
            index = work / "provenance.sqlite"
            export_path(
                appearance, model["count"], model["payload"], model["cameras"], model["start"]
            )
            write_catalog(index, audit, archive_hash, digest(appearance))
            appearance.rename(output / appearance.name)
            index.rename(output / index.name)
        ply.rename(output / "model.ply")
        (work / "view.html").rename(output / "view.html")
    return model["count"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("training", type=Path)
    parser.add_argument("output", type=Path, help="New private folder outside the repository")
    parser.add_argument(
        "--brush", type=Path, required=True, help="Path to the trusted Brush v0.3.0 CLI"
    )
    parser.add_argument(
        "--catalog",
        action="store_true",
        help="Also create a local .lfgauss and private SQLite provenance snapshot",
    )
    args = parser.parse_args()
    os.umask(0o077)
    pycolmap.logging.minloglevel = pycolmap.logging.ERROR
    try:
        count = train(args.training, args.output, args.brush, catalog=args.catalog)
    except (
        BadZipFile,
        KeyError,
        ValueError,
        TypeError,
        OSError,
        ArithmeticError,
        sqlite3.Error,
        RuntimeError,
        subprocess.SubprocessError,
    ) as exc:
        parser.error(f"Local training stopped. {exc}")
    print(f"Wrote private model.ply and view.html with {count:,} Gaussians.")
    if args.catalog:
        print("Wrote private model.lfgauss and provenance.sqlite from this training run.")
