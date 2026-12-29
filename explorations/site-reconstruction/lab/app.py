"""Single-user, loopback-only workbench. Run in the foreground. No project integration."""

import argparse
import base64
import io
import json
import logging
import os
import subprocess
from pathlib import Path
from secrets import token_urlsafe
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import cv2
import numpy as np
import pycolmap
from flask import Flask, Response, abort, request, send_file
from PIL import Image

from fixture import generate
from media import prepare
from reconstruct import reconstruct
from register import register, require
from surface import surface
from targets import locate, sheet
from train import train

ROOT = Path(__file__).resolve().parent
HOST = "127.0.0.1"
PORT = 8846


def build_view(images, sizes, model, registration, demo):
    cameras, xyz, rgb = model
    rotation, scale, offset, _hull, stats = registration
    points, colors, dense = surface(images, cameras, sizes, xyz, rgb, registration)
    # Keep the double precision center separate for an opt-in private study file.
    # The default display view omits the survey frame, site coordinates and EXIF.
    center = (points.max(0) + points.min(0)) / 2
    span = float(np.ptp(points, axis=0).max())
    stations = []
    for c in cameras.values():
        eye = scale * rotation @ (-c["R"].T @ c["t"]) + offset - center
        forward = rotation @ c["R"][2]
        if np.linalg.norm(eye) < span * 5:
            stations.append({"eye": eye.tolist(), "forward": forward.tolist()})
    require(stations, "Camera positions too far from the controlled area.")
    geometry = base64.b64encode((points - center).astype("<f4").tobytes() + colors.tobytes()).decode()
    return {
        "span": span,
        "count": len(points),
        "dense": dense,
        "geometry": geometry,
        "demo": demo,
        "views": len(cameras),
        "total": len(sizes),
        "stations": stations,
        "maximum": stats["check"]["maximum"],
        "checks": stats["check"]["n"],
    }, center.tolist()


def training_bundle(work, images, registration, spec, manifest, demo, sources=None):
    rotation, scale, offset, hull, stats = registration
    model = pycolmap.Reconstruction(work / "sparse/0")
    # Trainer gets a centered transform. Keep the inverse offset in the private audit.
    center = np.mean([m["eus"] for m in spec["marks"] if m["role"] == "fit"], axis=0)
    model.transform(pycolmap.Sim3d(scale, pycolmap.Rotation3d(rotation), offset - center))
    poses = []
    for image in sorted(model.images.values(), key=lambda i: i.name):
        pose = image.cam_from_world()
        poses.append(
            {
                "name": image.name,
                "eyeEUS": (image.projection_center() + center).tolist(),
                "cameraToEUS": pose.rotation.matrix().T.tolist(),
                "pixelK": image.camera.calibration_matrix().tolist(),
                "radialK1": float(image.camera.params[3]),
            }
        )
    selected = {p["name"] for p in poses}
    inputs = {f["source"] for f in manifest if f["name"] in selected}
    out = io.BytesIO()
    with ZipFile(out, "w") as archive, TemporaryDirectory() as scratch:
        model.write_binary(scratch)
        for path in Path(scratch).glob("*.bin"):
            archive.write(path, "sparse/0/" + path.name)
        for image in model.images.values():
            archive.write(images / image.name, "images/" + image.name)
        archive.writestr(
            "registration.json",
            json.dumps(
                {
                    "synthetic": demo,
                    "units": "metre",
                    "axes": ["east", "up", "south"],
                    "addToTrainingCoordinates": center.tolist(),
                    "fitHullEastSouth": hull.tolist(),
                    "observations": spec,
                    "frames": manifest,
                    "provenance": {
                        "format": "landform-sources-1",
                        "sources": [source for i, source in (sources or {}).items() if i in inputs],
                        "trainingFrames": sorted(selected),
                    },
                    "cameraConvention": (
                        "Recovered from images after registration. Camera axes right, down, forward. "
                        "eyeEUS is in the supplied frame in metres. cameraToEUS is row-major. "
                        "pixelK uses COLMAP pixel-edge coordinates on the prepared JPEG. "
                        "Quest timestampNs is device time within one export. Static sensor calibration "
                        "is supplied separately and has no site position."
                    ),
                    "recoveredCameras": poses,
                    "residuals": stats,
                    "scope": "Private training input. Includes views and points outside the checked footprint.",
                },
                indent=2,
                allow_nan=False,
            ),
        )
    return Response(
        out.getvalue(),
        mimetype="application/zip",
        headers={"Content-Disposition": "attachment; filename=private-training.zip"},
    )


