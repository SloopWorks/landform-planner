"""Check a user's surveyed local frame before releasing any display geometry."""

import cv2
import numpy as np

# Prototype policy for walkthroughs. These are rejection limits, not accuracy claims.
LIMIT = 0.30
MAX_REFERENCE_ERROR = 0.10
MAX_PIXEL_ERROR = 3.0
MIN_ANGLE = np.deg2rad(5)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def numeric(values, length):
    require(
        isinstance(values, list)
        and len(values) == length
        and all(type(v) in (int, float) and abs(v) <= 1e6 for v in values),
        "Enter finite numeric coordinates for every mark. Leave no height unknown.",
    )
    return np.array(values, float)


def triangulate(observations, cameras, sizes):
    require(
        isinstance(observations, dict) and 3 <= len(observations) <= 48,
        "Locate each mark in three or more matched frames.",
    )
    origins, rays, measured = [], [], []
    for name, pixel in observations.items():
        if name not in cameras:
            view = list(sizes).index(name) + 1 if name in sizes else "unknown"
            raise ValueError(
                f"View {view} did not register. Remove its dot and replace the observation."
            )
        uv = numeric(pixel, 2)
        require(np.all(uv >= 0) and np.all(uv < sizes[name]), "Mark falls outside its frame.")
        c = cameras[name]
        xy = cv2.undistortPoints(uv.reshape(1, 1, 2), c["K"], c["dist"]).ravel()
        ray = c["R"].T @ np.r_[xy, 1.0]
        rays.append(ray / np.linalg.norm(ray))
        origins.append(-c["R"].T @ c["t"])
        measured.append((c, uv))
    rays = np.array(rays)
    # Solve least-squares intersection of viewing rays in the arbitrary SfM frame.
    require(
        np.abs(rays @ rays.T).min() < np.cos(MIN_ANGLE),
        "The views of a mark are too similar. Choose wider angles.",
    )
    projectors = np.eye(3) - rays[:, :, None] * rays[:, None, :]
    point = np.linalg.solve(projectors.sum(0), np.einsum("nij,nj->i", projectors, origins))
    errors = []
    for c, uv in measured:
        local = c["R"] @ point + c["t"]
        require(local[2] > 0, "A mark triangulated behind the lens.")
        projected, _ = cv2.projectPoints(local, np.zeros(3), np.zeros(3), c["K"], c["dist"])
        errors.append(np.linalg.norm(projected.ravel() - uv))
    require(max(errors) <= MAX_PIXEL_ERROR, "Rays disagree by over 3 px. Recheck the target.")
    return point, float(max(errors))


def similarity(source, target):
    """Right-handed Sim(3). Rows are points. Do not allow a reflected solution."""
    a, b = source - source.mean(0), target - target.mean(0)
    u, singular, vt = np.linalg.svd(b.T @ a)
    require(singular[1] > singular[0] * 0.01, "The fit marks do not constrain orientation.")
    # A forced proper rotation can hide a flipped axis on a shallow slope.
    # Require the data themselves to resolve a right-handed correspondence.
    rotation = u @ vt
    require(
        singular[-1] > 3 * np.finfo(float).eps * singular[0] and np.linalg.det(rotation) > 0,
        "The fit suggests a reflection or ambiguous axes. Check the survey directions and heights.",
    )
    scale = singular.sum() / (a * a).sum()
    require(np.isfinite(scale) and scale > 0, "No positive scale.")
    return rotation, scale, target.mean(0) - scale * rotation @ source.mean(0)


def depth_checks(points, fit, thickness):
    """Measure departures from the fit plane in metres, without fitting the checks."""
    centered = points - points[fit].mean(0)
    _, singular, axes = np.linalg.svd(centered[fit], full_matrices=False)
    require(
        singular[-1] / np.sqrt(fit.sum()) > thickness,
        "Avoid a single plane. Raise a fit target above the others and measure it again.",
    )
    return np.abs(centered[~fit] @ axes[-1]) > thickness


