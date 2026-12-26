"""CPU-only relative structure from prepared JPEGs. No geographic assumptions."""

from collections import defaultdict
from pathlib import Path

import numpy as np
import pycolmap as colmap
from PIL import Image


def _map(images: Path, work: Path, groups: dict):
    # A fixed lens and crop per resolution is a capture constraint in the lab.
    # Separate video and still dimensions need separate calibrations.
    database = work / "features.db"
    extraction = colmap.FeatureExtractionOptions(num_threads=4)
    extraction.sift.max_num_features = 3072
    reader = colmap.ImageReaderOptions(camera_model="SIMPLE_RADIAL", default_focal_length_factor=0.9)
    for names in groups.values():
        colmap.extract_features(
            database,
            images,
            image_names=names,
            camera_mode=colmap.CameraMode.SINGLE,
            reader_options=reader,
            extraction_options=extraction,
            device=colmap.Device.cpu,
        )

    # Small unordered batches. Adjacent frames alone miss cross-clip matches.
    verification = colmap.TwoViewGeometryOptions()
    verification.ransac.random_seed = 0
    colmap.match_exhaustive(
        database,
        matching_options=colmap.FeatureMatchingOptions(num_threads=4),
        verification_options=verification,
        device=colmap.Device.cpu,
    )

    models = work / "sparse"
    models.mkdir()
    options = colmap.IncrementalPipelineOptions(
        num_threads=4,
        random_seed=0,
        min_model_size=5,
        min_focal_length_ratio=0.3,
        max_focal_length_ratio=3.0,
    )
    options.mapper.filter_min_tri_angle = 2.0
    options.mapper.filter_max_reproj_error = 3.0
    return colmap.incremental_mapping(database, images, models, options)


def reconstruct(images: Path, work: Path, manifest=()) -> tuple[dict, np.ndarray, np.ndarray]:
    """Return cameras by filename, relative XYZ, and corresponding uint8 RGB.

    Pass a fresh empty private work directory per job. R @ xyz + t maps into
    OpenCV camera space (right, down, forward). No site coordinates or scale
    are implied. Callers must independently locate and validate each solution.
    """
    # A headset export never shares a lens solve with phone frames, even at equal sizes.
    # Solve each recording independently for intrinsics. The sensor array and the
    # exported JPEG may have different crops, stabilization or rectification.
    lens = {f["name"]: f["source"] for f in manifest if "quest" in f}
    groups = defaultdict(list)
    for path in sorted(images.iterdir()):
        with Image.open(path) as image:
            groups[image.size, lens.get(path.name)].append(path.name)
    count = sum(map(len, groups.values()))
    if count < 5:
        raise ValueError("Provide at least five overlapping views from distinct positions.")
    if any(work.iterdir()):
        raise ValueError("Reconstruction needs an empty work directory.")

    level = colmap.logging.minloglevel
    try:
        # COLMAP normally logs names and paths for individual input images.
        colmap.logging.minloglevel = colmap.logging.FATAL
        models = _map(images, work, groups)
    except RuntimeError:
        raise ValueError("Camera matching failed. Check the images and try again.") from None
    finally:
        colmap.logging.minloglevel = level

    if len(models) > 1:
        raise ValueError("Separate reconstructions. Add overlapping views to connect them.")
    if not models:
        raise ValueError("No reconstruction. Move sideways and include textured landmarks.")
    model = next(iter(models.values()))
    return components(model, count)


def components(model, count):
    """Read supported views and points from either a fresh or an exported reconstruction."""
    model.update_point_3d_errors()

    xyz, rgb = [], []
    support = defaultdict(int)
    for point in model.points3D.values():
        if point.track.length() < 3 or not 0 <= point.error <= 1.5:
            continue
        if not np.isfinite(point.xyz).all():
            continue
        xyz.append(point.xyz)
        rgb.append(point.color)
        for observation in point.track.elements:
            support[observation.image_id] += 1
    if len(xyz) < 100:
        raise ValueError("Too few stable points. Add sharper views with more overlap.")

    cameras = {}
    for image_id in model.reg_image_ids():
        if support[image_id] < 25:
            continue
        image = model.image(image_id)
        pose, camera = image.cam_from_world(), image.camera
        # COLMAP measures from the image edge. OpenCV measures from the
        # top-left pixel centre. SIMPLE_RADIAL has just one radial coefficient.
        K = camera.calibration_matrix()
        K[:2, 2] -= 0.5
        cameras[image.name] = {
            "R": pose.rotation.matrix(),
            "t": pose.translation.copy(),
            "K": K,
            "dist": np.array([camera.params[3], 0.0, 0.0, 0.0]),
        }
    if len(cameras) < max(5, 0.8 * count):
        raise ValueError("Too few well-matched views. Check overlap and remove unrelated files.")
    return dict(sorted(cameras.items())), np.array(xyz), np.array(rgb, dtype=np.uint8)