def create_app(brush=None):
    app = Flask(__name__, static_folder=None)
    app.config.update(MAX_CONTENT_LENGTH=384 * 1024**2, MAX_FORM_PARTS=50)
    active = {}

    @app.before_request
    def local_only():
        if request.host != f"{HOST}:{PORT}":
            abort(403)
        if request.method == "POST" and (
            request.headers.get("Origin") != f"http://{HOST}:{PORT}"
            or request.headers.get("X-Landform") != "capture"
        ):
            abort(403)

    @app.after_request
    def private(response):
        response.headers.update(
            {
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "Content-Security-Policy": "default-src 'none'; img-src 'self' blob:; connect-src 'self'; frame-src 'self'; "
                "style-src 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'",
            }
        )
        if request.path == "/player.html":
            response.headers["Content-Security-Policy"] = (
                "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
                "frame-ancestors 'self'; base-uri 'none'"
            )
        return response

    @app.get("/")
    def index():
        return send_file(ROOT / "index.html")

    @app.get("/targets")
    def targets():
        return sheet()

    @app.get("/player.html")
    def player():
        return send_file(ROOT / "player.html")

    @app.get("/lab.js")
    def script():
        return send_file(ROOT / "lab.js")

    @app.errorhandler(413)
    def large(_):
        return {"error": "Use less than 384 MiB and at most 48 views."}, 413

    @app.errorhandler(ValueError)
    def rejected(exc):
        return {"error": str(exc)}, 422

    @app.post("/prepare")
    def start():
        if active:
            abort(409)
        temp = TemporaryDirectory(prefix="landform-")
        images = Path(temp.name) / "images"
        images.mkdir()
        try:
            demo = request.args.get("demo") == "1"
            sources = {}
            if demo:
                spec = generate(images)
                manifest = []
                for i, path in enumerate(sorted(images.glob("*.jpg")), 1):
                    with Image.open(path) as image:
                        manifest.append(
                            {"name": path.name, "size": image.size, "tag": False, "source": i}
                        )
                skipped = 0
            else:
                spec = None
                files = request.files.getlist("media")
                require(1 <= len(files) <= 48, "Choose one to 48 files.")
                manifest, skipped = prepare(files, images, sources=sources)
            detected = locate(images)
            if demo:
                for mark in spec["marks"]:
                    mark["observations"] = detected[mark["id"]]
            active.update(temp=temp, images=images, manifest=manifest, demo=demo,
                          sources=sources, key=token_urlsafe())
            return {
                "key": active["key"],
                "frames": manifest,
                "skipped": skipped,
                "canTrain": brush is not None,
                "spec": spec,
                "detected": detected,
            }
        except Exception as exc:
            temp.cleanup()
            if isinstance(exc, ValueError) and type(exc) is ValueError:
                raise
            if getattr(exc, "code", None) == 413:
                raise
            return {"error": "Cannot decode this batch. Try upright JPEG or MP4 files."}, 422

    def job():
        if not active or request.headers.get("X-Job") != active["key"]:
            abort(403)
        return active

    @app.post("/frame/<int:index>")
    def frame(index):
        current = job()
        if index >= len(current["manifest"]):
            abort(404)
        return send_file(current["images"] / current["manifest"][index]["name"])

    @app.post("/solve")
    def solve():
        j = job()
        if not request.is_json or not 0 < (request.content_length or 0) < 150000:
            abort(400)
        j.pop("accepted", None)
        spec = request.get_json()
        if "model" not in j:
            with TemporaryDirectory(dir=j["temp"].name) as scratch:
                j["model"] = reconstruct(j["images"], Path(scratch), j["manifest"])
                Path(scratch).rename(j["images"].parent / "work")
        sizes = {f["name"]: f["size"] for f in j["manifest"]}
        registration = register(spec, j["model"][0], sizes)
        view, center = build_view(j["images"], sizes, j["model"], registration, j["demo"])
        j["accepted"] = registration, spec
        # The offset is only for a separate, explicitly requested private study file.
        # Never include it in the player, centered export or popup message.
        return {"view": view, "report": registration[4], "centerEUSm": center}

    @app.post("/training")
    def training():
        j = job()
        if "accepted" not in j:
            abort(409)
        return training_bundle(
            j["images"].parent / "work", j["images"], *j["accepted"], j["manifest"], j["demo"], j["sources"]
        )

    @app.post("/splats")
    def splats():
        # Only server-generated, checked data reaches the trainer. The client
        # cannot supply an archive, executable, options, output path or URL.
        if brush is None:
            abort(404)
        if request.args or request.stream.read(1):
            abort(400)
        j = job()
        if "accepted" not in j:
            abort(409)
        try:
            with TemporaryDirectory(dir=j["temp"].name) as folder:
                src = Path(folder, "training.zip")
                src.write_bytes(training().get_data())
                output = Path(folder, "output")
                train(src, output, brush, quiet=True)
                return Response(
                    (output / "view.html").read_bytes(),
                    mimetype="application/octet-stream",
                    headers={"Content-Disposition": "attachment; filename=private-splats.html"},
                )
        except (ValueError, RuntimeError, OSError, subprocess.SubprocessError):
            return {
                "error": "Local training failed. Check Brush, GPU support and free disk space. The point model is still available."
            }, 422

    @app.post("/clear")
    def clear():
        job()["temp"].cleanup()
        active.clear()
        return "", 204

    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--brush", type=Path, help="Enable local training with a trusted Brush v0.3.0 executable"
    )
    args = parser.parse_args()
    if args.brush is not None:
        args.brush = args.brush.resolve()
        if not args.brush.is_file() or not os.access(args.brush, os.X_OK):
            parser.error("Provide a local Brush executable.")
    os.umask(0o077)
    print(f"Open http://{HOST}:{PORT} in a browser. Press Ctrl+C to stop.", flush=True)
    logging.getLogger("werkzeug").disabled = True
    cv2.setNumThreads(3)
    create_app(args.brush).run(host=HOST, port=PORT, threaded=False, use_reloader=False)