def register(spec, cameras, sizes):
    require(
        isinstance(spec, dict)
        and type(spec.get("frame")) is str
        and 5 <= len(spec["frame"].strip()) <= 200
        and spec["frame"].strip().lower() not in ("unknown", "unset", "undefined")
        and spec.get("confirmed") is True,
        "Confirm the common surveyed origin, axes, height datum and independent checks.",
    )
    require(
        type(spec.get("accuracy")) in (int, float) and 0 < spec["accuracy"] <= MAX_REFERENCE_ERROR,
        "Reference uncertainty must be known and at most 0.10 m.",
    )
    marks = spec.get("marks")
    require(isinstance(marks, list) and 7 <= len(marks) <= 32, "Include five fit marks and two checks.")
    seen, data = set(), []
    for i, mark in enumerate(marks):
        require(
            isinstance(mark, dict)
            and mark.get("role") in ("fit", "check")
            and type(mark.get("id")) is str
            and 0 < len(mark["id"].strip()) <= 40
            and mark["id"].strip() not in seen,
            "Use distinct mark IDs and fit or check roles.",
        )
        seen.add(mark["id"].strip())
        target = numeric(mark.get("eus"), 3)
        try:
            point, pixel = triangulate(mark.get("observations"), cameras, sizes)
        except ValueError as exc:
            raise ValueError(f"Mark {i + 1}. {exc}") from None
        data.append((point, target, mark["role"] == "fit", pixel))
    source, target, fit, pixel = map(np.array, zip(*data))
    require(
        fit.sum() >= 5 and (~fit).sum() >= 2, "Reserve at least two checks apart from five fit marks."
    )
    horizontal = target[:, [0, 2]]
    hull = cv2.convexHull(horizontal[fit].astype("float32"))
    spread = np.linalg.norm(horizontal[fit] - horizontal[fit, None], axis=2).max()
    require(
        spread >= 3 and cv2.contourArea(hull) >= 0.1 * spread**2,
        "Spread the fit marks across two directions and at least 3 m.",
    )
    require(np.ptp(target[fit, 1]) >= 0.5, "Include fit marks at different heights (at least 0.50 m).")
    # A tilted plane can satisfy the height and footprint rules while allowing
    # a mirrored datum to masquerade as a proper rotation about that plane.
    thickness = max(0.04, 2 * spec["accuracy"])
    surveyed_depth = depth_checks(target, fit, thickness)
    require(
        np.linalg.norm(horizontal[~fit] - horizontal[~fit, None], axis=2).max() >= 0.3 * spread,
        "Move independent checks farther apart.",
    )
    require(
        all(cv2.pointPolygonTest(hull, tuple(xz), False) >= 0 for xz in horizontal[~fit]),
        "Keep independent checks inside the fit footprint.",
    )

    rotation, scale, offset = similarity(source[fit], target[fit])
    computed = scale * source @ rotation.T + offset
    # The same held-out point must constrain depth in both measurements.
    require(
        (surveyed_depth & depth_checks(computed, fit, thickness)).any(),
        "Include an independent check away from the fit plane.",
    )
    for positions in (computed, target):
        require(
            np.all(np.linalg.norm(positions - positions[:, None], axis=2) + np.eye(len(fit)) > 0.30),
            "Two marks coincide or are too close to be independent.",
        )
    residuals = computed - target
    h = np.linalg.norm(residuals[:, [0, 2]], axis=1)
    v = np.abs(residuals[:, 1])
    stats = {}
    for role, subset in [("fit", fit), ("check", ~fit)]:
        axes = np.stack([h[subset], v[subset]])
        worst = axes.max(1)
        require(
            worst.max() <= LIMIT,
            f"Failed {role}. Worst horizontal {worst[0]:.3f} m, vertical {worst[1]:.3f} m. "
            "Review marks, datum and coverage. No 3D view released.",
        )
        stats[role] = {
            "n": int(subset.sum()),
            "maximum": worst.tolist(),
            "rms": np.sqrt((axes**2).mean(1)).tolist(),
        }
    stats["errors"] = [
        {"id": m["id"], "role": m["role"], "delta": d.tolist(), "px": float(p)}
        for m, d, p in zip(marks, residuals, pixel)
    ]
    # Use the hull in centered coordinates downstream, including for clipping.
    return rotation, scale, offset, hull.reshape(-1, 2), stats
